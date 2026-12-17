import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isRandomHotkey, navPool, sameSong, stepInPool } from './song-nav.mjs'
import { drawFromBag } from './shuffle-bag.mjs'

const song = (name, category, owner) => ({ name, category, owner })

const LIB = [
  song('a', 'strumming', '小红'),
  song('b', 'strumming', '小明'),
  song('c', 'strumming', '小红'),
  song('d', 'fingerstyle', '小红'),
  song('e', 'fingerstyle', '小明'),
]

test('池限定在当前分类内', () => {
  const pool = navPool(LIB, song('d', 'fingerstyle', '小红'), null)
  assert.deepEqual(
    pool.map((s) => s.name),
    ['d', 'e']
  )
})

test('池按角色收窄，且保持清单顺序', () => {
  const pool = navPool(LIB, song('a', 'strumming', '小红'), '小红')
  assert.deepEqual(
    pool.map((s) => s.name),
    ['a', 'c']
  )
})

// The role filter must never exclude the song being viewed — 下一首 needs
// an anchor to count from. But it stays a one-song exception: widening to
// the whole category would leak every other 角色 back into the pool, and
// every hop from there would keep it leaked.
test('当前歌不属于所选角色时，只把它自己留作锚点', () => {
  const pool = navPool(LIB, song('b', 'strumming', '小明'), '小红')
  assert.deepEqual(
    pool.map((s) => s.name),
    ['a', 'b', 'c']
  )
})

test('别的角色的歌不会因为锚点而混进来', () => {
  const lib = [
    song('a', 'strumming', '小红'),
    song('b', 'strumming', '小明'),
    song('c', 'strumming', '小明'),
    song('d', 'strumming', '小红'),
  ]
  const pool = navPool(lib, song('b', 'strumming', '小明'), '小红')
  assert.deepEqual(
    pool.map((s) => s.name),
    ['a', 'b', 'd']
  )
})

// The leak that this replaces: one off-role song used to widen the pool to
// the whole category, so 随机 could deal any 角色 — and the song it dealt
// was off-role too, keeping the pool wide for the rest of the session.
test('从别人的歌随机跳出去，落点仍属于所选角色', () => {
  const lib = [
    song('a', 'strumming', '小红'),
    song('b', 'strumming', '小明'),
    song('c', 'strumming', '小明'),
  ]
  const current = song('b', 'strumming', '小明')
  const pool = navPool(lib, current, '小红')
  const keyOf = (x) => `${x.category}/${x.name}`
  for (const rng of [() => 0, () => 0.5, () => 0.999]) {
    const pick = drawFromBag(new Set(), pool, keyOf(current), keyOf, rng)
    assert.equal(pick.owner, '小红')
  }
})

test('锚点在角色内时，随机只发同角色的歌', () => {
  const keyOf = (x) => `${x.category}/${x.name}`
  const bag = new Set()
  const current = song('a', 'strumming', '小红')
  const pool = navPool(LIB, current, '小红')
  for (let i = 0; i < 20; i++) {
    const pick = drawFromBag(bag, pool, keyOf(current), keyOf)
    assert.equal(pick.owner, '小红')
  }
})

// 全部 means 全部 — the same code path must not quietly stay narrowed.
test('选全部时池就是整个分类', () => {
  const pool = navPool(LIB, song('a', 'strumming', '小红'), null)
  assert.deepEqual(
    pool.map((s) => s.name),
    ['a', 'b', 'c']
  )
})

// A 角色 with nothing in this category has nowhere to hop to; hiding the
// controls is the honest answer, not a silent fall back to everyone else.
test('所选角色在本分类没有谱 → 只剩锚点，无处可去', () => {
  const lib = [song('a', 'fingerstyle', '小明'), song('b', 'strumming', '小红')]
  const current = song('a', 'fingerstyle', '小明')
  const pool = navPool(lib, current, '小红')
  assert.deepEqual(
    pool.map((s) => s.name),
    ['a']
  )
  assert.equal(stepInPool(pool, current, 1), null)
})

test('顺序下一首取相邻曲，末尾回卷到第一首', () => {
  const pool = navPool(LIB, song('a', 'strumming', '小红'), null)
  assert.equal(stepInPool(pool, song('a', 'strumming'), 1).name, 'b')
  assert.equal(stepInPool(pool, song('c', 'strumming'), 1).name, 'a')
  assert.equal(stepInPool(pool, song('a', 'strumming'), -1).name, 'c')
})

test('同名不同分类不算同一首', () => {
  assert.equal(sameSong(song('a', 'strumming'), song('a', 'fingerstyle')), false)
  const cross = [song('a', 'strumming', '小红'), song('a', 'fingerstyle', '小红')]
  assert.equal(navPool(cross, song('a', 'fingerstyle', '小红'), null).length, 1)
})

test('池里只有自己 / 池为空 → 无处可去', () => {
  assert.equal(stepInPool([song('a', 'strumming')], song('a', 'strumming'), 1), null)
  assert.equal(stepInPool([], song('a', 'strumming'), 1), null)
})

// Manifest can lag behind a rename: the viewed song is simply gone.
test('当前歌不在池中时从池首开始', () => {
  const pool = [song('a', 'strumming'), song('b', 'strumming')]
  assert.equal(stepInPool(pool, song('zzz', 'strumming'), 1).name, 'a')
})

// ------------------------------------------------------------
// Enter → 随机下一首 hotkey guard
// ------------------------------------------------------------

const key = (over = {}) => ({
  key: 'Enter',
  repeat: false,
  isComposing: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  targetTag: 'BODY',
  targetEditable: false,
  overlayOpen: false,
  ...over,
})

test('裸 Enter 触发随机', () => {
  assert.equal(isRandomHotkey(key()), true)
})

test('踏板翻页键不触发随机', () => {
  for (const k of [' ', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp']) {
    assert.equal(isRandomHotkey(key({ key: k })), false, k)
  }
})

test('按住 Enter 的自动重复不连抽', () => {
  assert.equal(isRandomHotkey(key({ repeat: true })), false)
})

test('输入法组字中的 Enter 不触发', () => {
  assert.equal(isRandomHotkey(key({ isComposing: true })), false)
})

test('带修饰键的 Enter 不触发', () => {
  for (const m of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
    assert.equal(isRandomHotkey(key({ [m]: true })), false, m)
  }
})

test('焦点在输入框或可交互控件上时，Enter 留给控件自己', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A']) {
    assert.equal(isRandomHotkey(key({ targetTag: tag })), false, tag)
  }
  assert.equal(isRandomHotkey(key({ targetEditable: true })), false)
})

test('弹层打开时不换歌', () => {
  assert.equal(isRandomHotkey(key({ overlayOpen: true })), false)
})
