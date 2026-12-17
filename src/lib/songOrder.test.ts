import test from 'node:test'
import assert from 'node:assert/strict'
import { orderSongs } from './songOrder'

// manifest order is already 按歌名 (scan sorts it); 'added' re-sorts newest first
const songs = [
  { name: 'a', addedAt: 100 },
  { name: 'b', addedAt: 300 },
  { name: 'c', addedAt: 200 },
  { name: 'd', addedAt: 300 },
]

test('按歌名：保持清单原顺序，且是同一个数组', () => {
  assert.equal(orderSongs(songs, 'title'), songs)
})

test('按添加时间：最新的在前，同一时刻保持原顺序', () => {
  assert.deepEqual(
    orderSongs(songs, 'added').map((s) => s.name),
    ['b', 'd', 'c', 'a']
  )
})

test('按添加时间不改动传入的数组', () => {
  const before = songs.map((s) => s.name)
  orderSongs(songs, 'added')
  assert.deepEqual(songs.map((s) => s.name), before)
})
