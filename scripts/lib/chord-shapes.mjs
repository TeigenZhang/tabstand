// ============================================================
// chord-shapes.mjs — how to actually hold a chord.
//
// A chord NAME is a fact about pitches; a FINGERING is a choice among
// many correct ones. So this table is not derived — it is the shape a
// player would actually be taught, written down. What IS derived is
// the check: chord-shapes.test.mjs sounds every entry on a virtual
// fretboard and asserts the notes really spell the chord it claims,
// with the right bass. A typo here is a wrong chord printed on a page
// somebody practises from, and no amount of proofreading catches
// those as reliably as arithmetic does.
//
// Frets run low string → high (guitar: E A D G B E). `null` is a muted
// string, 0 is open. `fingers` is parallel: 1–4, 0 for open/muted. Two
// strings sharing a finger at the same fret ARE a barre, and the
// renderer draws them as one.
// ============================================================

/** Standard tuning as MIDI note numbers, low string first. */
export const GUITAR_TUNING = [40, 45, 50, 55, 59, 64]

const shape = (frets, fingers) => ({ frets, fingers })

// The vocabulary real sheets use. Sampled across imported songs: a
// song averages under seven distinct chords, and ten songs together
// stayed inside eighteen — so this table is not trying to be complete,
// it is trying to cover what actually turns up, and to say nothing at
// all when it doesn't know (an omitted diagram is honest; a guessed
// one is a wrong lesson).
const SHAPES = {
  // --- C ---
  C: shape([null, 3, 2, 0, 1, 0], [0, 3, 2, 0, 1, 0]),
  Cm: shape([null, 3, 5, 5, 4, 3], [0, 1, 3, 4, 2, 1]),
  C7: shape([null, 3, 2, 3, 1, 0], [0, 3, 2, 4, 1, 0]),
  Cm7: shape([null, 3, 5, 3, 4, 3], [0, 1, 3, 1, 2, 1]),
  Cmaj7: shape([null, 3, 2, 0, 0, 0], [0, 3, 2, 0, 0, 0]),
  Csus2: shape([null, 3, 0, 0, 1, 3], [0, 3, 0, 0, 1, 4]),
  Csus4: shape([null, 3, 3, 0, 1, 1], [0, 3, 4, 0, 1, 2]),
  Cadd9: shape([null, 3, 2, 0, 3, 3], [0, 2, 1, 0, 3, 4]),
  'C/G': shape([3, 3, 2, 0, 1, 0], [3, 4, 2, 0, 1, 0]),
  'C/E': shape([0, 3, 2, 0, 1, 0], [0, 3, 2, 0, 1, 0]),

  // --- C# / Db ---
  'C#': shape([null, 4, 6, 6, 6, 4], [0, 1, 2, 3, 4, 1]),
  'C#m': shape([null, 4, 6, 6, 5, 4], [0, 1, 3, 4, 2, 1]),
  'C#m7': shape([null, 4, 6, 4, 5, 4], [0, 1, 3, 1, 2, 1]),
  'C#7': shape([null, 4, 6, 4, 6, 4], [0, 1, 3, 1, 4, 1]),

  // --- D ---
  D: shape([null, null, 0, 2, 3, 2], [0, 0, 0, 1, 3, 2]),
  Dm: shape([null, null, 0, 2, 3, 1], [0, 0, 0, 2, 3, 1]),
  D7: shape([null, null, 0, 2, 1, 2], [0, 0, 0, 2, 1, 3]),
  Dm7: shape([null, null, 0, 2, 1, 1], [0, 0, 0, 2, 1, 1]),
  Dmaj7: shape([null, null, 0, 2, 2, 2], [0, 0, 0, 1, 2, 3]),
  Dsus2: shape([null, null, 0, 2, 3, 0], [0, 0, 0, 1, 2, 0]),
  Dsus4: shape([null, null, 0, 2, 3, 3], [0, 0, 0, 1, 2, 3]),
  'D/F#': shape([2, null, 0, 2, 3, 2], [2, 0, 0, 1, 4, 3]),
  'D/A': shape([null, 0, 0, 2, 3, 2], [0, 0, 0, 1, 3, 2]),

  // --- Eb / D# ---
  Eb: shape([null, null, 1, 3, 4, 3], [0, 0, 1, 2, 4, 3]),
  Ebm: shape([null, null, 1, 3, 4, 2], [0, 0, 1, 3, 4, 2]),

  // --- E ---
  E: shape([0, 2, 2, 1, 0, 0], [0, 2, 3, 1, 0, 0]),
  Em: shape([0, 2, 2, 0, 0, 0], [0, 2, 3, 0, 0, 0]),
  E7: shape([0, 2, 0, 1, 0, 0], [0, 2, 0, 1, 0, 0]),
  Em7: shape([0, 2, 0, 0, 0, 0], [0, 2, 0, 0, 0, 0]),
  Emaj7: shape([0, 2, 1, 1, 0, 0], [0, 3, 1, 2, 0, 0]),
  Esus4: shape([0, 2, 2, 2, 0, 0], [0, 1, 2, 3, 0, 0]),

  // --- F ---
  F: shape([1, 3, 3, 2, 1, 1], [1, 3, 4, 2, 1, 1]),
  Fm: shape([1, 3, 3, 1, 1, 1], [1, 3, 4, 1, 1, 1]),
  F7: shape([1, 3, 1, 2, 1, 1], [1, 3, 1, 2, 1, 1]),
  Fm7: shape([1, 3, 1, 1, 1, 1], [1, 3, 1, 1, 1, 1]),
  Fmaj7: shape([null, null, 3, 2, 1, 0], [0, 0, 3, 2, 1, 0]),
  Fsus4: shape([1, 3, 3, 3, 1, 1], [1, 2, 3, 4, 1, 1]),
  'F/A': shape([null, 0, 3, 2, 1, 1], [0, 0, 4, 3, 1, 1]),
  'F/C': shape([null, 3, 3, 2, 1, 1], [0, 3, 4, 2, 1, 1]),

  // --- F# / Gb ---
  'F#': shape([2, 4, 4, 3, 2, 2], [1, 3, 4, 2, 1, 1]),
  'F#m': shape([2, 4, 4, 2, 2, 2], [1, 3, 4, 1, 1, 1]),
  'F#m7': shape([2, 4, 2, 2, 2, 2], [1, 3, 1, 1, 1, 1]),
  'F#7': shape([2, 4, 2, 3, 2, 2], [1, 3, 1, 2, 1, 1]),

  // --- G ---
  G: shape([3, 2, 0, 0, 0, 3], [3, 2, 0, 0, 0, 4]),
  Gm: shape([3, 5, 5, 3, 3, 3], [1, 3, 4, 1, 1, 1]),
  G7: shape([3, 2, 0, 0, 0, 1], [3, 2, 0, 0, 0, 1]),
  Gm7: shape([3, 5, 3, 3, 3, 3], [1, 3, 1, 1, 1, 1]),
  Gmaj7: shape([3, 2, 0, 0, 0, 2], [3, 2, 0, 0, 0, 1]),
  Gsus4: shape([3, 3, 0, 0, 1, 3], [2, 3, 0, 0, 1, 4]),
  'G/B': shape([null, 2, 0, 0, 0, 3], [0, 1, 0, 0, 0, 3]),
  'G/D': shape([null, null, 0, 0, 0, 3], [0, 0, 0, 0, 0, 3]),

  // --- Ab / G# ---
  Ab: shape([4, 6, 6, 5, 4, 4], [1, 3, 4, 2, 1, 1]),
  'G#m': shape([4, 6, 6, 4, 4, 4], [1, 3, 4, 1, 1, 1]),

  // --- A ---
  A: shape([null, 0, 2, 2, 2, 0], [0, 0, 1, 2, 3, 0]),
  Am: shape([null, 0, 2, 2, 1, 0], [0, 0, 2, 3, 1, 0]),
  A7: shape([null, 0, 2, 0, 2, 0], [0, 0, 2, 0, 3, 0]),
  Am7: shape([null, 0, 2, 0, 1, 0], [0, 0, 2, 0, 1, 0]),
  Amaj7: shape([null, 0, 2, 1, 2, 0], [0, 0, 2, 1, 3, 0]),
  Asus2: shape([null, 0, 2, 2, 0, 0], [0, 0, 1, 2, 0, 0]),
  Asus4: shape([null, 0, 2, 2, 3, 0], [0, 0, 1, 2, 3, 0]),
  'Am/G': shape([3, 0, 2, 2, 1, 0], [4, 0, 2, 3, 1, 0]),
  'A/C#': shape([null, 4, 2, 2, 2, 0], [0, 4, 1, 2, 3, 0]),

  // --- Bb / A# ---
  Bb: shape([null, 1, 3, 3, 3, 1], [0, 1, 2, 3, 4, 1]),
  Bbm: shape([null, 1, 3, 3, 2, 1], [0, 1, 3, 4, 2, 1]),
  Bb7: shape([null, 1, 3, 1, 3, 1], [0, 1, 3, 1, 4, 1]),
  Bbmaj7: shape([null, 1, 3, 2, 3, 1], [0, 1, 3, 2, 4, 1]),

  // --- B ---
  B: shape([null, 2, 4, 4, 4, 2], [0, 1, 2, 3, 4, 1]),
  Bm: shape([null, 2, 4, 4, 3, 2], [0, 1, 3, 4, 2, 1]),
  B7: shape([null, 2, 1, 2, 0, 2], [0, 2, 1, 3, 0, 4]),
  Bm7: shape([null, 2, 0, 2, 0, 2], [0, 2, 0, 3, 0, 4]),
}

// ------------------------------------------------------------
// Name normalization
// ------------------------------------------------------------

const PITCH_CLASS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

// One spelling per pitch class, chosen to match how the table is keyed
// (and how guitarists write these): sharps where the sharp name is the
// common one, flats where the flat is.
const CANONICAL = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

/** 'Db' → 1, 'B#' → 0, 'H' → null. */
export function rootPitchClass(root) {
  const match = /^([A-G])([#b]?)$/.exec(String(root ?? '').trim())
  if (!match) return null
  const base = PITCH_CLASS[match[1]]
  const shift = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0
  return (base + shift + 12) % 12
}

/**
 * A chord name as this table spells it — 'Db7' → 'C#7', 'A#m' → 'Bbm'.
 * Returns null for anything that isn't `<root><quality>[/<bass>]`.
 */
export function canonicalChordName(name) {
  const match = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(String(name ?? '').trim())
  if (!match) return null
  const root = rootPitchClass(match[1])
  if (root === null) return null
  const bass = match[3] ? rootPitchClass(match[3]) : null
  if (match[3] && bass === null) return null
  return (
    CANONICAL[root] + (match[2] ?? '') + (bass === null ? '' : `/${CANONICAL[bass]}`)
  )
}

/**
 * The shape for a chord, or null when this table doesn't know it.
 *
 * Null is a real answer: the strip simply omits that chord. Falling
 * back to "the same chord without the slash bass", or to a nearby
 * quality, would print a fingering that is not the chord written above
 * the lyric — worse than printing nothing.
 */
// Own keys only: chord names come from uploaded sheets, and one that
// happens to spell an Object.prototype member must not resolve to it.
const shapeNamed = (name) => (name && Object.hasOwn(SHAPES, name) ? SHAPES[name] : null)

export function lookupChordShape(name) {
  return shapeNamed(String(name ?? '').trim()) ?? shapeNamed(canonicalChordName(name))
}

/** Every entry, for the verifier. */
export function allChordShapes() {
  return Object.entries(SHAPES)
}

/**
 * Which frets to draw, and where the window starts.
 *
 * Open shapes are drawn from the nut. Anything higher slides the
 * window up so the shape fits in four frets, and the diagram says
 * which fret it starts on — a barre chord drawn from the nut would be
 * a different chord.
 */
export function diagramWindow(frets, span = 4) {
  const fretted = frets.filter((f) => typeof f === 'number' && f > 0)
  if (fretted.length === 0) return { base: 1, span, fromNut: true }
  const highest = Math.max(...fretted)
  if (highest <= span) return { base: 1, span, fromNut: true }
  const lowest = Math.min(...fretted)
  return { base: lowest, span: Math.max(span, highest - lowest + 1), fromNut: false }
}
