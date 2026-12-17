import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GUITAR_TUNING,
  allChordShapes,
  canonicalChordName,
  diagramWindow,
  lookupChordShape,
  rootPitchClass,
} from './chord-shapes.mjs'

// ============================================================
// chord-shapes.test.mjs — node --test
//
// The table is hand-written; this file is the reason that's safe. It
// derives what each chord NAME means straight from intervals, sounds
// each SHAPE on a virtual fretboard, and demands they agree. Neither
// side consults the other, so a mistyped fret can't hide: the notes
// simply stop spelling the chord.
//
// It also refuses shapes a hand can't hold — five fingers, a six-fret
// stretch, one finger on two different frets — because a diagram
// that's correct on paper and impossible in the hand is still wrong.
// ============================================================

// Semitones above the root. Only the qualities the table actually
// uses; an unknown quality fails loudly rather than passing silently.
const QUALITIES = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  7: [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  add9: [0, 4, 7, 2],
}

/** Chord name → the pitch classes it names, and its bass. */
function chordTones(name) {
  const match = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(name)
  assert.ok(match, `无法解析和弦名：${name}`)
  const root = rootPitchClass(match[1])
  const intervals = QUALITIES[match[2]]
  assert.ok(intervals, `测试没有覆盖这个和弦性质：${match[2]}（${name}）`)
  const bass = match[3] ? rootPitchClass(match[3]) : root
  return {
    root,
    bass,
    isSlash: Boolean(match[3]),
    tones: new Set(intervals.map((i) => (root + i) % 12)),
  }
}

/** Fingering → the notes it actually sounds, low to high, as MIDI. */
function soundedNotes(frets) {
  const notes = []
  frets.forEach((fret, string) => {
    if (typeof fret !== 'number') return // muted
    notes.push(GUITAR_TUNING[string] + fret)
  })
  return notes
}

test('每个指法弹出来的音，正好拼成它自称的那个和弦', () => {
  for (const [name, { frets }] of allChordShapes()) {
    const chord = chordTones(name)
    const sounded = new Set(soundedNotes(frets).map((n) => n % 12))

    // A slash chord adds its bass to the set by definition; anything
    // else must sound the chord tones and nothing but.
    const allowed = new Set(chord.tones)
    if (chord.isSlash) allowed.add(chord.bass)

    for (const pitch of sounded) {
      assert.ok(allowed.has(pitch), `${name}: 弹出了不属于这个和弦的音（音级 ${pitch}）`)
    }
    // The fifth is the one tone a guitarist is allowed to drop, and
    // standard voicings do: open C7 (x32310) has no G in it. Root,
    // third and seventh carry the chord's identity, so those must all
    // sound — dropping one of THOSE is a typo, not a voicing.
    const fifth = (chord.root + 7) % 12
    for (const tone of chord.tones) {
      if (tone === fifth && chord.tones.size >= 4) continue
      assert.ok(sounded.has(tone), `${name}: 缺了和弦音（音级 ${tone}）`)
    }
  }
})

test('最低音是根音——斜杠和弦则是斜杠后面那个音', () => {
  for (const [name, { frets }] of allChordShapes()) {
    const chord = chordTones(name)
    const lowest = Math.min(...soundedNotes(frets))
    assert.equal(lowest % 12, chord.bass, `${name}: 低音不对`)
  }
})

test('手按得下来：不超过四根手指，跨度不超过四品', () => {
  for (const [name, { frets, fingers }] of allChordShapes()) {
    assert.equal(frets.length, 6, `${name}: 应有六根弦`)
    assert.equal(fingers.length, 6, `${name}: 手指标注应有六项`)

    const used = new Set(fingers.filter((f) => f > 0))
    assert.ok(used.size <= 4, `${name}: 用了 ${used.size} 根手指`)
    for (const finger of used) assert.ok(finger >= 1 && finger <= 4, `${name}: 手指编号越界`)

    const fretted = frets.filter((f) => typeof f === 'number' && f > 0)
    if (fretted.length > 0) {
      const span = Math.max(...fretted) - Math.min(...fretted)
      assert.ok(span <= 3, `${name}: 跨了 ${span + 1} 品`)
    }
  }
})

test('同一根手指只能同时按在同一品上——那才叫横按，否则是断掉的手', () => {
  for (const [name, { frets, fingers }] of allChordShapes()) {
    const fretOf = new Map()
    fingers.forEach((finger, string) => {
      if (!finger) return
      const fret = frets[string]
      if (fretOf.has(finger)) {
        assert.equal(fretOf.get(finger), fret, `${name}: 手指 ${finger} 同时按在两个品上`)
      } else {
        fretOf.set(finger, fret)
      }
    })
  }
})

test('空弦和闷弦不占手指，按弦一定占手指', () => {
  for (const [name, { frets, fingers }] of allChordShapes()) {
    frets.forEach((fret, string) => {
      if (typeof fret !== 'number' || fret === 0) {
        assert.equal(fingers[string], 0, `${name}: 第 ${string + 1} 项不该占手指`)
      } else {
        assert.ok(fingers[string] > 0, `${name}: 第 ${string + 1} 项按了弦却没标手指`)
      }
    })
  }
})

// ------------------------------------------------------------
// 名字归一 / 查表
// ------------------------------------------------------------

test('异名同音按表里的写法归一', () => {
  assert.equal(canonicalChordName('Db'), 'C#')
  assert.equal(canonicalChordName('A#m'), 'Bbm')
  assert.equal(canonicalChordName('Gb7'), 'F#7')
  assert.equal(canonicalChordName('D/Gb'), 'D/F#')
  assert.equal(canonicalChordName('Cmaj7'), 'Cmaj7')
})

test('查不到就是查不到——不拿相近的指法顶上', () => {
  assert.ok(lookupChordShape('Am'))
  assert.ok(lookupChordShape('A#m'), '异名同音应查得到')
  // 表里没有的斜杠低音：宁可不画，也不能画成 Am
  assert.equal(lookupChordShape('Am/F#'), null)
  assert.equal(lookupChordShape('Cmaj9#11'), null)
  assert.equal(lookupChordShape(''), null)
  assert.equal(lookupChordShape(undefined), null)
  assert.equal(lookupChordShape('H'), null)
})

test('开放把位从零品画起，高把位滑上去并标明起始品', () => {
  assert.deepEqual(diagramWindow([null, 0, 2, 2, 1, 0]), { base: 1, span: 4, fromNut: true })
  assert.deepEqual(diagramWindow([1, 3, 3, 2, 1, 1]), { base: 1, span: 4, fromNut: true })
  // Bm 落在 2~4 品，仍然从零品画起——看得见琴枕，才知道这个形状
  // 是从哪里推上去的
  assert.deepEqual(diagramWindow([null, 2, 4, 4, 3, 2]), { base: 1, span: 4, fromNut: true })
  // Gm 到了 5 品，窗口整体上移并标明起始品
  assert.deepEqual(diagramWindow([3, 5, 5, 3, 3, 3]), { base: 3, span: 4, fromNut: false })
  // 全空弦（理论上的极端）不该崩
  assert.deepEqual(diagramWindow([0, 0, 0, 0, 0, 0]), { base: 1, span: 4, fromNut: true })
})
