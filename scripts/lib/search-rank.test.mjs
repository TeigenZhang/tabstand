// ============================================================
// search-rank.test.mjs — node --test
//
// Fixtures are real result titles captured from live searches for
// songs already in the library, with the page that was actually
// imported marked `want`. Each test pins one ranking signal.
// ============================================================
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTabTitle } from './parse-title.mjs'
import { parseQuery, rankResults, siteAffinity, WEIGHTS } from './search-rank.mjs'
import { queryVariants, singleVariant } from './search-sources.mjs'

const ARTISTS = ['赵雷', '张韶涵', '陈鸿宇', '张靓颖']

// Build a search row the way searchSite does (title parsed for song/artist)
const row = (site, title, { free = true, query = '', want = false } = {}) => ({
  site,
  title,
  free,
  want,
  ...parseTabTitle(title, { query, knownArtists: ARTISTS }),
})

const rank = (rows, opts) =>
  rankResults(rows, { knownArtists: ARTISTS, category: 'strumming', ...opts })

test('parseQuery: 歌手在前/在后/连写都拆得开，未知词整句当歌名', () => {
  assert.deepEqual(parseQuery('赵雷 阿刁', ARTISTS), { song: '阿刁', artist: '赵雷' })
  assert.deepEqual(parseQuery('阿刁 赵雷', ARTISTS), { song: '阿刁', artist: '赵雷' })
  assert.deepEqual(parseQuery('赵雷阿刁', ARTISTS), { song: '阿刁', artist: '赵雷' })
  assert.deepEqual(parseQuery('阿刁', ARTISTS), { song: '阿刁', artist: '' })
  assert.deepEqual(parseQuery('张三 阿刁', ARTISTS), { song: '张三 阿刁', artist: '' })
})

test('queryVariants: 不再单独搜歌手名——它只会带回这位歌手的其他歌', () => {
  assert.deepEqual(queryVariants('赵雷 阿刁', ARTISTS), ['赵雷 阿刁', '阿刁'])
  assert.deepEqual(queryVariants('赵雷阿刁', ARTISTS), ['赵雷阿刁', '赵雷 阿刁', '阿刁'])
  assert.deepEqual(queryVariants('张三 阿刁', ARTISTS), ['张三 阿刁', '张三', '阿刁'])
})

test('singleVariant: 撞搜索锁的站只发一次，发歌名', () => {
  assert.equal(singleVariant('赵雷 阿刁', ARTISTS), '阿刁')
  assert.equal(singleVariant('阿刁', ARTISTS), '阿刁')
})

test('阿刁：C 调弹唱的易唱网免费谱压过吉他社光秃秃的标题和打谱网鼓谱', () => {
  const rows = [
    row('吉他社', '阿刁(音艺吉他弹唱教学:第五季第53集)'),
    row('吉他社', '阿刁'),
    row('吉他社', '阿刁（指弹谱）'),
    row('易唱网', '赵雷《阿刁》吉他谱_G调弹唱谱_吉他视频演示'),
    row('易唱网', '阿刁吉他谱 张韶涵/赵雷 高清图片谱 吉他弹唱示范视频'),
    row('易唱网', '阿刁吉他谱 赵雷 C调弹唱谱 高清六线谱', { want: true }),
    row('打谱网', '赵雷《阿刁》鼓谱_架子鼓谱', { free: false }),
    row('打谱网', '赵雷《阿刁》吉他谱_C调吉他弹唱谱', { free: false }),
  ]
  const ranked = rank(rows, { query: '阿刁', siteCounts: { 易唱网: 6, 吉他社: 1 } })
  assert.equal(ranked[0].want, true)
  assert.equal(ranked.at(-1).title, '赵雷《阿刁》鼓谱_架子鼓谱')
})

test('歌名精确命中优先于包含关系：十九岁 ≠ 十九岁时候的歌', () => {
  const rows = [
    row('易唱网', '十九岁时候的歌吉他谱 赵雷 C调弹唱谱'),
    row('打谱网', '赵雷《十九岁》吉他谱_G调吉他弹唱谱', { free: false, want: true }),
  ]
  assert.equal(rank(rows, { query: '十九岁' })[0].want, true)
})

test('查询点名歌手：歌手对得上的加分，别的已知歌手扣分', () => {
  const rows = [
    row('打谱网', '张韶涵《阿刁》吉他谱_C调弹唱谱', { query: '赵雷 阿刁' }),
    row('打谱网', '赵雷《阿刁》吉他谱_G调弹唱谱', { query: '赵雷 阿刁', want: true }),
  ]
  assert.equal(rank(rows, { query: '赵雷 阿刁' })[0].want, true)
})

test('画：C 调偏好压过站点偏好，多数派歌手不惩罚没署名的标题', () => {
  const rows = [
    row('吉他园地', '画吉他谱_赵雷_E调编配版吉他弹唱谱'),
    row('吉他园地', '画吉他谱_赵雷_吉他弹唱教学视频_E调吉他谱'),
    row('绵羊乐谱', '画 （ 《画》C调简单版）', { want: true }),
    row('易唱网', '张靓颖《画》吉他谱_G调弹唱谱'),
  ]
  const ranked = rank(rows, { query: '画', siteCounts: { 易唱网: 6, 吉他园地: 2 } })
  assert.equal(ranked[0].want, true)
  assert.equal(ranked.at(-1).title, '张靓颖《画》吉他谱_G调弹唱谱')
})

test('分类决定弹唱/指弹谁在前', () => {
  const rows = [row('吉他社', '鼓楼（指弹谱）'), row('吉他社', '鼓楼（弹唱谱）')]
  assert.equal(rank(rows, { query: '鼓楼', category: 'strumming' })[0].title, '鼓楼（弹唱谱）')
  assert.equal(rank(rows, { query: '鼓楼', category: 'fingerstyle' })[0].title, '鼓楼（指弹谱）')
})

test('C调 识别不误伤 升C调 / #C调', () => {
  const rows = [row('吉他社', '鼓楼 升C调'), row('吉他社', '鼓楼 C调')]
  assert.equal(rank(rows, { query: '鼓楼', category: 'archive' })[0].title, '鼓楼 C调')
})

test('站点亲和度：对数衰减并封顶，只用来打破平局', () => {
  assert.equal(siteAffinity(0), 0)
  assert.equal(siteAffinity(1), 1)
  assert.equal(siteAffinity(100), WEIGHTS.siteMax)
  assert.ok(WEIGHTS.siteMax < WEIGHTS.free)
})

test('相关度分层：再多的偏好分也抬不起一首不对的歌', () => {
  const rows = [
    row('易唱网', '成都吉他谱 赵雷 C调弹唱谱', { query: '赵雷 阿刁' }),
    row('吉他社', '阿刁（指弹谱）', { free: false, want: true }),
  ]
  const ranked = rank(rows, { query: '赵雷 阿刁', siteCounts: { 易唱网: 50 } })
  assert.equal(ranked[0].want, true)
})

test('排序稳定：完全同分保持到达顺序', () => {
  const rows = [row('吉他社', '鼓楼'), row('吉他社', '鼓楼 ')]
  rows[1].title = '鼓楼'
  const ranked = rank(rows, { query: '鼓楼' })
  assert.equal(ranked[0], rows[0])
})
