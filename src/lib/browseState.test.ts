import test from 'node:test'
import assert from 'node:assert/strict'

// localStorage doesn't exist under node --test; a Map-backed stand-in is
// enough for the read/write pair, and lets the failure paths be forced.
class FakeStorage {
  private map = new Map<string, string>()
  throwOnSet = false
  getItem(key: string) {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  setItem(key: string, value: string) {
    if (this.throwOnSet) throw new Error('QuotaExceededError')
    this.map.set(key, value)
  }
}

const storage = new FakeStorage()
;(globalThis as unknown as { localStorage: FakeStorage }).localStorage = storage

const { EMPTY_BROWSE, readBrowseState, reconcileBrowseState, writeBrowseState } =
  await import('./browseState')

// ============================================================
// 列表筛选的记忆。回到列表时若这层出错，用户要么丢筛选（等于没做这个
// 功能），要么被塞进一个空网格（比没做还糟），所以两侧都要钉住。
// ============================================================

const library = {
  categories: [{ key: 'strumming' }, { key: 'fingerstyle' }],
  songs: [
    { category: 'strumming', artist: '赵雷' },
    { category: 'strumming', artist: '朴树' },
    { category: 'fingerstyle', artist: '押尾桑' },
    { category: 'fingerstyle', artist: '' },
  ],
}

test('写进去再读回来，筛选原样还在', () => {
  writeBrowseState({ category: 'fingerstyle', artist: '押尾桑', query: 'zl', sort: 'added' })
  assert.deepEqual(readBrowseState(), {
    category: 'fingerstyle',
    artist: '押尾桑',
    query: 'zl',
    sort: 'added',
  })
})

test('没存过 → 空记录，不是崩溃', () => {
  const bare = new FakeStorage()
  ;(globalThis as unknown as { localStorage: FakeStorage }).localStorage = bare
  assert.deepEqual(readBrowseState(), EMPTY_BROWSE)
  ;(globalThis as unknown as { localStorage: FakeStorage }).localStorage = storage
})

test('记录坏了或是旧格式，退回空记录而不是抛异常', () => {
  const odd = new FakeStorage()
  ;(globalThis as unknown as { localStorage: FakeStorage }).localStorage = odd
  odd.setItem('tabstand:browse', '{not json')
  assert.deepEqual(readBrowseState(), EMPTY_BROWSE)
  odd.setItem('tabstand:browse', JSON.stringify({ category: 7, artist: null }))
  assert.deepEqual(readBrowseState(), EMPTY_BROWSE)
  ;(globalThis as unknown as { localStorage: FakeStorage }).localStorage = storage
})

test('无痕模式写不进去也不能拖垮列表', () => {
  storage.throwOnSet = true
  assert.doesNotThrow(() =>
    writeBrowseState({ category: 'strumming', artist: null, query: '', sort: 'title' })
  )
  storage.throwOnSet = false
})

test('库里还对得上的筛选，原样恢复', () => {
  assert.deepEqual(
    reconcileBrowseState(
      { category: 'strumming', artist: '赵雷', query: 'lei', sort: 'added' },
      library,
      'strumming'
    ),
    { category: 'strumming', artist: '赵雷', query: 'lei', sort: 'added' }
  )
})

test('分类没了 → 落回第一个标签页', () => {
  assert.deepEqual(
    reconcileBrowseState(
      { category: 'gone', artist: '赵雷', query: '', sort: 'title' },
      library,
      'strumming'
    ),
    { category: 'strumming', artist: '赵雷', query: '', sort: 'title' }
  )
})

test('该分类下这位歌手已经一首不剩 → 丢掉圈选', () => {
  // Deleted / re-tagged / moved to another category — keeping the chip
  // would strand the user on an empty grid they never asked for.
  assert.equal(
    reconcileBrowseState(
      { category: 'strumming', artist: '押尾桑', query: '', sort: 'title' },
      library,
      'strumming'
    ).artist,
    null
  )
  assert.equal(
    reconcileBrowseState(
      { category: 'strumming', artist: '查无此人', query: '', sort: 'title' },
      library,
      'strumming'
    ).artist,
    null
  )
})

test('没标歌手的歌不会让空字符串复活成一个筛选', () => {
  assert.equal(
    reconcileBrowseState(
      { category: 'fingerstyle', artist: '', query: '', sort: 'title' },
      library,
      'strumming'
    ).artist,
    null
  )
})

test('从没存过 → 第一个标签页，不带任何筛选', () => {
  assert.deepEqual(reconcileBrowseState(EMPTY_BROWSE, library, 'strumming'), {
    category: 'strumming',
    artist: null,
    query: '',
    sort: 'title',
  })
})

test('排序方式：旧记录没有这个字段、或是不认识的值 → 按歌名', () => {
  storage.setItem('tabstand:browse', JSON.stringify({ category: 'strumming', artist: null, query: '' }))
  assert.equal(readBrowseState().sort, 'title')
  storage.setItem('tabstand:browse', JSON.stringify({ sort: 'weird' }))
  assert.equal(readBrowseState().sort, 'title')
})
