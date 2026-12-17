import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The library root is read at module load, so it has to be pointed at a
// scratch directory BEFORE libraryFs is imported. The manifest path is
// redirected too, or a rescan would rewrite the real data/manifest.json.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tabstand-lib-'))
process.env.TABSTAND_LIBRARY_DIR = ROOT
process.env.TABSTAND_MANIFEST_FILE = path.join(ROOT, 'manifest.json')

const {
  CommitConflictError,
  appendToExistingSong,
  buildSongMeta,
  landNewSong,
  resolveCommitTarget,
} = await import('./libraryCommit')

// ============================================================
// 入库路径。图片导入和生成谱现在走同一份代码，所以这里挂了会同时
// 毁掉两个功能——「两份不同的编配被悄悄交错进同一首歌」正是这层
// 要防的事。
// ============================================================

const song = (category: string, name: string) => path.join(ROOT, category, name)

const seed = (category: string, name: string, pages: number, meta?: object) => {
  const dir = song(category, name)
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 1; i <= pages; i += 1) fs.writeFileSync(path.join(dir, `${i}.png`), 'x')
  if (meta) fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta))
  return dir
}

const buildDir = (files: string[]) => {
  const dir = fs.mkdtempSync(path.join(ROOT, '.build-'))
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), 'x')
  }
  return dir
}

const reset = () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'strumming'), { recursive: true })
  fs.mkdirSync(path.join(ROOT, 'fingerstyle'), { recursive: true })
}

// ------------------------------------------------------------
// 目标解析
// ------------------------------------------------------------

test('全新歌落在同名目录，且被认作新歌', () => {
  reset()
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  assert.equal(target.dirName, '南北')
  assert.equal(target.songExisted, false)
  assert.equal(target.relTarget, '.')
})

test('目标已有页面时抛冲突，而不是交错进去', () => {
  reset()
  seed('strumming', '南北', 3)
  assert.throws(
    () => resolveCommitTarget({ category: 'strumming', name: '南北' }),
    (error: unknown) => error instanceof CommitConflictError && error.existingPages === 3
  )
})

test('明确 append 才允许追加', () => {
  reset()
  seed('strumming', '南北', 3)
  const target = resolveCommitTarget({ category: 'strumming', name: '南北', mode: 'append' })
  assert.equal(target.songExisted, true)
})

test('版本落到 versions/<名字> 下，与主谱互不冲突', () => {
  reset()
  seed('strumming', '南北', 3)
  const target = resolveCommitTarget({ category: 'strumming', name: '南北', version: '简单版' })
  assert.equal(target.relTarget, path.join('versions', '简单版'))
  assert.equal(path.basename(target.targetDir), '简单版')
})

test('同名不同歌用歌手消歧，干净标题存进 meta.title', () => {
  reset()
  seed('strumming', '姑娘', 2)
  const target = resolveCommitTarget({
    category: 'strumming',
    name: '姑娘',
    artist: '隔壁老樊',
    mode: 'newsong',
  })
  assert.equal(target.dirName, '姑娘 (隔壁老樊)')
  assert.deepEqual(buildSongMeta(target, { artist: '隔壁老樊' }), {
    title: '姑娘',
    artist: '隔壁老樊',
  })
})

test('歌手名不能当路径时退回数字编号', () => {
  reset()
  seed('strumming', '姑娘', 2)
  const target = resolveCommitTarget({
    category: 'strumming',
    name: '姑娘',
    artist: '../evil',
    mode: 'newsong',
  })
  assert.equal(target.dirName, '姑娘 (2)')
})

test('空的残留目录不算「已存在」——否则重试会丢掉角色', () => {
  reset()
  fs.mkdirSync(song('strumming', '南北'), { recursive: true })
  fs.mkdirSync(path.join(song('strumming', '南北'), 'versions', '空版本'), { recursive: true })
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  assert.equal(target.songExisted, false)
})

test('只有 meta.json 也算已存在——那是一首被管理过的歌', () => {
  reset()
  const dir = song('strumming', '南北')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'meta.json'), '{"owner":"小红"}')
  assert.equal(resolveCommitTarget({ category: 'strumming', name: '南北' }).songExisted, true)
})

test('非法分类与非法歌名被拒', () => {
  reset()
  assert.throws(() => resolveCommitTarget({ category: 'solo', name: '南北' }), /非法分类/)
  assert.throws(() => resolveCommitTarget({ category: 'strumming', name: '../x' }), /非法名称/)
  assert.throws(() => resolveCommitTarget({ category: 'strumming', name: '.hidden' }), /非法名称/)
})

// ------------------------------------------------------------
// 原子落盘
// ------------------------------------------------------------

test('构建目录整体落盘：页面与 meta 一起出现', () => {
  reset()
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  const build = buildDir(['1.png', '2.png', 'meta.json'])
  landNewSong(build, target.songDir)

  assert.deepEqual(fs.readdirSync(target.songDir).sort(), ['1.png', '2.png', 'meta.json'])
  assert.equal(fs.existsSync(build), false, '构建目录应被消耗掉')
})

test('额外的源文件目录跟着页面一起落盘', () => {
  reset()
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  const build = buildDir(['1.png', '.tabstand/score.json', '.tabstand/analysis.json'])
  landNewSong(build, target.songDir)

  assert.ok(fs.existsSync(path.join(target.songDir, '.tabstand', 'score.json')))
  assert.ok(fs.existsSync(path.join(target.songDir, '1.png')))
})

test('落盘会清掉空的残留目录，不会 ENOTEMPTY', () => {
  reset()
  fs.mkdirSync(path.join(song('strumming', '南北'), 'versions', '空'), { recursive: true })
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  landNewSong(buildDir(['1.png']), target.songDir)
  assert.deepEqual(fs.readdirSync(target.songDir), ['1.png'])
})

test('落盘失败时构建目录被清理，不留垃圾', () => {
  reset()
  const build = buildDir(['1.png'])
  // 目标路径下有一个同名文件，rename 必然失败
  const blocked = path.join(ROOT, 'strumming', 'blocked')
  fs.mkdirSync(path.dirname(blocked), { recursive: true })
  assert.throws(() => landNewSong(build, path.join(blocked, 'x', 'y', 'z', '..', '\0')))
  assert.equal(fs.existsSync(build), false)
})

test('追加会把新页排在已有页之后，且不覆盖', () => {
  reset()
  seed('strumming', '南北', 2)
  const target = resolveCommitTarget({ category: 'strumming', name: '南北', mode: 'append' })
  const build = buildDir(['a.png', 'b.png'])
  appendToExistingSong(target, [path.join(build, 'a.png'), path.join(build, 'b.png')], {})

  assert.deepEqual(
    fs.readdirSync(target.songDir).filter((f) => f.endsWith('.png')).sort(),
    ['1.png', '2.png', '3.png', '4.png']
  )
})

test('追加时只在给了歌手名的情况下改 meta，不会把已有的清空', () => {
  reset()
  seed('strumming', '南北', 1, { artist: '鹿先森乐队', owner: '小红' })
  const target = resolveCommitTarget({ category: 'strumming', name: '南北', mode: 'append' })
  const build = buildDir(['a.png'])
  appendToExistingSong(target, [path.join(build, 'a.png')], {})

  const meta = JSON.parse(fs.readFileSync(path.join(target.songDir, 'meta.json'), 'utf-8'))
  assert.equal(meta.artist, '鹿先森乐队')
  assert.equal(meta.owner, '小红', '角色绝不能被追加操作改掉')
})

test('已存在的歌不写 owner——导入表单的默认值不能抢走别人的歌', () => {
  reset()
  seed('strumming', '南北', 1, { owner: '小明' })
  const target = resolveCommitTarget({ category: 'strumming', name: '南北', mode: 'append' })
  const build = buildDir(['a.png'])
  appendToExistingSong(target, [path.join(build, 'a.png')], { artist: '鹿先森乐队' })

  const meta = JSON.parse(fs.readFileSync(path.join(target.songDir, 'meta.json'), 'utf-8'))
  assert.equal(meta.owner, '小明')
  assert.equal(meta.artist, '鹿先森乐队')
})

test('新歌的 meta 只包含真正给出的字段', () => {
  reset()
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  assert.deepEqual(buildSongMeta(target, {}), {})
  assert.deepEqual(buildSongMeta(target, { artist: '  鹿先森乐队 ', owner: '小红' }), {
    artist: '鹿先森乐队',
    owner: '小红',
  })
  assert.deepEqual(buildSongMeta(target, { artist: '   ' }), {})
})

test('新歌记下入库时间，「按添加时间」排序靠它', () => {
  reset()
  const target = resolveCommitTarget({ category: 'strumming', name: '南北' })
  const at = new Date('2026-12-14T08:00:00.000Z')
  assert.deepEqual(buildSongMeta(target, { addedAt: at }), { addedAt: '2026-12-14T08:00:00.000Z' })
})
