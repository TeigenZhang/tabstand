import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NOISE,
  extractImageCandidates,
  extractContentRegion,
  sheetCandidates,
} from './grab-core.mjs'

const PAGE_URL = 'http://www.echangwang.com/pic/03/1234.html'

// 《示例歌》真实页面的图片段（易唱网，2026-08 实测）。
// 四张谱页 + 一张歌手小图 + 一张相关推荐缩略图。
const ECHANGWANG_HTML = `
<img alt="某歌手吉他谱" border="0" height="60" src="/singer/t/mingemingqu.gif" width="60" />
<img alt="示例歌吉他谱C调" src="http://www.echangwang.com/up/imgs/1803/1-1P000000A7.png" />
<img alt="某歌手 示例歌吉他谱" src="http://www.echangwang.com/up/imgs/1803/1-1P000000A7-50.png" />
<img alt="示例歌吉他谱 某歌手吉他谱" src="http://www.echangwang.com/up/imgs/1803/1-1P000000A7-51.png" />
<img alt="示例歌吉他谱六线谱" src="http://www.echangwang.com/up/imgs/1803/1-1P000000A8.png" />
<img src="http://www.echangwang.com/up/imgs/1709/5-1F9120Q0491U.jpg" alt="理想三旬吉他谱 某歌手 吉他教学视频 G调弹唱谱"/>
`

const pipeline = (html, url = PAGE_URL) =>
  extractImageCandidates(html, url)
    .filter((c) => !NOISE.test(c.url))
    .map((c) => c.url)

// 这条就是那个 bug 的墓碑：曾经有一条规则认为「X.png 在场时 X-50.png
// 是缩放副本」，于是这首歌四页只进库两页。实测四张全是 1180×1810、
// 内容各不相同的真页面 —— 后缀在易唱网是页码，不是尺寸。
test('易唱网 -50/-51 是真页面，四页一张都不能少', () => {
  const urls = pipeline(ECHANGWANG_HTML)
  for (const name of ['1-1P000000A7', '1-1P000000A7-50', '1-1P000000A7-51', '1-1P000000A8']) {
    assert.ok(
      urls.some((u) => u.endsWith(`/${name}.png`)),
      `${name} 应当保留`
    )
  }
})

test('歌手小图被 NOISE 拦掉（singer 路径）', () => {
  const urls = pipeline(ECHANGWANG_HTML)
  assert.ok(!urls.some((u) => u.includes('/singer/')))
})

test('相对路径按页面地址补全', () => {
  const urls = extractImageCandidates('<img src="/up/imgs/x.png">', PAGE_URL).map((c) => c.url)
  assert.deepEqual(urls, ['http://www.echangwang.com/up/imgs/x.png'])
})

test('同一张图出现两次只算一个候选', () => {
  const html = '<img src="/a.png"><img src="/a.png"><img src="/b.png">'
  assert.equal(extractImageCandidates(html, PAGE_URL).length, 2)
})

// 懒加载站点把真地址放在 data-src / data-original，src 是占位图
test('懒加载属性优先于 src', () => {
  const html = '<img src="/lazy.png" data-original="/real.png">'
  assert.ok(extractImageCandidates(html, PAGE_URL)[0].url.endsWith('/real.png'))
})

test('data: 内联图与不可解析地址被跳过', () => {
  const html = '<img src="data:image/png;base64,AAAA"><img src="http://[bad"><img src="/ok.png">'
  const urls = extractImageCandidates(html, PAGE_URL).map((c) => c.url)
  assert.deepEqual(urls, ['http://www.echangwang.com/ok.png'])
})

// alt 与 title 一起进 alt 字段，语义命中那一步两边都能匹配
test('alt 与 title 合并进候选的 alt', () => {
  const html = '<img src="/a.png" alt="示例歌" title="吉他谱">'
  const [c] = extractImageCandidates(html, PAGE_URL)
  assert.ok(c.alt.includes('示例歌') && c.alt.includes('吉他谱'))
})

// ------------------------------------------------------------
// 正文区定位（绵羊乐谱那个反向 alt 的坑）
// ------------------------------------------------------------

const SMY_URL = 'http://www.shaomingyang.com/btb/10086.html'

// 《某首歌》真实页面的骨架（绵羊乐谱，2026-08 实测）。谱页在 <article
// class="article-content"> 里、**没有 alt**；带 "吉他谱" alt 的全是
// 侧栏别的歌的列表缩略图 —— 和大多数站正好相反。
const SHAOMINGYANG_HTML = `
<article class="article-content wenzhang">
  <div class="ads"><img src="/images/ad06.gif" title="我学吉他你写词"></div>
  <section><img src="/uploads/allimg/200928/00552IP6-0.jpg" /></section>
  <p>
    <img src="http://www.shaomingyang.com/uploads/allimg/250227/12361B2S-0.jpg" />
    <img src="http://www.shaomingyang.com/uploads/allimg/250227/12361AH8-1.jpg" />
    <img src="http://www.shaomingyang.com/uploads/allimg/250227/1236161558-2.jpg" />
  </p>
</article>
<div class="widget widget_ui_posts">
  <img class="thumb lazy-r" alt="《呓语》吉他谱_G调弹唱六线谱" src="http://www.shaomingyang.com/uploads/allimg/240619/1-240619105G6205-lp.jpg">
  <img class="thumb lazy-r" alt="《邻居的歌》吉他谱_某乐队_弹唱六线谱" src="http://www.shaomingyang.com/uploads/allimg/221120/1-221120092KLA.jpeg">
</div>
`

// 这条是第二块墓碑：alt 语义命中曾经在整页上选谱，于是《某首歌》三页一张
// 没进库，进来的两张是《我记得》和《若把你》—— 别人的歌。
test('绵羊乐谱：正文区里只剩本歌的三页谱', () => {
  const { scoped } = sheetCandidates(SHAOMINGYANG_HTML, SMY_URL)
  const sheets = scoped.filter((c) => c.url.includes('/250227/'))
  assert.equal(sheets.length, 3)
  assert.ok(!scoped.some((c) => c.url.includes('-lp.jpg') || c.url.includes('221120092KLA')))
})

test('绵羊乐谱：带「吉他谱」alt 的相关推荐缩略图进不了正文区', () => {
  const { scoped, page } = sheetCandidates(SHAOMINGYANG_HTML, SMY_URL)
  const altHit = (list) => list.filter((c) => c.alt.includes('吉他谱')).length
  assert.equal(altHit(scoped), 0) // 正文区没有一张带 alt 的
  assert.ok(altHit(page) > 0) // 整页上它们仍在 —— 所以整页不能当第一手
})

test('正文区里嵌套的 div 不会提前收边', () => {
  const html = '<div class="entry-content"><div class="x"><img src="/a.png"></div><img src="/b.png"></div><img src="/out.png">'
  const region = extractContentRegion(html)
  assert.ok(region.includes('/a.png') && region.includes('/b.png'))
  assert.ok(!region.includes('/out.png'))
})

// 易唱网是老式 table 布局，没有任何正文容器 —— 定位不到就退回整页，
// 行为和改造前一模一样。
test('认不出正文容器时退回整页', () => {
  assert.equal(extractContentRegion(ECHANGWANG_HTML), null)
  const { scoped, page } = sheetCandidates(ECHANGWANG_HTML, PAGE_URL)
  assert.equal(scoped.length, 0)
  assert.equal(page.length, 5) // 四页谱 + 一张相关推荐（歌手小图被 NOISE 拦掉）
})
