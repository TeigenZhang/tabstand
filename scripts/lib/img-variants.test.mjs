import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { getVariant, isVariant, readPageSize, VARIANTS } from './img-variants.mjs'

// ============================================================
// img-variants.test.mjs — node --test
//
// 弱网下首页只该拉缩略图、看谱拉压过的大图：变体按需生成、落盘缓存、
// 原图一改（mtime 变）就换新，旧的那份顺手清掉。
// ============================================================

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'img-variants-test-'))
}

// A noisy page compresses badly as PNG and well as WebP — like a real scan
async function writePage(dir, name, { width = 1200, height = 1700, noise = true } = {}) {
  const channels = 3
  const raw = Buffer.alloc(width * height * channels, 255)
  if (noise) for (let i = 0; i < raw.length; i += 7) raw[i] = (i * 31) % 256
  const file = path.join(dir, name)
  await sharp(raw, { raw: { width, height, channels } }).png().toFile(file)
  return file
}

test('isVariant 只认已定义的变体名', () => {
  assert.equal(isVariant('thumb'), true)
  assert.equal(isVariant('view'), true)
  assert.equal(isVariant('original'), false)
  assert.equal(isVariant('__proto__'), false)
  assert.equal(isVariant(null), false)
})

test('thumb：缩到 480 宽的 WebP，整页不裁', async () => {
  const lib = tmpDir()
  const cacheDir = tmpDir()
  const file = await writePage(lib, '1.png')
  const out = await getVariant(file, 'thumb', { cacheDir })
  assert.equal(out.contentType, 'image/webp')
  const meta = await sharp(out.data).metadata()
  assert.equal(meta.width, VARIANTS.thumb.width)
  assert.equal(meta.height, Math.round((1700 / 1200) * VARIANTS.thumb.width))
})

test('view：比上限窄的图不放大', async () => {
  const lib = tmpDir()
  const file = await writePage(lib, '1.png', { width: 900, height: 1300 })
  const out = await getVariant(file, 'view', { cacheDir: tmpDir() })
  assert.equal((await sharp(out.data).metadata()).width, 900)
})

test('第二次命中磁盘缓存，不再编码', async () => {
  const lib = tmpDir()
  const cacheDir = tmpDir()
  const file = await writePage(lib, '1.png')
  const first = await getVariant(file, 'thumb', { cacheDir })
  const cached = fs.readdirSync(cacheDir)
  assert.equal(cached.length, 1)
  // Tamper with the cached bytes: a hit must serve them as-is
  fs.writeFileSync(path.join(cacheDir, cached[0]), Buffer.from('cached'))
  const second = await getVariant(file, 'thumb', { cacheDir })
  assert.notDeepEqual(first.data, second.data)
  assert.equal(second.data.toString(), 'cached')
})

test('原图改了（mtime 变）→ 重新生成，旧缓存删掉', async () => {
  const lib = tmpDir()
  const cacheDir = tmpDir()
  const file = await writePage(lib, '1.png')
  await getVariant(file, 'thumb', { cacheDir })
  const before = fs.readdirSync(cacheDir)
  const later = new Date(Date.now() + 60_000)
  fs.utimesSync(file, later, later)
  await getVariant(file, 'thumb', { cacheDir })
  const after = fs.readdirSync(cacheDir)
  assert.equal(after.length, 1)
  assert.notEqual(after[0], before[0])
})

test('压完反而更大 → 退回原图字节，contentType 为 null 由调用方按扩展名给', async () => {
  const lib = tmpDir()
  const cacheDir = tmpDir()
  // Source is already a heavily compressed WebP: re-encoding at q80 only grows it
  const png = await writePage(lib, 'src.png', { width: 600, height: 800 })
  const file = path.join(lib, 'small.webp')
  await sharp(png).webp({ quality: 5 }).toFile(file)
  const orig = fs.readFileSync(file)
  const out = await getVariant(file, 'view', { cacheDir })
  assert.equal(out.contentType, null)
  assert.deepEqual(out.data, orig)
  // …and the decision is cached as a marker, not a second copy of the bytes
  const [marker] = fs.readdirSync(cacheDir)
  assert.ok(marker.endsWith('.orig'))
  assert.equal(fs.statSync(path.join(cacheDir, marker)).size, 0)
  assert.equal((await getVariant(file, 'view', { cacheDir })).contentType, null)
})

test('同一变体并发请求只编码一次', async () => {
  const lib = tmpDir()
  const cacheDir = tmpDir()
  const file = await writePage(lib, '1.png')
  const [a, b] = await Promise.all([
    getVariant(file, 'thumb', { cacheDir }),
    getVariant(file, 'thumb', { cacheDir }),
  ])
  assert.equal(a, b)
})

test('文件不存在 → 抛错（路由据此回 404）', async () => {
  await assert.rejects(getVariant(path.join(tmpDir(), 'nope.png'), 'thumb', { cacheDir: tmpDir() }))
})

test('readPageSize 读尺寸，读不了返回 null', async () => {
  const lib = tmpDir()
  const file = await writePage(lib, '1.png', { width: 640, height: 900, noise: false })
  assert.deepEqual(await readPageSize(file), { width: 640, height: 900 })
  assert.equal(await readPageSize(path.join(lib, 'missing.png')), null)
})

test('readPageSize 按 EXIF 方向换宽高（手机竖拍）', async () => {
  const lib = tmpDir()
  const file = path.join(lib, 'rot.jpg')
  await sharp({ create: { width: 800, height: 600, channels: 3, background: '#fff' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toFile(file)
  assert.deepEqual(await readPageSize(file), { width: 600, height: 800 })
})
