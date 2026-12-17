import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeLanguages } from './lang.mjs'
import { languagesFor, setLanguages } from './reco-prefs.mjs'

const prefs = (owners) => ({ owners })

test('没设置过 → null（交回给谱库推断）', () => {
  assert.equal(languagesFor(prefs({}), '小红'), null)
  assert.equal(languagesFor(prefs({ 小红: {} }), '小红'), null)
  assert.equal(languagesFor({ owners: {} }, null), null)
})

test('设置过就按设置的来', () => {
  assert.deepEqual(languagesFor(prefs({ 小红: { languages: ['zh', 'en'] } }), '小红'), ['zh', 'en'])
})

// 文件是可以手改的，改错了不该让第三的推荐凭空消失
test('手写的脏值被过滤，顺序按固定表归一', () => {
  // 大小写不容错是故意的：界面只会发规范值，手改错了宁可当没写
  const p = prefs({ 小红: { languages: ['EN', 'ja', '火星语', 'zh', 'ja'] } })
  assert.deepEqual(languagesFor(p, '小红'), ['zh', 'ja'])
})

// 一个个点掉最后会点成空数组。「我什么语言都不唱」不是任何人点
// chip 时的本意，只会得到一个只剩指弹的面板——按没设置处理。
test('空数组当作没设置', () => {
  assert.equal(languagesFor(prefs({ 小红: { languages: [] } }), '小红'), null)
  assert.equal(languagesFor(prefs({ 小红: { languages: ['火星语'] } }), '小红'), null)
})

test('角色之间互不干扰', () => {
  const p = prefs({ 小红: { languages: ['zh'] }, 小明: { languages: ['ja'] } })
  assert.deepEqual(languagesFor(p, '小红'), ['zh'])
  assert.deepEqual(languagesFor(p, '小明'), ['ja'])
})

test('setLanguages 不改原对象（写入前后都能安全比对）', () => {
  const before = prefs({ 小红: { languages: ['zh'] } })
  const after = setLanguages(before, '小红', ['zh', 'ja'])
  assert.deepEqual(before.owners['小红'].languages, ['zh'])
  assert.deepEqual(after.owners['小红'].languages, ['zh', 'ja'])
})

test('setLanguages 传 null 清空该角色的设置', () => {
  const after = setLanguages(prefs({ 小红: { languages: ['zh'] } }), '小红', null)
  assert.equal(languagesFor(after, '小红'), null)
})

test('normalizeLanguages 去重、剔无效、顺序稳定', () => {
  assert.deepEqual(normalizeLanguages(['ja', 'zh', 'ja']), ['zh', 'ja'])
  assert.deepEqual(normalizeLanguages(['none']), []) // 纯器乐不是一种「会唱的语言」
  assert.equal(normalizeLanguages('zh'), null)
  assert.equal(normalizeLanguages(null), null)
})
