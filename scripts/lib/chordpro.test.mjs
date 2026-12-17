import test from 'node:test'
import assert from 'node:assert/strict'
import { parseChordLine, parseChordPro } from './chordpro.mjs'

// ============================================================
// chordpro.test.mjs — a chord must stay on its own syllable; that
// correspondence is created here and nothing downstream can repair it.
// ============================================================

test('parseChordLine puts each chord over the text that follows it', () => {
  assert.deepEqual(parseChordLine('往事[G]之后[D]'), [
    { chord: null, text: '往事' },
    { chord: 'G', text: '之后' },
    { chord: 'D', text: '' },
  ])
})

test('parseChordLine keeps the spacer after a leading chord', () => {
  assert.deepEqual(parseChordLine('[G] 彗星'), [{ chord: 'G', text: ' 彗星' }])
})

test('parseChordLine accepts real chord spellings', () => {
  for (const chord of ['Am7', 'D/F#', 'Cadd9', 'Gsus4', 'C#m7b5', 'Fmaj7', 'Bb', 'C6/9', 'Cma7', 'Cmi7', 'D/f#', 'A5']) {
    assert.equal(parseChordLine(`[${chord}]啊`)[0].chord, chord)
  }
})

test('parseChordLine leaves a bracketed word in the lyric', () => {
  assert.deepEqual(parseChordLine('[Bridge]啊[C]哦'), [
    { chord: null, text: '[Bridge]啊' },
    { chord: 'C', text: '哦' },
  ])
})

test('parseChordPro reads key and capo from the meta lines', () => {
  const { originalKey, playedKey, capo } = parseChordPro(
    '{meta: 原调: 1=A}\n{meta: 选调: 1=G}\n{meta: Capo=2}'
  )
  assert.deepEqual([originalKey, playedKey, capo], ['A', 'G', 2])
})

test('parseChordPro maps comments, rhythm and lyric lines to blocks', () => {
  const { blocks } = parseChordPro(
    '{comment: 主歌}\n{rhythm: (1235 4)}\n{start_of_chorus}\n[G]彗星\n{end_of_chorus}\n'
  )
  assert.deepEqual(blocks, [
    { type: 'section', label: '主歌' },
    { type: 'rhythm', pattern: '(1235 4)', labelled: false },
    { type: 'line', segments: [{ chord: 'G', text: '彗星' }] },
  ])
})

test('parseChordPro understands the short directive spellings', () => {
  const { blocks } = parseChordPro('{c: 前奏}\n{soc}\n[C]啊\n{eoc}')
  assert.equal(blocks[0].label, '前奏')
  assert.equal(blocks[1].type, 'line')
})

test('parseChordPro keeps a tab block verbatim as one block', () => {
  const { blocks } = parseChordPro('{start_of_tab}\n|--0--[x]|\n|--1--|\n{end_of_tab}')
  assert.deepEqual(blocks, [{ type: 'tab', lines: ['|--0--[x]|', '|--1--|'] }])
})

test('parseChordPro survives a stray end marker and an unclosed tab', () => {
  assert.deepEqual(parseChordPro('{end_of_tab}\n{sot}\n|--0--|').blocks, [
    { type: 'tab', lines: ['|--0--|'] },
  ])
})

test('parseChordPro drops unknown directives instead of printing them', () => {
  assert.deepEqual(parseChordPro('{define: C base-fret 1}\n[C]啊').blocks.length, 1)
})

test('parseChordLine does not read a section marker as a chord', () => {
  for (const marker of ['A1', 'B3', 'C1']) {
    assert.equal(parseChordLine(`[${marker}]啊`)[0].chord, null)
  }
})

test('parseChordPro keeps a blank line between lyric paragraphs', () => {
  const { blocks } = parseChordPro('[G]一\n\n\n[C]二\n\n')
  assert.deepEqual(blocks.map((b) => b.type), ['line', 'blank', 'line'])
})

test('parseChordPro adds no gap right after a section heading', () => {
  const { blocks } = parseChordPro('{comment: 主歌}\n\n[G]一')
  assert.deepEqual(blocks.map((b) => b.type), ['section', 'line'])
})

test('parseChordPro keeps inner blank lines in a tab and trims its edges', () => {
  const { blocks } = parseChordPro('{sot}\n\n|--0--|\n\n|--1--|\n\n{eot}')
  assert.deepEqual(blocks, [{ type: 'tab', lines: ['|--0--|', '', '|--1--|'] }])
})

test('parseChordPro accepts a leading accidental in the key', () => {
  const { originalKey, playedKey } = parseChordPro('{meta: 原调: 1=bE}\n{meta: 选调: 1=#F}')
  assert.deepEqual([originalKey, playedKey], ['bE', '#F'])
})

test('parseChordPro reads standard key and capo directives', () => {
  const { originalKey, capo } = parseChordPro('{key: G}\n{capo: 3}')
  assert.deepEqual([originalKey, capo], ['G', 3])
})
