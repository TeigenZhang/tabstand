import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_SEEN_KEYS, markSeen, seenKeysFor } from './reco-seen.mjs'

const NOW = 1_700_000_000_000
const empty = { owners: {} }

test('没看过任何东西时是空集合', () => {
  assert.equal(seenKeysFor(empty, '小红').size, 0)
  assert.equal(seenKeysFor(empty, null).size, 0)
})

test('记下之后就算看过', () => {
  const after = markSeen(empty, '小红', ['a', 'b'], NOW)
  assert.deepEqual([...seenKeysFor(after, '小红')].sort(), ['a', 'b'])
})

test('角色之间互不干扰——小明 看过的不算小红看过', () => {
  const after = markSeen(markSeen(empty, '小红', ['a'], NOW), '小明', ['b'], NOW)
  assert.deepEqual([...seenKeysFor(after, '小红')], ['a'])
  assert.deepEqual([...seenKeysFor(after, '小明')], ['b'])
})

test('多次记录是累加，不是覆盖', () => {
  const after = markSeen(markSeen(empty, '小红', ['a'], NOW), '小红', ['b'], NOW + 1)
  assert.deepEqual([...seenKeysFor(after, '小红')].sort(), ['a', 'b'])
})

test('不改原对象', () => {
  const before = markSeen(empty, '小红', ['a'], NOW)
  markSeen(before, '小红', ['b'], NOW + 1)
  assert.deepEqual([...seenKeysFor(before, '小红')], ['a'])
})

test('脏值被忽略', () => {
  const after = markSeen(empty, '小红', ['a', '', null, 42, undefined], NOW)
  assert.deepEqual([...seenKeysFor(after, '小红')], ['a'])
})

// 上限是防文件无限增长，不是功能。淘汰按「最近看到」而不是
// 「最早看到」——否则每天都会看到的那几首反而先被丢掉，
// 然后又变回「新的」。
test('超过上限时丢掉最久没再看到的那些', () => {
  const old = {}
  for (let i = 0; i < MAX_SEEN_KEYS; i++) old[`k${i}`] = NOW + i
  let store = { owners: { 小红: { keys: old } } }
  // k0 是最久没看到的；重新看一眼 k0 再塞进一个新的
  store = markSeen(store, '小红', ['k0'], NOW + 1_000_000)
  store = markSeen(store, '小红', ['fresh'], NOW + 1_000_001)
  const kept = seenKeysFor(store, '小红')
  assert.equal(kept.size, MAX_SEEN_KEYS)
  assert.ok(kept.has('fresh'), '新看到的必须留下')
  assert.ok(kept.has('k0'), '刚刚又看了一次的不该被淘汰')
  assert.ok(!kept.has('k1'), '真正最久没看到的才被淘汰')
})
