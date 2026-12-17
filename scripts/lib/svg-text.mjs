// ============================================================
// svg-text.mjs — text metrics for the SVG-based sheet renderers.
//
// Chord/lyric pages (yopu import) lay themselves out arithmetically
// and hand the result to sharp. The renderer can't ask a font engine
// how wide a string is, so it relies on this approximation instead.
// ============================================================

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// Helvetica Bold advance widths, in em, for the characters a chord
// name can actually contain. A flat 0.55 average was tried first and
// under-measured badly: 'm' is 0.889 em, so `Fm7` next to `Bbm7` came
// out touching on a real page even though the arithmetic said they had
// room. Anything outside this table falls back to 0.62.
const GLYPH_WIDTHS = {
  A: 0.722, B: 0.722, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778,
  N: 0.722, '.': 0.278, ' ': 0.278, '/': 0.278, '(': 0.333, ')': 0.333,
  '#': 0.556, b: 0.611, m: 0.889, a: 0.556, j: 0.278, s: 0.556, u: 0.611,
  d: 0.611, i: 0.278, g: 0.611, o: 0.611, n: 0.611, '+': 0.584,
  0: 0.556, 1: 0.556, 2: 0.556, 3: 0.556, 4: 0.556, 5: 0.556,
  6: 0.556, 7: 0.556, 8: 0.556, 9: 0.556,
}
const DEFAULT_GLYPH_WIDTH = 0.62

/** Full-width in every CJK font we render with: han, kana, CJK punctuation. */
export function isFullWidth(character) {
  return character.codePointAt(0) > 0x2e80
}

/**
 * Advance width of a string, close enough to lay out by.
 *
 * Exact metrics would need the font loaded; the decisions that depend
 * on this are "does this chord fit" and "where does the next one
 * start", both of which only need to be right to a few percent — but
 * they DO need to err wide rather than narrow, or symbols collide.
 * CJK is full-width.
 */
export function measureText(text, fontSize) {
  let units = 0
  for (const character of String(text ?? '')) {
    units += isFullWidth(character) ? 1 : GLYPH_WIDTHS[character] ?? DEFAULT_GLYPH_WIDTH
  }
  return units * fontSize
}
