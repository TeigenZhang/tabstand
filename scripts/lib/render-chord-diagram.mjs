import { escapeXml } from './svg-text.mjs'
import { diagramWindow } from './chord-shapes.mjs'

// ============================================================
// render-chord-diagram.mjs — one chord box.
//
// The grid is the standard one every guitar book prints: strings run
// left to right low→high, frets top to bottom, a dot where a finger
// goes and the finger's number inside it, × and ○ over the strings you
// don't play and the ones you play open.
//
// Two details are the whole point of drawing these ourselves. A barre
// is drawn as ONE bar, not as four separate dots — because that is
// what the hand does, and four dots teach the wrong motion. And a
// shape above the nut slides its window up and says which fret it
// starts on, so an F# never gets read as an F.
// ============================================================

export const DIAGRAM = {
  stringGap: 20,
  fretGap: 26,
  // Default depth of the grid. The caller normally overrides it with
  // the depth the SONG needs — but every diagram on one page must be
  // given the SAME depth, or "the third row" means the third fret in
  // one box and the fourth in the next, and the strip stops being
  // readable at a glance.
  frets: 4,
  minFrets: 3,
  nameSize: 27,
  markerSize: 17,
  dotRadius: 9,
  fingerSize: 13,
  baseSize: 15,
  padX: 24,
  nameHeight: 32,
  markerHeight: 22,
  bottomPad: 10,
}

const COLORS = {
  ink: '#141210',
  muted: '#6b625c',
  grid: '#8d857d',
  dot: '#1c1917',
  dotText: '#ffffff',
}

const FONT_LABEL = "'Helvetica Neue',Helvetica,Arial,sans-serif"
const FONT_SANS = "'PingFang SC','Hiragino Sans GB','Heiti SC',sans-serif"

const round = (value) => Math.round(value * 10) / 10

/** Footprint of one diagram, so the caller can lay a row of them out. */
export function diagramSize(scale = 1, strings = 6, frets = DIAGRAM.frets) {
  const d = DIAGRAM
  return {
    width: (d.stringGap * (strings - 1) + d.padX * 2) * scale,
    height: (d.nameHeight + d.markerHeight + d.fretGap * frets + d.bottomPad) * scale,
  }
}

/**
 * How deep the grid has to be for a set of shapes.
 *
 * Deep enough for the highest fret any of them reaches from the nut,
 * never deeper — an empty row under every box is just a band of blank
 * paper. Three is the floor: a two-row box reads as a fragment rather
 * than a fretboard. A shape that sits too high to draw from the nut
 * slides its own window instead, and needs no extra depth here.
 */
export function requiredFrets(shapes, max = DIAGRAM.frets) {
  let needed = DIAGRAM.minFrets
  for (const shape of shapes) {
    const fretted = shape.frets.filter((f) => typeof f === 'number' && f > 0)
    if (fretted.length === 0) continue
    const highest = Math.max(...fretted)
    needed = Math.max(needed, Math.min(highest, max))
  }
  return needed
}

/**
 * One chord box, positioned at (x, y) — its top-left corner.
 *
 * `shape` is a {frets, fingers} from chord-shapes.mjs; the caller has
 * already decided this chord is worth drawing (an unknown chord has no
 * shape, and is simply left out of the strip rather than guessed at).
 */
export function chordDiagramSvg(
  name,
  shape,
  { x = 0, y = 0, scale = 1, frets = DIAGRAM.frets } = {}
) {
  const d = DIAGRAM
  const stringGap = d.stringGap * scale
  const fretGap = d.fretGap * scale
  const padX = d.padX * scale
  const strings = shape.frets.length
  const gridWidth = stringGap * (strings - 1)
  const gridLeft = x + padX
  const gridTop = y + (d.nameHeight + d.markerHeight) * scale
  const gridBottom = gridTop + fretGap * frets

  const window = diagramWindow(shape.frets, frets)
  const parts = []

  // Name, centred over the grid.
  parts.push(
    `<text x="${round(gridLeft + gridWidth / 2)}" y="${round(y + d.nameSize * scale)}" ` +
      `text-anchor="middle" font-family="${FONT_LABEL}" font-size="${round(d.nameSize * scale)}" ` +
      `font-weight="600" fill="${COLORS.ink}">${escapeXml(name)}</text>`
  )

  // × / ○ over the nut — which strings not to play, and which ring open.
  shape.frets.forEach((fret, index) => {
    const mark = typeof fret !== 'number' ? '×' : fret === 0 ? '○' : null
    if (!mark) return
    parts.push(
      `<text x="${round(gridLeft + stringGap * index)}" y="${round(gridTop - 7 * scale)}" ` +
        `text-anchor="middle" font-family="${FONT_LABEL}" font-size="${round(d.markerSize * scale)}" ` +
        `fill="${COLORS.muted}">${mark}</text>`
    )
  })

  // Grid: strings vertical, frets horizontal.
  for (let i = 0; i < strings; i += 1) {
    const sx = gridLeft + stringGap * i
    parts.push(
      `<line x1="${round(sx)}" y1="${round(gridTop)}" x2="${round(sx)}" y2="${round(gridBottom)}" ` +
        `stroke="${COLORS.grid}" stroke-width="${round(1.2 * scale)}"/>`
    )
  }
  for (let i = 0; i <= frets; i += 1) {
    const fy = gridTop + fretGap * i
    // The nut is the thick one — it is what tells you the shape starts
    // at the top of the neck rather than somewhere up it.
    const isNut = i === 0 && window.fromNut
    parts.push(
      `<line x1="${round(gridLeft)}" y1="${round(fy)}" x2="${round(gridLeft + gridWidth)}" y2="${round(fy)}" ` +
        `stroke="${COLORS.grid}" stroke-width="${round((isNut ? 4.5 : 1.2) * scale)}"/>`
    )
  }

  // Starting fret, for a shape that lives above the nut.
  if (!window.fromNut) {
    parts.push(
      `<text x="${round(gridLeft + gridWidth + 7 * scale)}" y="${round(gridTop + fretGap * 0.72)}" ` +
        `font-family="${FONT_SANS}" font-size="${round(d.baseSize * scale)}" ` +
        `fill="${COLORS.muted}">${window.base}品</text>`
    )
  }

  // Barres first, so a finger that holds several strings reads as one
  // bar with the dots for the other fingers sitting on top of it.
  // Keyed by finger AND fret: a sheet's own fingering may reuse a
  // finger number on different frets (a re-fingering mid-shape), and
  // drawing a bar between those would print a chord nobody can play.
  const byFinger = new Map()
  shape.fingers.forEach((finger, index) => {
    const fret = shape.frets[index]
    if (!finger || typeof fret !== 'number' || fret === 0) return
    const key = `${finger}@${fret}`
    if (!byFinger.has(key)) byFinger.set(key, { finger, indexes: [] })
    byFinger.get(key).indexes.push(index)
  })

  const centreY = (fret) => gridTop + fretGap * (fret - window.base + 0.5)
  const barred = new Set()

  for (const { finger, indexes } of byFinger.values()) {
    if (indexes.length < 2) continue
    const fret = shape.frets[indexes[0]]
    const from = Math.min(...indexes)
    const to = Math.max(...indexes)
    const cy = centreY(fret)
    const radius = d.dotRadius * scale
    parts.push(
      `<rect x="${round(gridLeft + stringGap * from - radius)}" y="${round(cy - radius)}" ` +
        `width="${round(stringGap * (to - from) + radius * 2)}" height="${round(radius * 2)}" ` +
        `rx="${round(radius)}" fill="${COLORS.dot}"/>`
    )
    parts.push(fingerLabel(finger, gridLeft + stringGap * from, cy, scale))
    indexes.forEach((index) => barred.add(index))
  }

  // Remaining single-string dots.
  shape.frets.forEach((fret, index) => {
    if (typeof fret !== 'number' || fret === 0 || barred.has(index)) return
    const cx = gridLeft + stringGap * index
    const cy = centreY(fret)
    parts.push(
      `<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(d.dotRadius * scale)}" fill="${COLORS.dot}"/>`
    )
    const finger = shape.fingers[index]
    if (finger) parts.push(fingerLabel(finger, cx, cy, scale))
  })

  return parts.join('\n')
}

function fingerLabel(finger, cx, cy, scale) {
  return (
    `<text x="${round(cx)}" y="${round(cy + DIAGRAM.fingerSize * 0.36 * scale)}" text-anchor="middle" ` +
    `font-family="${FONT_LABEL}" font-size="${round(DIAGRAM.fingerSize * scale)}" font-weight="600" ` +
    `fill="${COLORS.dotText}">${finger}</text>`
  )
}
