import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAddedAt } from './added-at.mjs'

// ============================================================
// added-at.test.mjs — node --test
//
// 「按添加时间」排序的时间从哪来：入库时写进 meta.json 的 addedAt 为准；
// 老歌没有这个字段，退回目录的创建时间（birthtime），再退回 mtime。
// ============================================================

const stat = { birthtimeMs: 2000.7, mtimeMs: 5000 }

test('meta.addedAt 合法 → 用它', () => {
  assert.equal(resolveAddedAt({ addedAt: '2026-12-14T08:00:00.000Z' }, stat), Date.parse('2026-12-14T08:00:00.000Z'))
})

test('没有 addedAt → 目录创建时间（取整）', () => {
  assert.equal(resolveAddedAt({}, stat), 2000)
})

test('addedAt 是乱写的 → 当它不存在', () => {
  assert.equal(resolveAddedAt({ addedAt: 'yesterday-ish' }, stat), 2000)
  assert.equal(resolveAddedAt({ addedAt: 12345 }, stat), 2000)
})

test('文件系统不提供创建时间（birthtime 为 0）→ 用 mtime', () => {
  assert.equal(resolveAddedAt({}, { birthtimeMs: 0, mtimeMs: 5000 }), 5000)
})

test('连 stat 都没有 → 0，排到最后而不是崩溃', () => {
  assert.equal(resolveAddedAt({}, null), 0)
})
