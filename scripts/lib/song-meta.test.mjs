import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_MODELS, isModelGone, modelChain, parseMeta } from './song-meta.mjs'

const BATCH = [
  { title: '漠河舞厅', artist: '柳爽' },
  { title: '水星记', artist: '郭顶' },
  { title: '恋恋风尘', artist: '老狼' },
]

const row = (i, t, k, n, l) => (l === undefined ? { i, t, k, n } : { i, t, k, n, l })
const one = (...args) => JSON.stringify([row(...args)])

test('干净的 JSON 数组', () => {
  assert.deepEqual(parseMeta(one(0, '漠河舞厅', 'sing', '民谣男声，慢速三拍'), BATCH), {
    0: { kind: 'sing', note: '民谣男声，慢速三拍', lang: null },
  })
})

test('包在 ``` 代码围栏里也能解析', () => {
  const raw = '```json\n' + one(1, '水星记', 'sing', '抒情摇滚，副歌绵长') + '\n```'
  assert.deepEqual(parseMeta(raw, BATCH), { 1: { kind: 'sing', note: '抒情摇滚，副歌绵长', lang: null } })
})

test('前后带闲聊文字也能解析', () => {
  const raw = '好的：\n' + one(2, '恋恋风尘', 'sing', '校园民谣') + '\n希望有帮助！'
  assert.deepEqual(parseMeta(raw, BATCH), { 2: { kind: 'sing', note: '校园民谣', lang: null } })
})

test('三种分类都认', () => {
  const raw = JSON.stringify([
    row(0, '漠河舞厅', 'sing', 'a'),
    row(1, '水星记', 'inst', 'b'),
    row(2, '恋恋风尘', 'skip', 'c'),
  ])
  const out = parseMeta(raw, BATCH)
  assert.deepEqual([out[0].kind, out[1].kind, out[2].kind], ['sing', 'inst', 'skip'])
})

test('分类值不认识 → 整条丢弃（宁可没有，不要瞎猜）', () => {
  assert.deepEqual(parseMeta(one(0, '漠河舞厅', 'maybe', '说明'), BATCH), {})
  assert.deepEqual(parseMeta(JSON.stringify([{ i: 0, t: '漠河舞厅', n: '缺分类' }]), BATCH), {})
})

test('速写缺失但分类有效 → 保留分类，速写为空', () => {
  const raw = JSON.stringify([{ i: 0, t: '漠河舞厅', k: 'sing' }])
  assert.deepEqual(parseMeta(raw, BATCH), { 0: { kind: 'sing', note: '', lang: null } })
})

// 实测踩到的坑：模型漏掉一行后序号整体前移，
// 结果上一首的速写被安到下一首头上。
test('歌名回抄对不上就丢弃——杀掉序号漂移', () => {
  const raw = JSON.stringify([
    row(0, '漠河舞厅', 'sing', '对的'),
    row(1, '恋恋风尘', 'sing', '错位的'),
    row(2, '别的歌', 'sing', '也错位'),
  ])
  assert.deepEqual(parseMeta(raw, BATCH), { 0: { kind: 'sing', note: '对的', lang: null } })
})

// 实测：模型回抄的是整行「歌名 - 歌手」，不是光歌名
test('回抄整行「歌名 - 歌手」也算对上', () => {
  assert.deepEqual(parseMeta(one(1, '水星记 - 郭顶', 'sing', '抒情'), BATCH), {
    1: { kind: 'sing', note: '抒情', lang: null },
  })
})

// Codex review 抓到的：按第一个破折号切，会把标题里本来就有破折号的
// 歌截断，本该匹配的行被丢掉，那首歌就永远进不了缓存也过不了严格筛选。
test('标题本身含破折号时，回抄整行仍能对上', () => {
  const batch = [{ title: '温柔 - Blue20th', artist: '五月天' }]
  const raw = JSON.stringify([{ i: 0, t: '温柔 - Blue20th - 五月天', k: 'sing', n: '摇滚' }])
  assert.deepEqual(parseMeta(raw, batch), { 0: { kind: 'sing', note: '摇滚', lang: null } })
})

test('标题含破折号时，回抄别的歌照样拒收', () => {
  const batch = [{ title: '温柔 - Blue20th', artist: '五月天' }]
  const raw = JSON.stringify([{ i: 0, t: '倔强 - 五月天', k: 'sing', n: '错的' }])
  assert.deepEqual(parseMeta(raw, batch), {})
})

test('模型没回抄歌名时按序号采信', () => {
  const raw = JSON.stringify([{ i: 1, k: 'inst', n: '没回抄' }])
  assert.deepEqual(parseMeta(raw, BATCH), { 1: { kind: 'inst', note: '没回抄', lang: null } })
})

test('越界序号被丢弃', () => {
  assert.deepEqual(parseMeta(one(9, '漠河舞厅', 'sing', '越界'), BATCH), {})
})

test('负序号被丢弃', () => {
  assert.deepEqual(parseMeta(one(-1, '漠河舞厅', 'sing', '坏'), BATCH), {})
})

// 实测踩到的坑：给模型看曲库后它编造「你弹过某某的歌」，
// 关于用户自己谱库的假陈述比没有速写更糟。
test('声称听者弹过什么的句子被剥掉，分类保留', () => {
  for (const n of ['你弹过《漠河舞厅》，这首类似', '和你的曲库很搭', '你库里有这位歌手']) {
    const out = parseMeta(one(0, '漠河舞厅', 'sing', n), BATCH)
    assert.deepEqual(out, { 0: { kind: 'sing', note: '', lang: null } }, `应剥掉：${n}`)
  }
})

test('正常的歌曲速写不被误伤', () => {
  assert.deepEqual(parseMeta(one(0, '漠河舞厅', 'sing', '民谣男声，中低音区，扫弦为主'), BATCH), {
    0: { kind: 'sing', note: '民谣男声，中低音区，扫弦为主', lang: null },
  })
})

test('模型跑题 / 空回复 → 空对象，不抛错', () => {
  assert.deepEqual(parseMeta('抱歉我做不到', BATCH), {})
  assert.deepEqual(parseMeta('', BATCH), {})
  assert.deepEqual(parseMeta(null, BATCH), {})
  assert.deepEqual(parseMeta(undefined, BATCH), {})
})

test('被截断的 JSON → 空对象', () => {
  assert.deepEqual(parseMeta('[{"i":0,"t":"漠河舞厅","k":"sing","n":"民谣', BATCH), {})
})

test('超长速写被截断，防止撑爆卡片', () => {
  const long = '很'.repeat(100)
  assert.equal(parseMeta(one(0, '漠河舞厅', 'sing', long), BATCH)[0].note.length, 40)
})

test('顶层不是数组 → 空对象', () => {
  assert.deepEqual(parseMeta('{"i":0,"k":"sing","n":"对象不是数组"}', BATCH), {})
})

test('不传 batch 时跳过歌名校验（向后兼容）', () => {
  assert.deepEqual(parseMeta(one(5, '随便', 'sing', '速写')), {
    5: { kind: 'sing', note: '速写', lang: null },
  })
})

// ------------------------------------------------------------
// 演唱语言 —— 「这首是日语，唱不了」那一栏
// ------------------------------------------------------------

test('六种语言 + 纯器乐都认', () => {
  const batch = [{ title: 'a' }, { title: 'b' }, { title: 'c' }]
  const raw = JSON.stringify([
    row(0, 'a', 'sing', '', 'ja'),
    row(1, 'b', 'sing', '', 'yue'),
    row(2, 'c', 'inst', '', 'none'),
  ])
  const out = parseMeta(raw, batch)
  assert.deepEqual([out[0].lang, out[1].lang, out[2].lang], ['ja', 'yue', 'none'])
})

// 分类是硬要求（认不出就整条丢），语言不是：曲风判断本身还有用，
// 而未知语言在排序里根本不参与过滤，留着比丢掉整行强。
test('语言认不出 → 记成 null，分类照常保留', () => {
  const batch = [{ title: 'a' }]
  assert.deepEqual(parseMeta(JSON.stringify([row(0, 'a', 'sing', '速写', '火星语')]), batch), {
    0: { kind: 'sing', note: '速写', lang: null },
  })
})

// 语言字段是后加的：老缓存条目没有 l，重新问一次就补上了。
// 关键是「问过但没答上来」(null) 和「从没问过」(undefined) 必须能分开，
// 否则每次刷新都会为同一首答不出的歌重复付费。
test('缺 l 字段 → lang 为 null（而不是 undefined）', () => {
  const batch = [{ title: 'a' }]
  const out = parseMeta(JSON.stringify([row(0, 'a', 'sing', '速写')]), batch)
  assert.equal(out[0].lang, null)
  assert.ok('lang' in out[0])
})

// ------------------------------------------------------------
// Model chain — OpenRouter retires models without notice
// ------------------------------------------------------------

test('modelChain: no override → default chain with a fallback', () => {
  assert.deepEqual(modelChain(undefined), DEFAULT_MODELS)
  assert.deepEqual(modelChain('  '), DEFAULT_MODELS)
  assert.ok(DEFAULT_MODELS.length >= 2)
})

test('modelChain: override may list several, comma-separated', () => {
  assert.deepEqual(modelChain('a/x'), ['a/x'])
  assert.deepEqual(modelChain('a/x, b/y ,'), ['a/x', 'b/y'])
})

test('isModelGone: the retirement message and 404 mean "try the next model"', () => {
  assert.ok(
    isModelGone(
      400,
      'google/gemini-2.5-flash is no longer available on OpenRouter: no provider serves this model anymore.'
    )
  )
  assert.ok(isModelGone(404, ''))
  assert.ok(isModelGone(400, 'foo/bar is not a valid model ID'))
})

test('isModelGone: transient failures are NOT a reason to abandon a model', () => {
  assert.equal(isModelGone(429, 'Rate limit exceeded'), false)
  assert.equal(isModelGone(502, 'Provider returned error'), false)
  assert.equal(isModelGone(408, 'This operation was aborted'), false)
})
