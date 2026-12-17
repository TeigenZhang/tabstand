import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tabstand-import-'))
process.env.TABSTAND_LIBRARY_DIR = ROOT
process.env.TABSTAND_MANIFEST_FILE = path.join(ROOT, 'manifest.json')

const { CommitConflictError, commitStaging, sniffImageType, validateUploadBuffer, writeStaging } =
  await import('./importServer')

// ============================================================
// 图片导入的入库流程。这条路径刚被改成和生成谱共用同一个提交器，
// 所以这些用例首先是那次重构的护栏：暂存被消费掉之后绝不可能
// 再次入库，页面与 meta 必须一起出现或一起不出现。
// ============================================================

/** A real 1×1 PNG — magic bytes and an IHDR the size reader can parse. */
function tinyPng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body) >>> 0)
    return Buffer.concat([length, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0, 0, 0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const reset = () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'strumming'), { recursive: true })
}

const stage = (id: string, pages = 2) => {
  writeStaging(
    id,
    Array.from({ length: pages }, () => ({ data: tinyPng(), ext: '.png' }))
  )
  return id
}

const songDir = (name: string) => path.join(ROOT, 'strumming', name)

// ------------------------------------------------------------
// 上传校验
// ------------------------------------------------------------

test('按 magic byte 判类型，不信客户端的后缀', () => {
  assert.equal(sniffImageType(tinyPng()), '.png')
  assert.equal(sniffImageType(Buffer.from('这其实是文本，只是叫 x.png')), null)
})

test('非图片一律拒绝', () => {
  assert.throws(() => validateUploadBuffer(Buffer.from('not an image at all')), /不是有效的图片/)
  assert.equal(validateUploadBuffer(tinyPng()), '.png')
})

// ------------------------------------------------------------
// 入库
// ------------------------------------------------------------

test('新歌入库：页面重编号为 1..N，暂存被消耗', () => {
  reset()
  const id = stage('sess-1', 3)
  const result = commitStaging({ id, category: 'strumming', name: '南北', artist: '鹿先森乐队', owner: '小红' })

  assert.equal(result.count, 3)
  assert.deepEqual(
    fs.readdirSync(songDir('南北')).filter((f) => f.endsWith('.png')).sort(),
    ['1.png', '2.png', '3.png']
  )
  const meta = JSON.parse(fs.readFileSync(path.join(songDir('南北'), 'meta.json'), 'utf-8'))
  assert.equal(meta.artist, '鹿先森乐队')
  assert.equal(meta.owner, '小红')
})

test('同一个暂存不可能入库两次——双击、刷新、第二个标签页都白搭', () => {
  reset()
  const id = stage('sess-2')
  commitStaging({ id, category: 'strumming', name: '南北' })
  assert.throws(() => commitStaging({ id, category: 'strumming', name: '南北' }), /暂存已失效/)
  // 而且没有产生重复的歌
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'strumming')), ['南北'])
})

test('目标已有页面时返回冲突，而不是把两份编配交错进去', () => {
  reset()
  commitStaging({ id: stage('sess-3'), category: 'strumming', name: '南北' })
  assert.throws(
    () => commitStaging({ id: stage('sess-4'), category: 'strumming', name: '南北' }),
    (error: unknown) => error instanceof CommitConflictError && error.existingPages === 2
  )
})

test('明确同意后可以追加，新页排在后面', () => {
  reset()
  commitStaging({ id: stage('sess-5', 2), category: 'strumming', name: '南北' })
  const result = commitStaging({
    id: stage('sess-6', 1),
    category: 'strumming',
    name: '南北',
    mode: 'append',
  })
  assert.equal(result.count, 1)
  assert.equal(fs.readdirSync(songDir('南北')).filter((f) => f.endsWith('.png')).length, 3)
})

test('版本落进 versions/<名字>，主谱不受影响', () => {
  reset()
  commitStaging({ id: stage('sess-7', 2), category: 'strumming', name: '南北' })
  commitStaging({ id: stage('sess-8', 1), category: 'strumming', name: '南北', version: '简单版' })

  assert.equal(fs.readdirSync(songDir('南北')).filter((f) => f.endsWith('.png')).length, 2)
  assert.deepEqual(fs.readdirSync(path.join(songDir('南北'), 'versions', '简单版')), ['1.png'])
})

test('同名不同歌落进消歧目录，干净标题写进 meta.title', () => {
  reset()
  commitStaging({ id: stage('sess-9'), category: 'strumming', name: '姑娘', artist: '陈楚生' })
  commitStaging({
    id: stage('sess-10'),
    category: 'strumming',
    name: '姑娘',
    artist: '隔壁老樊',
    mode: 'newsong',
  })

  const dirs = fs.readdirSync(path.join(ROOT, 'strumming')).sort()
  assert.deepEqual(dirs, ['姑娘', '姑娘 (隔壁老樊)'])
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'strumming', '姑娘 (隔壁老樊)', 'meta.json'), 'utf-8'))
  assert.equal(meta.title, '姑娘')
})

test('只入库选中的页，且保持预览里的顺序', () => {
  reset()
  const id = stage('sess-11', 3)
  const result = commitStaging({
    id,
    category: 'strumming',
    name: '南北',
    files: ['3.png', '1.png'],
  })
  assert.equal(result.count, 2)
  assert.deepEqual(
    fs.readdirSync(songDir('南北')).filter((f) => f.endsWith('.png')).sort(),
    ['1.png', '2.png']
  )
})

test('请求里引用不存在的文件名会被过滤掉，不能借此读到别处', () => {
  reset()
  const id = stage('sess-12', 2)
  assert.throws(
    () => commitStaging({ id, category: 'strumming', name: '南北', files: ['../../etc/passwd'] }),
    /没有选中任何页/
  )
})

test('失效的暂存 id 给出可操作的提示', () => {
  reset()
  assert.throws(
    () => commitStaging({ id: 'never-existed', category: 'strumming', name: '南北' }),
    /暂存已失效/
  )
})

// ------------------------------------------------------------
// 来源回链
// ------------------------------------------------------------

test('导入来源随暂存走到 meta.json——谱面页据此给出「打开原页」', () => {
  reset()
  const id = 'sess-src-1'
  writeStaging(id, [{ data: tinyPng(), ext: '.png' }], {
    site: '有谱么',
    url: 'https://yopu.co/view/Ab12Cd34',
  })
  commitStaging({ id, category: 'strumming', name: '南北' })
  const meta = JSON.parse(fs.readFileSync(path.join(songDir('南北'), 'meta.json'), 'utf-8'))
  assert.deepEqual(meta.source, { site: '有谱么', url: 'https://yopu.co/view/Ab12Cd34' })
})

test('来源边车不是页面——它绝不能被当成一张谱入库', () => {
  reset()
  const id = 'sess-src-2'
  writeStaging(id, [{ data: tinyPng(), ext: '.png' }], {
    site: '有谱么',
    url: 'https://yopu.co/view/Ab12Cd34',
  })
  commitStaging({ id, category: 'strumming', name: '南北' })
  assert.deepEqual(fs.readdirSync(songDir('南北')).sort(), ['1.png', 'meta.json'])
})

test('不能开的链接不算来源——href 里放 javascript: 是注入不是链接', () => {
  reset()
  const id = 'sess-src-3'
  writeStaging(id, [{ data: tinyPng(), ext: '.png' }], {
    site: '假的',
    // eslint-disable-next-line no-script-url
    url: 'javascript:alert(1)',
  })
  // 带上歌手，好让 meta.json 真的被写出来——否则「没有 source」会
  // 因为整个文件都不存在而假通过。
  commitStaging({ id, category: 'strumming', name: '南北', artist: '鹿先森乐队' })
  const meta = JSON.parse(fs.readFileSync(path.join(songDir('南北'), 'meta.json'), 'utf-8'))
  assert.equal(meta.artist, '鹿先森乐队')
  assert.equal(meta.source, undefined)
})

test('手动上传没有来源，meta 里就不该凭空多出一个 source', () => {
  reset()
  const id = stage('sess-src-4', 1)
  commitStaging({ id, category: 'strumming', name: '南北', artist: '鹿先森乐队' })
  const meta = JSON.parse(fs.readFileSync(path.join(songDir('南北'), 'meta.json'), 'utf-8'))
  assert.equal(meta.source, undefined)
  assert.equal(meta.artist, '鹿先森乐队')
})

test('往已有的歌追加页面，不会改写这首歌原本的来源', () => {
  reset()
  writeStaging('sess-src-5', [{ data: tinyPng(), ext: '.png' }], {
    site: '有谱么',
    url: 'https://yopu.co/view/Ab12Cd34',
  })
  commitStaging({ id: 'sess-src-5', category: 'strumming', name: '南北' })

  writeStaging('sess-src-6', [{ data: tinyPng(), ext: '.png' }], {
    site: '吉他社',
    url: 'https://www.jitashe.org/tab/99999/',
  })
  commitStaging({ id: 'sess-src-6', category: 'strumming', name: '南北', mode: 'append' })

  const meta = JSON.parse(fs.readFileSync(path.join(songDir('南北'), 'meta.json'), 'utf-8'))
  assert.deepEqual(meta.source, { site: '有谱么', url: 'https://yopu.co/view/Ab12Cd34' })
  assert.deepEqual(fs.readdirSync(songDir('南北')).sort(), ['1.png', '2.png', 'meta.json'])
})
