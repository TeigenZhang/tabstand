import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_PAGES,
  PAGE,
  SCALES,
  SHRINK_LOOKAHEAD,
  chordStrip,
  chordVocabulary,
  layoutLine,
  layoutLyricSheet,
  measureBlocks,
  paginate,
  renderLyricSheetSvgs,
  renderPageSvg,
} from './render-lyric-svg.mjs'
import { measureText } from './svg-text.mjs'

// ============================================================
// render-lyric-svg.test.mjs — node --test
//
// The viewer only ever sees a PNG, so nothing downstream can tell that
// a chord slid one syllable to the left or that a line ran off the
// right edge. These tests are that check: they assert on the placement
// arithmetic directly, before it becomes pixels.
// ============================================================

const CONTENT_WIDTH = PAGE.width - PAGE.margin * 2

const metricsOf = (document) => layoutLyricSheet(document).metrics

const lyricLine = (count, chord = 'C') => ({
  type: 'line',
  segments: Array.from({ length: count }, () => ({ chord, text: '一二三四' })),
})

const document = (blocks, overrides = {}) => ({
  title: '测试曲',
  artist: '某人',
  originalKey: 'C#',
  playedKey: 'C',
  capo: 2,
  bpm: 120,
  timeSignature: '4/4',
  sourceLabel: '有谱么',
  sourceUrl: 'https://yopu.co/view/TEST1234',
  blocks,
  ...overrides,
})

test('a chord and its lyric are placed at the same x', () => {
  const m = metricsOf(document([lyricLine(3)]))
  const [row] = layoutLine(
    [
      { chord: null, text: '好累' },
      { chord: 'C', text: '可思绪' },
      { chord: 'G', text: '还在' },
    ],
    m
  )
  const xs = row.placed.map((placed) => placed.x)
  assert.deepEqual(
    xs,
    [0, measureText('好累', m.lyricSize), measureText('好累可思绪', m.lyricSize)]
  )
})

test('a chord wider than its syllable pushes the next one instead of overlapping', () => {
  const m = metricsOf(document([lyricLine(3)]))
  const [row] = layoutLine(
    [
      { chord: 'Cmaj7', text: '我' },
      { chord: 'G', text: '你' },
    ],
    m
  )
  const [first, second] = row.placed
  const chordEnd = first.x + measureText('Cmaj7', m.chordSize)
  assert.ok(second.x > chordEnd, `${second.x} must clear ${chordEnd}`)
})

test('a line wider than the page wraps, and no row overflows', () => {
  const m = metricsOf(document([lyricLine(3)]))
  const rows = layoutLine(
    Array.from({ length: 24 }, () => ({ chord: 'Am', text: '一二三四' })),
    m
  )
  assert.ok(rows.length > 1)
  for (const row of rows) {
    const last = row.placed[row.placed.length - 1]
    assert.ok(last.x + last.width <= CONTENT_WIDTH + 0.01)
  }
})

test('a chordless run longer than the page is broken rather than clipped', () => {
  const m = metricsOf(document([lyricLine(3)]))
  const rows = layoutLine([{ chord: null, text: '词'.repeat(80) }], m)
  assert.ok(rows.length > 1)
  for (const row of rows) {
    const last = row.placed[row.placed.length - 1]
    assert.ok(last.x + last.width <= CONTENT_WIDTH + 0.01)
  }
})

test('an intro row of bare chords does not reserve the lyric band', () => {
  const m = metricsOf(document([lyricLine(3)]))
  const [chordsOnly] = layoutLine([{ chord: 'F', text: ' ' }, { chord: 'G', text: ' ' }], m)
  const [sung] = layoutLine([{ chord: 'F', text: '我' }], m)
  assert.equal(chordsOnly.hasLyric, false)
  assert.ok(chordsOnly.height < sung.height * 0.75)
})

test('a section heading is never left alone at the foot of a page', () => {
  const blocks = [
    ...Array.from({ length: 30 }, () => lyricLine(2)),
    { type: 'section', label: '副歌' },
    lyricLine(2),
  ]
  const m = metricsOf(document(blocks))
  const pages = paginate(measureBlocks(blocks, m), m)
  for (const page of pages) {
    const last = page.blocks[page.blocks.length - 1]
    assert.notEqual(last.type, 'section')
  }
})

test('a blank never opens a page', () => {
  const blocks = [
    ...Array.from({ length: 40 }, () => lyricLine(2)),
    { type: 'blank' },
    lyricLine(2),
  ]
  const m = metricsOf(document(blocks))
  const pages = paginate(measureBlocks(blocks, m), m)
  assert.ok(pages.length > 1)
  for (const page of pages) assert.notEqual(page.blocks[0].type, 'blank')
})

test('no page ever runs past the bottom margin', () => {
  const blocks = Array.from({ length: 60 }, (_, i) =>
    i % 8 === 0 ? { type: 'section', label: '主歌' } : lyricLine(2)
  )
  const { pages, metrics } = layoutLyricSheet(document(blocks))
  for (const page of pages) {
    const used = page.blocks.reduce((sum, block) => sum + block.height, 0)
    const available =
      PAGE.height -
      PAGE.margin * 2 -
      (page.index === 0 ? PAGE.firstHeaderHeight : PAGE.contHeaderHeight) -
      PAGE.footerHeight
    assert.ok(used <= available + metrics.lyricSize, `page ${page.index}: ${used} > ${available}`)
  }
})

test('a long song is scaled down to stay inside the page budget', () => {
  const short = layoutLyricSheet(document(Array.from({ length: 20 }, () => lyricLine(2))))
  const long = layoutLyricSheet(document(Array.from({ length: 64 }, () => lyricLine(2))))
  assert.equal(short.metrics.scale, 1)
  assert.ok(long.metrics.scale < 1)
  assert.ok(long.pages.length <= MAX_PAGES)
})

test('an unbounded song stops shrinking rather than becoming unreadable', () => {
  const huge = layoutLyricSheet(document(Array.from({ length: 400 }, () => lyricLine(2))))
  assert.ok(huge.pages.length > MAX_PAGES)
  assert.ok(huge.metrics.scale >= 0.7)
})

test('the header prints only the facts the sheet actually carries', () => {
  const [svg] = renderLyricSheetSvgs(
    document([lyricLine(1)], { bpm: null, timeSignature: '', capo: 0, playedKey: '' })
  )
  assert.ok(svg.includes('原调 C#'))
  assert.ok(!svg.includes('变调夹'))
  assert.ok(!svg.includes('♩'))
  assert.ok(!svg.includes('选调'))
})

test('"#C" is printed the way a player writes it', () => {
  const [svg] = renderLyricSheetSvgs(document([lyricLine(1)], { originalKey: '#C' }))
  assert.ok(svg.includes('原调 C#'))
})

test('every page is a self-contained SVG carrying its own page number', () => {
  const svgs = renderLyricSheetSvgs(document(Array.from({ length: 40 }, () => lyricLine(2))))
  assert.ok(svgs.length >= 2)
  svgs.forEach((svg, index) => {
    assert.ok(svg.startsWith('<svg xmlns='))
    assert.ok(svg.trimEnd().endsWith('</svg>'))
    assert.ok(svg.includes(`${index + 1} / ${svgs.length}`))
  })
  // Only the first page spends the full header on title + artist.
  assert.ok(svgs[0].includes('某人'))
  assert.ok(!svgs[1].includes('某人'))
})

test('lyric text is escaped, not injected, into the SVG', () => {
  const svg = renderPageSvg(
    {
      index: 0,
      blocks: measureBlocks(
        [{ type: 'line', segments: [{ chord: 'C', text: '<&>"' }] }],
        metricsOf(document([lyricLine(1)]))
      ),
    },
    document([lyricLine(1)]),
    metricsOf(document([lyricLine(1)])),
    { totalPages: 1 }
  )
  assert.ok(svg.includes('&lt;&amp;&gt;&quot;'))
  assert.ok(!svg.includes('<&>'))
})

test('lyric spacing survives the trip through SVG', () => {
  const svg = renderPageSvg(
    {
      index: 0,
      blocks: measureBlocks(
        [{ type: 'line', segments: [{ chord: null, text: '好累 可思绪' }] }],
        metricsOf(document([lyricLine(1)]))
      ),
    },
    document([lyricLine(1)]),
    metricsOf(document([lyricLine(1)])),
    { totalPages: 1 }
  )
  // Without xml:space the renderer would collapse the gaps a
  // transcriber typed between phrases.
  assert.ok(/xml:space="preserve"[^>]*>好累 可思绪</.test(svg))
})

// ------------------------------------------------------------
// 落点标记与段落色块
// ------------------------------------------------------------

const MARK = '#b9b0a7'

/** The landing marks in a rendered page, in document order. */
const marksOf = (svg) =>
  Array.from(
    svg.matchAll(
      new RegExp(`<line x1="([\\d.]+)" y1="([\\d.]+)" x2="([\\d.]+)" y2="[\\d.]+" stroke="${MARK}"`, 'g')
    ),
    (m) => ({ x: Number(m[1]), y: Number(m[2]), width: Number(m[3]) - Number(m[1]) })
  )

const pageOf = (blocks) => {
  const doc = document(blocks)
  const m = metricsOf(doc)
  const measured = measureBlocks(blocks, m)
  return { svg: renderPageSvg({ index: 0, blocks: measured }, doc, m, { totalPages: 1 }), m, measured }
}

test('每个和弦在它落的那个字底下留一道标记', () => {
  const { svg, m } = pageOf([
    {
      type: 'line',
      segments: [
        { chord: null, text: '好累 ' },
        { chord: 'Cmaj7', text: '可思绪' },
      ],
    },
  ])
  const marks = marksOf(svg)
  assert.equal(marks.length, 1, '只有带和弦的段落有标记')
  // 落在「可」上：位置与该段起点一致，宽度就是那一个字
  // 坐标写进 SVG 时保留一位小数，所以比较留余量
  assert.ok(Math.abs(marks[0].x - (PAGE.margin + measureText('好累 ', m.lyricSize))) < 0.1)
  assert.ok(Math.abs(marks[0].width - measureText('可', m.lyricSize)) < 0.5)
})

test('和弦名比字宽时，标记仍然只标那个字——这正是它存在的理由', () => {
  const { svg, m } = pageOf([
    { type: 'line', segments: [{ chord: 'Cmaj7', text: '可' }] },
  ])
  const [mark] = marksOf(svg)
  assert.ok(measureText('Cmaj7', m.chordSize) > measureText('可', m.lyricSize))
  assert.ok(Math.abs(mark.width - measureText('可', m.lyricSize)) < 0.5)
})

test('前奏那种和弦下面没有字，标记退化成固定宽度的拍子横线', () => {
  const { svg, m } = pageOf([
    {
      type: 'line',
      segments: [
        { chord: 'F', text: ' ' },
        { chord: 'G7', text: ' ' },
      ],
    },
  ])
  const marks = marksOf(svg)
  assert.equal(marks.length, 2)
  for (const mark of marks) assert.ok(Math.abs(mark.width - m.markWidth) < 0.5)
})

test('纯和弦行的标记不能掉进下一行——那样它会被读成下一行的标记', () => {
  const blocks = [
    { type: 'line', segments: [{ chord: 'F', text: ' ' }] },
    { type: 'line', segments: [{ chord: 'C', text: '可' }] },
  ]
  const { svg, measured } = pageOf(blocks)
  const [introMark] = marksOf(svg)
  const introBottom = measured[0].height
  assert.ok(
    introMark.y < PAGE.firstHeaderHeight + PAGE.margin + introBottom,
    `标记 y=${introMark.y} 应留在自己那一行内`
  )
})

test('段落名带一条底色，扫一眼就能找到副歌在哪', () => {
  const { svg } = pageOf([{ type: 'section', label: '副歌' }])
  assert.ok(svg.includes('fill="#f3efe9"'), '应有底色块')
  assert.ok(svg.includes('>副歌<'))
  // 色块横贯正文宽度，标题压在它上面
  assert.ok(new RegExp(`<rect x="${PAGE.margin}" y="[\\d.]+" width="${CONTENT_WIDTH}"`).test(svg))
})

// ------------------------------------------------------------
// 指法图
// ------------------------------------------------------------

test('和弦按首次出现的顺序进指法图，重复的只画一次', () => {
  const blocks = [
    { type: 'line', segments: [{ chord: 'Am', text: '一' }, { chord: 'F', text: '二' }] },
    { type: 'line', segments: [{ chord: 'Am', text: '三' }, { chord: 'G', text: '四' }] },
  ]
  assert.deepEqual(chordVocabulary(blocks), ['Am', 'F', 'G'])
})

test('查不到指法的和弦不画——宁可缺一个，也不能画错一个', () => {
  const m = metricsOf(document([lyricLine(1)]))
  const strip = chordStrip(
    document([
      {
        type: 'line',
        segments: [
          { chord: 'Am', text: '一' },
          { chord: 'Cmaj9#11', text: '二' },
          { chord: 'G', text: '三' },
        ],
      },
    ]),
    m
  )
  assert.deepEqual(
    strip.rows.flat().map((entry) => entry.name),
    ['Am', 'G']
  )
})

test('尤克里里谱不套吉他指法——那是另一件乐器', () => {
  const blocks = [{ type: 'line', segments: [{ chord: 'Am', text: '一' }] }]
  const m = metricsOf(document(blocks))
  assert.ok(chordStrip(document(blocks, { instrument: 'guitar' }), m))
  assert.equal(chordStrip(document(blocks, { instrument: 'ukulele' }), m), null)
})

test('一个和弦都认不出来时，不画一条空带子', () => {
  const blocks = [{ type: 'line', segments: [{ chord: 'Cmaj9#11', text: '一' }] }]
  assert.equal(chordStrip(document(blocks), metricsOf(document(blocks))), null)
})

test('指法图排在第一页最前面，且不会横着出界', () => {
  const blocks = [
    { type: 'line', segments: [{ chord: 'Am', text: '一' }, { chord: 'F', text: '二' }] },
    ...Array.from({ length: 12 }, () => lyricLine(2)),
  ]
  const { pages, metrics } = layoutLyricSheet(document(blocks))
  const [first] = pages[0].blocks
  assert.equal(first.type, 'chords')
  const perRow = first.rows[0].length
  assert.ok(perRow * first.cell.width <= CONTENT_WIDTH + 0.01)
  assert.ok(first.height > 0)
  // 图也跟着整页一起缩放
  assert.ok(first.cell.width > 0 && metrics.scale > 0)
})

test('只为省一页而缩，且缩幅有限——不会把两页舒服的谱压成一页挤的', () => {
  for (const lines of [8, 20, 32, 44, 56, 68]) {
    const doc = document(Array.from({ length: lines }, () => lyricLine(2)))
    const pagesAt = (scale) => layoutLyricSheet(doc, { scales: [scale] }).pages.length
    const chosen = layoutLyricSheet(doc)
    const chosenIndex = SCALES.indexOf(chosen.metrics.scale)

    let baseline = SCALES.findIndex((scale) => pagesAt(scale) <= MAX_PAGES)
    if (baseline < 0) baseline = SCALES.length - 1

    assert.ok(chosenIndex >= baseline, `${lines} 行：不该比预算内的最大字号还大`)
    assert.ok(
      chosenIndex <= baseline + SHRINK_LOOKAHEAD,
      `${lines} 行：缩过头了（${SCALES[baseline]} → ${chosen.metrics.scale}）`
    )
    // 每一步缩小都必须真的省下了一页
    for (let i = baseline; i < chosenIndex; i += 1) {
      assert.ok(
        pagesAt(SCALES[i]) > chosen.pages.length,
        `${lines} 行：字号 ${SCALES[i]} 页数并不更多，不该缩到 ${chosen.metrics.scale}`
      )
    }
    // 视野内也没有更省页的排法
    for (let i = baseline; i <= Math.min(baseline + SHRINK_LOOKAHEAD, SCALES.length - 1); i += 1) {
      assert.ok(pagesAt(SCALES[i]) >= chosen.pages.length, `${lines} 行：还有更省页的排法`)
    }
  }
})

test('整排指法图共用一个深度，且深度由这首歌决定', () => {
  const openOnly = [
    { type: 'line', segments: [{ chord: 'Am', text: '一' }, { chord: 'F', text: '二' }] },
  ]
  const withBm = [
    { type: 'line', segments: [{ chord: 'Am', text: '一' }, { chord: 'Bm', text: '二' }] },
  ]
  assert.equal(chordStrip(document(openOnly), metricsOf(document(openOnly))).frets, 3)
  assert.equal(chordStrip(document(withBm), metricsOf(document(withBm))).frets, 4)

  // 深一行，整排就高一截——所有图一起变，不会一个三行一个四行
  const shallow = chordStrip(document(openOnly), metricsOf(document(openOnly)))
  const deep = chordStrip(document(withBm), metricsOf(document(withBm)))
  assert.ok(deep.cell.height > shallow.cell.height)
})

test('谱面自带的指法优先，内置表里没有的和弦也能画出来', () => {
  const blocks = [
    {
      type: 'line',
      segments: [
        { chord: 'C', text: '一' },
        { chord: 'AM7', text: '二' },
        { chord: 'constructor', text: '三' },
      ],
    },
  ]
  const am7 = { frets: [0, 0, 2, 0, 1, 0], fingers: [0, 0, 2, 0, 1, 0] }
  const doc = document(blocks, { chordShapes: { AM7: am7 } })
  const strip = chordStrip(doc, metricsOf(doc))
  const entries = strip.rows.flat()
  assert.deepEqual(entries.map((entry) => entry.name), ['C', 'AM7'])
  assert.equal(entries[1].shape, am7)
})
