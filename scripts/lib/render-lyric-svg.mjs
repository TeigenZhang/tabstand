import { escapeXml, measureText } from './svg-text.mjs'
import { lookupChordShape } from './chord-shapes.mjs'
import { chordDiagramSvg, diagramSize, requiredFrets } from './render-chord-diagram.mjs'

// ============================================================
// render-lyric-svg.mjs — chord/lyric document → SVG pages.
//
// The sheets this renders are not scans: they are data (a chord, and
// the syllable it changes on). So the one thing this file exists to
// get right is CORRESPONDENCE — a chord must sit over its own
// syllable, on every line, at every scale, or the page is a lie.
//
// The mechanism: a line is a list of segments, each one "a chord plus
// the text under it". Both are drawn at the SAME x, and a segment's
// width is max(its text, its chord) so the next segment can never
// slide under the previous chord. Nothing is measured after the fact,
// so nothing can drift.
//
// Page geometry matches the generated-score renderer (1440×2000), so
// an imported chord sheet sits in the library beside scanned ones and
// the viewer's column layout treats them alike.
// ============================================================

export const PAGE = {
  width: 1440,
  height: 2000,
  margin: 88,
  footerHeight: 60,
  // The first page introduces the song (title, artist, key, capo);
  // later pages only need a thin reminder of which song they are.
  firstHeaderHeight: 176,
  contHeaderHeight: 78,
}

const CONTENT_WIDTH = PAGE.width - PAGE.margin * 2

// Target thickness of the import. Three pages is the point where a
// desktop viewer can still lay the whole song out side by side; past
// that the reader is back to page-turning mid-song.
export const MAX_PAGES = 3

// Tried largest-first: the first scale that fits inside MAX_PAGES
// wins. The floor is a readability decision — below ~0.7 the lyrics
// stop being readable on a stand at arm's length, and a fourth page
// beats a squint.
export const SCALES = [1, 0.94, 0.88, 0.82, 0.76, 0.7]

const BASE = {
  lyric: 40,
  chord: 29,
  section: 32,
  rhythm: 26,
  tab: 21,
  tabLine: 25,
  // Baseline-to-baseline slack between a chord and its lyric.
  chordGap: 6,
  // Horizontal breathing room after a chord symbol, so two chords over
  // adjacent syllables never touch.
  chordPad: 16,
  lineGap: 7,
  blockGap: 12,
  // Landing mark: how far under the lyric baseline it sits, and how
  // wide it is when there is no character to measure (an intro row's
  // chord sits over nothing).
  markDrop: 7,
  markWidth: 26,
}

// A dark-on-light page: read on a stand, and printable.
const COLORS = {
  paper: '#ffffff',
  ink: '#141210',
  muted: '#6b625c',
  faint: '#a89f97',
  rule: '#d9d2cb',
  accent: '#b45309',
  // Section bands and landing marks are furniture: they must be
  // findable at a glance and invisible when you're reading the words.
  band: '#f3efe9',
  mark: '#b9b0a7',
}

const FONT_SANS = "'PingFang SC','Hiragino Sans GB','Heiti SC','Microsoft YaHei',sans-serif"
const FONT_SERIF = "'Songti SC','Noto Serif CJK SC','STSong',Georgia,serif"
const FONT_CHORD = "'Helvetica Neue',Helvetica,Arial,sans-serif"
const FONT_MONO = "'SF Mono',Menlo,'Courier New',monospace"

const round = (value) => Math.round(value * 10) / 10

const metrics = (scale) => ({
  scale,
  lyricSize: BASE.lyric * scale,
  chordSize: BASE.chord * scale,
  sectionSize: BASE.section * scale,
  rhythmSize: BASE.rhythm * scale,
  tabSize: BASE.tab * scale,
  tabLineHeight: BASE.tabLine * scale,
  chordGap: BASE.chordGap * scale,
  chordPad: BASE.chordPad * scale,
  lineGap: BASE.lineGap * scale,
  blockGap: BASE.blockGap * scale,
  markDrop: BASE.markDrop * scale,
  markWidth: BASE.markWidth * scale,
})

// ------------------------------------------------------------
// Line layout
// ------------------------------------------------------------

/**
 * Width one segment occupies.
 *
 * The chord is what makes this interesting: a `Cmaj7` over a
 * one-character syllable is wider than the syllable, and the extra has
 * to come out of the line, not out of the next chord's space.
 */
function segmentWidth(segment, m) {
  const text = measureText(segment.text, m.lyricSize)
  const chord = segment.chord ? measureText(segment.chord, m.chordSize) + m.chordPad : 0
  return Math.max(text, chord)
}

/**
 * Break a chordless run that is wider than the page.
 *
 * Only reachable for prose the transcriber typed into the lyric flow
 * (a note about the intro, say). Splitting a CHORDED segment would
 * separate a chord from its syllable, so those are never split — they
 * are short by construction.
 */
function splitOversized(segment, m, maxWidth) {
  const parts = []
  let text = ''
  for (const character of segment.text) {
    const next = text + character
    if (text && measureText(next, m.lyricSize) > maxWidth) {
      parts.push({ chord: null, text })
      text = character
    } else {
      text = next
    }
  }
  if (text) parts.push({ chord: null, text })
  return parts.length > 0 ? parts : [segment]
}

/**
 * A line's segments → visual rows, each placed and measured.
 *
 * A row that carries no chord at all skips the chord band entirely;
 * over a whole sheet that is the difference between two pages and
 * three, and an empty band above a lyric is nothing but wasted paper.
 */
export function layoutLine(segments, m, maxWidth = CONTENT_WIDTH) {
  const rows = []
  let current = []
  let x = 0

  const flush = () => {
    if (current.length === 0) return
    const hasChord = current.some((placed) => placed.segment.chord)
    // An intro/interlude row is chords over nothing. Reserving the
    // lyric band under it anyway is how a four-chord intro ends up
    // costing as much page as four sung lines.
    const hasLyric = current.some((placed) => placed.segment.text.trim() !== '')
    let height
    if (hasChord && hasLyric) height = m.chordSize + m.lyricSize + m.chordGap + m.lyricSize * 0.35
    else if (hasChord) height = m.chordSize * 1.5
    else height = m.lyricSize * 1.35
    rows.push({ placed: current, hasChord, hasLyric, height })
    current = []
    x = 0
  }

  for (const segment of segments) {
    const pieces =
      !segment.chord && segmentWidth(segment, m) > maxWidth
        ? splitOversized(segment, m, maxWidth)
        : [segment]

    for (const piece of pieces) {
      const width = segmentWidth(piece, m)
      if (current.length > 0 && x + width > maxWidth) flush()
      current.push({ segment: piece, x, width })
      x += width
    }
  }
  flush()
  return rows
}

// ------------------------------------------------------------
// Chord strip
// ------------------------------------------------------------

// Past this a "which chords does this song use" strip stops being a
// summary and becomes a second page of its own.
const MAX_DIAGRAMS = 16

/**
 * The chords this sheet uses, in the order they first appear.
 *
 * First-appearance order, not alphabetical: the strip is read once
 * before playing, and the first chord you meet should be the first one
 * you're shown.
 */
export function chordVocabulary(blocks) {
  const seen = new Set()
  const names = []
  for (const block of blocks ?? []) {
    if (block.type !== 'line') continue
    for (const segment of block.segments) {
      const chord = segment.chord
      if (!chord || seen.has(chord)) continue
      seen.add(chord)
      names.push(chord)
    }
  }
  return names
}

// Own keys only: a chord named like an Object.prototype member must
// not resolve to one.
const sheetShape = (document, name) =>
  document.chordShapes && Object.hasOwn(document.chordShapes, name)
    ? document.chordShapes[name]
    : null

/**
 * The fingering strip, or null when there is nothing worth printing.
 *
 * A shape the sheet itself defines (`document.chordShapes`, the
 * uploader's own fingering for this arrangement) comes first; after
 * that only chords we hold a verified shape for are drawn. An unknown
 * one is left out rather than approximated, because the diagram's
 * whole value is that it can be trusted without checking.
 *
 * Ukulele sheets get no strip at all: the shapes here are guitar
 * shapes, and printing them over a ukulele sheet would be worse than
 * printing nothing.
 */
export function chordStrip(document, m, maxWidth = CONTENT_WIDTH) {
  if (document.instrument && document.instrument !== 'guitar') return null

  const entries = chordVocabulary(document.blocks)
    .map((name) => ({ name, shape: sheetShape(document, name) ?? lookupChordShape(name) }))
    .filter((entry) => entry.shape)
    .slice(0, MAX_DIAGRAMS)
  if (entries.length === 0) return null

  // One depth for the whole strip: deep enough for the highest fret
  // this song reaches, and no deeper. Uniform because a grid that is
  // three rows here and four rows there makes the same visual row mean
  // two different frets on one page.
  const frets = requiredFrets(entries.map((entry) => entry.shape))
  const size = diagramSize(m.scale, 6, frets)
  const perRow = Math.max(1, Math.floor(maxWidth / size.width))
  const rows = []
  for (let i = 0; i < entries.length; i += perRow) rows.push(entries.slice(i, i + perRow))

  return {
    type: 'chords',
    rows,
    cell: size,
    frets,
    height: rows.length * size.height + m.blockGap,
  }
}

// ------------------------------------------------------------
// Block measurement + pagination
// ------------------------------------------------------------

/** Every block, measured and (for lines) pre-broken into rows. */
export function measureBlocks(blocks, m) {
  const measured = []
  for (const block of blocks) {
    if (block.type === 'line') {
      const rows = layoutLine(block.segments, m)
      const height = rows.reduce((sum, row) => sum + row.height, 0) + m.lineGap
      measured.push({ ...block, rows, height })
    } else if (block.type === 'section') {
      // The gap belongs ABOVE the heading: a section label reads as
      // the start of what follows it, not as a caption on what ended.
      measured.push({ ...block, height: m.sectionSize * 1.45 + m.blockGap * 1.5 })
    } else if (block.type === 'rhythm') {
      measured.push({ ...block, height: m.rhythmSize * 1.6 + m.blockGap })
    } else if (block.type === 'chords') {
      measured.push(block) // already measured when it was built
    } else if (block.type === 'tab') {
      measured.push({
        ...block,
        height: block.lines.length * m.tabLineHeight + m.blockGap * 1.5,
      })
    } else {
      measured.push({ ...block, height: m.lyricSize * 0.5 })
    }
  }
  return measured
}

const bodyHeight = (pageIndex) =>
  PAGE.height -
  PAGE.margin -
  (pageIndex === 0 ? PAGE.firstHeaderHeight : PAGE.contHeaderHeight) -
  PAGE.footerHeight -
  PAGE.margin

const bodyTop = (pageIndex) =>
  PAGE.margin + (pageIndex === 0 ? PAGE.firstHeaderHeight : PAGE.contHeaderHeight)

/**
 * Greedy fill, with the two rules that keep a page readable:
 *   a section heading never ends a page alone — it moves down with
 *   the block it introduces;
 *   a blank never opens a page — it was spacing on the page before.
 */
export function paginate(measured, m) {
  const pages = []
  let current = []
  let used = 0

  const flush = () => {
    if (current.length > 0) pages.push({ index: pages.length, blocks: current })
    current = []
    used = 0
  }

  for (let i = 0; i < measured.length; i += 1) {
    const block = measured[i]
    if (block.type === 'blank' && current.length === 0) continue

    const needed =
      block.type === 'section' ? block.height + (measured[i + 1]?.height ?? 0) : block.height

    if (current.length > 0 && used + needed > bodyHeight(pages.length)) flush()
    current.push(block)
    used += block.height
  }
  flush()

  return pages.length > 0 ? pages : [{ index: 0, blocks: [] }]
}

// How far the layout may shrink purely to save a page. Two steps is
// about 12% — enough to pull a stray couple of lines back onto the
// previous page, not enough to shrink a comfortable two-page sheet
// into one cramped one. (Minimising pages without this bound really
// did squeeze 20 lines onto a single 70%-size page.)
export const SHRINK_LOOKAHEAD = 2

function layoutAt(document, scale) {
  const m = metrics(scale)
  const strip = chordStrip(document, m)
  const blocks = strip ? [strip, ...(document.blocks ?? [])] : document.blocks ?? []
  return { pages: paginate(measureBlocks(blocks, m), m), metrics: m }
}

/**
 * The largest type that fits the budget — then a small shrink if that
 * buys back a page.
 *
 * "Biggest type that fits in three pages" alone was wrong in a way
 * only the rendered page showed: a sheet came out three pages with the
 * third one 6% full — a whole page turn, mid-song, to read two lines.
 * Six percent smaller type puts those lines on page two and the turn
 * disappears. So after finding the largest workable scale, the next
 * couple of steps down are tried, and a smaller one is taken ONLY if
 * it removes a page.
 *
 * `maxPages` bounds the first search: for a sheet that cannot fit
 * however far it shrinks, a fourth page is a better answer than
 * unreadable type.
 *
 * Returns the chosen scale alongside the pages: the renderer needs the
 * same metrics the pagination was computed with, and re-deriving them
 * is exactly how the two get out of step.
 */
export function layoutLyricSheet(
  document,
  { maxPages = MAX_PAGES, scales = SCALES, lookahead = SHRINK_LOOKAHEAD } = {}
) {
  const layouts = scales.map((scale) => layoutAt(document, scale))
  let best = layouts.findIndex((layout) => layout.pages.length <= maxPages)
  // Nothing fits even at the floor — the smallest is the best on offer.
  if (best < 0) best = layouts.length - 1

  const limit = Math.min(best + lookahead, layouts.length - 1)
  for (let i = best + 1; i <= limit; i += 1) {
    if (layouts[i].pages.length < layouts[best].pages.length) best = i
  }
  return layouts[best]
}

// ------------------------------------------------------------
// Rendering
// ------------------------------------------------------------

const text = (content, { x, y, font, size, fill, weight, anchor, preserve }) =>
  `<text x="${round(x)}" y="${round(y)}" font-family="${font}" font-size="${round(size)}"` +
  (weight ? ` font-weight="${weight}"` : '') +
  (anchor ? ` text-anchor="${anchor}"` : '') +
  (preserve ? ' xml:space="preserve"' : '') +
  ` fill="${fill}">${escapeXml(content)}</text>`

// "#C" is how the site sometimes stores it; nobody writes a key that way.
const normalizeKey = (key) => String(key ?? '').replace(/^([#b])([A-G])/, '$2$1')

/** The facts worth printing under the title — and only the known ones. */
export function headerFacts(document) {
  const facts = []
  const original = normalizeKey(document.originalKey)
  const played = normalizeKey(document.playedKey)
  if (original) facts.push(`原调 ${original}`)
  if (played && played !== original) facts.push(`选调 ${played}`)
  if (document.capo) facts.push(`变调夹 ${document.capo} 品`)
  if (document.bpm) facts.push(`♩ = ${Math.round(document.bpm)}`)
  if (document.timeSignature) facts.push(document.timeSignature)
  return facts
}

function headerSvg(document, pageIndex) {
  const parts = []
  const title = document.title || '未命名'

  if (pageIndex === 0) {
    const titleSize = measureText(title, 60) > CONTENT_WIDTH * 0.62 ? 44 : 60
    parts.push(
      text(title, {
        x: PAGE.margin,
        y: PAGE.margin + 54,
        font: FONT_SERIF,
        size: titleSize,
        fill: COLORS.ink,
        weight: 700,
      })
    )
    if (document.artist) {
      parts.push(
        text(document.artist, {
          x: PAGE.margin,
          y: PAGE.margin + 104,
          font: FONT_SANS,
          size: 29,
          fill: COLORS.muted,
        })
      )
    }
    const facts = headerFacts(document)
    if (facts.length > 0) {
      parts.push(
        text(facts.join('　'), {
          x: PAGE.width - PAGE.margin,
          y: PAGE.margin + 50,
          font: FONT_SANS,
          size: 26,
          fill: COLORS.muted,
          anchor: 'end',
        })
      )
    }
    const credit = [document.sourceLabel, document.author && `编配 ${document.author}`]
      .filter(Boolean)
      .join(' · ')
    if (credit) {
      parts.push(
        text(credit, {
          x: PAGE.width - PAGE.margin,
          y: PAGE.margin + 100,
          font: FONT_SANS,
          size: 23,
          fill: COLORS.faint,
          anchor: 'end',
        })
      )
    }
  } else {
    parts.push(
      text(title, {
        x: PAGE.margin,
        y: PAGE.margin + 34,
        font: FONT_SERIF,
        size: 32,
        fill: COLORS.muted,
        weight: 700,
      })
    )
    const facts = headerFacts(document)
    if (facts.length > 0) {
      parts.push(
        text(facts.join('　'), {
          x: PAGE.width - PAGE.margin,
          y: PAGE.margin + 32,
          font: FONT_SANS,
          size: 23,
          fill: COLORS.faint,
          anchor: 'end',
        })
      )
    }
  }

  const ruleY = bodyTop(pageIndex) - 26
  parts.push(
    `<line x1="${PAGE.margin}" y1="${round(ruleY)}" x2="${PAGE.width - PAGE.margin}" y2="${round(ruleY)}" stroke="${COLORS.rule}" stroke-width="2"/>`
  )
  return parts.join('\n')
}

/**
 * The mark under the syllable a chord lands on.
 *
 * A chord name is often wider than the character it belongs to
 * (`Cmaj7` over one 字), and then the name's own left edge stops being
 * a reliable pointer — the eye has to guess. The mark is the answer:
 * it sits under exactly the character the chord changes on, so the
 * correspondence is stated twice, once above and once below.
 *
 * A chord over nothing (an intro row) gets a fixed-width dash instead,
 * which is also what makes those rows read as beats rather than as a
 * list of names.
 */
function landingMark(segment, x, baseline, m) {
  const first = Array.from(segment.text)[0]
  const width = first && first.trim() ? measureText(first, m.lyricSize) : m.markWidth
  const y = baseline + m.markDrop
  return (
    `<line x1="${round(x)}" y1="${round(y)}" x2="${round(x + width)}" y2="${round(y)}" ` +
    `stroke="${COLORS.mark}" stroke-width="${round(Math.max(1.5, m.scale * 2))}"/>`
  )
}

function lineSvg(block, m, top) {
  const parts = []
  let y = top
  for (const row of block.rows) {
    const lyricBaseline = row.hasChord
      ? y + m.chordSize + m.chordGap + m.lyricSize
      : y + m.lyricSize
    // A chord-only row reserves no lyric band, so its marks hang off
    // the chord itself — measured from the lyric baseline they would
    // land inside the NEXT row and read as that row's marks.
    const markBaseline = row.hasLyric ? lyricBaseline : y + m.chordSize + m.chordGap
    for (const placed of row.placed) {
      const x = PAGE.margin + placed.x
      if (placed.segment.chord) {
        parts.push(
          text(placed.segment.chord, {
            x,
            y: y + m.chordSize,
            font: FONT_CHORD,
            size: m.chordSize,
            fill: COLORS.accent,
            weight: 600,
          })
        )
        parts.push(landingMark(placed.segment, x, markBaseline, m))
      }
      if (placed.segment.text) {
        parts.push(
          text(placed.segment.text, {
            x,
            y: lyricBaseline,
            font: FONT_SANS,
            size: m.lyricSize,
            fill: COLORS.ink,
            preserve: true,
          })
        )
      }
    }
    y += row.height
  }
  return parts.join('\n')
}

function blockSvg(block, m, top) {
  switch (block.type) {
    case 'section': {
      // A band, not just coloured text: mid-song you are looking for
      // "where does the 副歌 start" with one eye while both hands are
      // busy, and a filled strip is findable at a glance in a way a
      // line of text never is.
      const bandTop = top + m.blockGap * 0.6
      const bandHeight = m.sectionSize * 1.55
      return [
        `<rect x="${PAGE.margin}" y="${round(bandTop)}" width="${CONTENT_WIDTH}" ` +
          `height="${round(bandHeight)}" rx="${round(m.sectionSize * 0.22)}" fill="${COLORS.band}"/>`,
        text(block.label, {
          x: PAGE.margin + m.sectionSize * 0.45,
          y: round(bandTop + bandHeight * 0.5 + m.sectionSize * 0.36),
          font: FONT_SANS,
          size: m.sectionSize,
          fill: COLORS.accent,
          weight: 700,
        }),
      ].join('\n')
    }
    case 'line':
      return lineSvg(block, m, top)
    case 'chords':
      return block.rows
        .flatMap((row, rowIndex) =>
          row.map((entry, index) =>
            chordDiagramSvg(entry.name, entry.shape, {
              x: PAGE.margin + index * block.cell.width,
              y: top + rowIndex * block.cell.height,
              scale: m.scale,
              frets: block.frets,
            })
          )
        )
        .join('\n')
    case 'rhythm':
      return text(block.labelled ? block.pattern : `节奏型  ${block.pattern}`, {
        x: PAGE.margin,
        y: top + m.rhythmSize,
        font: FONT_MONO,
        size: m.rhythmSize,
        fill: COLORS.muted,
        preserve: true,
      })
    case 'tab':
      return block.lines
        .map((line, index) =>
          text(line, {
            x: PAGE.margin,
            y: top + m.tabSize + index * m.tabLineHeight,
            font: FONT_MONO,
            size: m.tabSize,
            fill: COLORS.ink,
            preserve: true,
          })
        )
        .join('\n')
    default:
      return ''
  }
}

/** One page of SVG. */
export function renderPageSvg(page, document, m, { totalPages = 1 } = {}) {
  const parts = [
    `<rect width="${PAGE.width}" height="${PAGE.height}" fill="${COLORS.paper}"/>`,
    headerSvg(document, page.index),
  ]

  let y = bodyTop(page.index)
  for (const block of page.blocks) {
    const svg = blockSvg(block, m, y)
    if (svg) parts.push(svg)
    y += block.height
  }

  const footerY = PAGE.height - PAGE.margin
  if (document.sourceUrl) {
    parts.push(
      text(document.sourceUrl.replace(/^https?:\/\//, ''), {
        x: PAGE.margin,
        y: footerY,
        font: FONT_SANS,
        size: 20,
        fill: COLORS.faint,
      })
    )
  }
  parts.push(
    text(`${page.index + 1} / ${totalPages}`, {
      x: PAGE.width / 2,
      y: footerY,
      font: FONT_SANS,
      size: 23,
      fill: COLORS.muted,
      anchor: 'middle',
    })
  )

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE.width}" height="${PAGE.height}" viewBox="0 0 ${PAGE.width} ${PAGE.height}">`,
    ...parts,
    '</svg>',
  ].join('\n')
}

/** Every page of a chord/lyric document, as SVG strings. */
export function renderLyricSheetSvgs(document, options = {}) {
  const { pages, metrics: m } = layoutLyricSheet(document, options)
  return pages.map((page) => renderPageSvg(page, document, m, { totalPages: pages.length }))
}
