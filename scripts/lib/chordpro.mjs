// ============================================================
// chordpro.mjs — ChordPro text → the lyric-sheet renderer's blocks.
//
// The dialect is the one 吉他社's online editor writes: standard
// directives plus `{meta: 原调: 1=A}` style facts and `{rhythm: ...}`.
// The output is the same block list the yopu importer produces, so the
// renderer doesn't know or care which site a sheet came from.
// ============================================================

const DIRECTIVE = /^\{\s*([a-zA-Z_]+)\s*(?::\s*(.*?))?\s*\}$/
const BRACKET = /\[([^\]]+)\]/g

// Strict on purpose: `[Bridge]` starts with a note letter, and treating
// it as a chord would float a word over the lyric.
const CHORD_TOKEN =
  /^[A-G][#b♯♭]?(?:maj|min|ma|mi|sus|aug|dim|add|m|M|\d|[#b♯♭+\-()°ø]|\/[A-Ga-g][#b♯♭]?|\/\d+)*$/
// `[A1]` / `[B3]` label song sections; no chord is a bare 1st or 3rd.
const SECTION_MARKER = /^[A-G](?:0|1|3|8|10|12|\d{3,})$/

const TAB_START = new Set(['start_of_tab', 'sot'])
const TAB_END = new Set(['end_of_tab', 'eot'])
const COMMENT = new Set(['comment', 'c', 'comment_italic', 'ci', 'comment_box', 'cb'])

const KEY_NOTE = '([#b♯♭]?[A-G][#b♯♭]?)'
const ORIGINAL_KEY = new RegExp(`原调\\s*[:：]?\\s*1\\s*=\\s*${KEY_NOTE}`)
const PLAYED_KEY = new RegExp(`选调\\s*[:：]?\\s*1\\s*=\\s*${KEY_NOTE}`)
const CAPO = /capo\s*[=:：]?\s*(\d+)/i
const BARE_KEY = new RegExp(`^${KEY_NOTE}$`)

const isChord = (token) => CHORD_TOKEN.test(token) && !SECTION_MARKER.test(token)

/**
 * One lyric line → segments of "a chord plus the text under it".
 * Text before the first chord becomes a chordless segment.
 */
export function parseChordLine(line) {
  const segments = []
  let cursor = 0
  let open = null
  for (const match of line.matchAll(BRACKET)) {
    const chord = match[1].trim()
    if (!isChord(chord)) continue
    const before = line.slice(cursor, match.index)
    if (open) open.text = before
    else if (before) segments.push({ chord: null, text: before })
    open = { chord, text: '' }
    segments.push(open)
    cursor = match.index + match[0].length
  }
  const tail = line.slice(cursor)
  if (open) open.text = tail
  else if (tail) segments.push({ chord: null, text: tail })
  return segments
}

function readMeta(value) {
  return {
    ...(ORIGINAL_KEY.test(value) ? { originalKey: ORIGINAL_KEY.exec(value)[1] } : {}),
    ...(PLAYED_KEY.test(value) ? { playedKey: PLAYED_KEY.exec(value)[1] } : {}),
    ...(CAPO.test(value) ? { capo: Number(CAPO.exec(value)[1]) } : {}),
  }
}

function directiveFacts(name, value) {
  if (name === 'meta') return readMeta(value)
  if (name === 'capo') return readMeta(`capo ${value}`)
  if (name === 'key' && BARE_KEY.test(value)) return { originalKey: value }
  return {}
}

// A directive's block, or null when it only carries facts or structure.
function directiveBlock(name, value) {
  if (COMMENT.has(name) && value) return { type: 'section', label: value }
  if (name === 'rhythm' && value) return { type: 'rhythm', pattern: value, labelled: false }
  return null
}

function trimEmptyEdges(lines) {
  let start = 0
  let end = lines.length
  while (start < end && !lines[start]) start += 1
  while (end > start && !lines[end - 1]) end -= 1
  return lines.slice(start, end)
}

const dropTrailingBlank = (blocks) =>
  blocks[blocks.length - 1]?.type === 'blank' ? blocks.slice(0, -1) : blocks

/** Parse a whole sheet into { originalKey, playedKey, capo, blocks }. */
export function parseChordPro(text) {
  let facts = { originalKey: '', playedKey: '', capo: 0 }
  const blocks = []
  let tabLines = null

  const closeTab = () => {
    const lines = trimEmptyEdges(tabLines ?? [])
    if (lines.length) blocks.push({ type: 'tab', lines })
    tabLines = null
  }

  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    const directive = DIRECTIVE.exec(line)
    const name = directive?.[1].toLowerCase()

    if (tabLines && !TAB_END.has(name)) {
      tabLines.push(raw.trimEnd())
    } else if (!line) {
      // A gap only means something between two lines of lyric.
      if (blocks[blocks.length - 1]?.type === 'line') blocks.push({ type: 'blank' })
    } else if (!directive) {
      blocks.push({ type: 'line', segments: parseChordLine(line) })
    } else if (TAB_START.has(name)) {
      tabLines = []
    } else if (TAB_END.has(name)) {
      closeTab()
    } else {
      const value = directive[2] ?? ''
      facts = { ...facts, ...directiveFacts(name, value) }
      const block = directiveBlock(name, value)
      if (block) blocks.push(block)
    }
  }
  closeTab()

  return { ...facts, blocks: dropTrailingBlank(blocks) }
}
