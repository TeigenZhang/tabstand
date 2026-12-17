import test from 'node:test'
import assert from 'node:assert/strict'
import { safeLibrarySegments } from './libraryPath'

// 访客边界：路径段里不能藏能挪动路径的东西（解码后的 %2F、..）

test('普通的 分类/歌/页 原样放行', () => {
  assert.deepEqual(safeLibrarySegments(['strumming', '海阔天空 (Beyond)', '1.jpg']), [
    'strumming',
    '海阔天空 (Beyond)',
    '1.jpg',
  ])
  assert.deepEqual(
    safeLibrarySegments(['strumming', '歌', 'versions', '简单版', '1.png'])?.length,
    5
  )
})

test('段内带斜杠（%2F 解码而来）→ 拒绝', () => {
  assert.equal(safeLibrarySegments(['strumming', 'mine', '../../strumming/theirs/1.jpg']), null)
  assert.equal(safeLibrarySegments(['strumming', 'a/b', '1.jpg']), null)
  assert.equal(safeLibrarySegments(['strumming', 'a\\b', '1.jpg']), null)
})

test('点段、空段、NUL → 拒绝', () => {
  assert.equal(safeLibrarySegments(['strumming', '..', 'x', '1.jpg']), null)
  assert.equal(safeLibrarySegments(['.', 'song', '1.jpg']), null)
  assert.equal(safeLibrarySegments(['strumming', '', '1.jpg']), null)
  assert.equal(safeLibrarySegments(['strumming', 'song', '1.jpg\0.png']), null)
  assert.equal(safeLibrarySegments([]), null)
})

test('名字里正常的点不误伤', () => {
  assert.ok(safeLibrarySegments(['strumming', 'Mr. Brightside', '1...jpg']))
})
