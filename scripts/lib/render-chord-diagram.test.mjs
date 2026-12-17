import test from 'node:test'
import assert from 'node:assert/strict'
import { DIAGRAM, chordDiagramSvg, diagramSize, requiredFrets } from './render-chord-diagram.mjs'
import { lookupChordShape } from './chord-shapes.mjs'

// ============================================================
// render-chord-diagram.test.mjs — node --test
//
// The shapes themselves are verified in chord-shapes.test.mjs; what
// this file guards is the drawing of them, where the mistakes are
// visual and silent: a barre broken into separate dots, a grid deeper
// than the song needs, or — the one that actually changes what you
// play — a high shape drawn against the nut, turning an F# into an F.
// ============================================================

const shapeOf = (name) => {
  const shape = lookupChordShape(name)
  assert.ok(shape, `表里应有 ${name}`)
  return shape
}

const horizontalLines = (svg) =>
  Array.from(svg.matchAll(/<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="\1"/g))

test('网格只画到这首歌真正按得到的品，不多留一条空行', () => {
  // 开放和弦全在 1~3 品
  assert.equal(requiredFrets(['F', 'G7', 'Em', 'Am', 'Dm', 'G', 'C', 'Fm'].map(shapeOf)), 3)
  // 有 Bm（按到 4 品）就得四行
  assert.equal(requiredFrets(['C', 'G', 'Bm'].map(shapeOf)), 4)
})

test('再浅也有个底——两行的格子读起来不像指板', () => {
  assert.equal(requiredFrets([shapeOf('Em')]), DIAGRAM.minFrets) // Em 最高只按 2 品
  assert.equal(requiredFrets([]), DIAGRAM.minFrets)
})

test('高把位和弦自己滑窗口，不会把整排格子拽深', () => {
  // Gm 在 3~5 品，靠自己的起始品标注解决，不要求第五行
  assert.equal(requiredFrets([shapeOf('Gm')]), 4)
})

test('格子有多深，横线就有多少条', () => {
  for (const frets of [3, 4]) {
    const svg = chordDiagramSvg('C', shapeOf('C'), { frets })
    assert.equal(horizontalLines(svg).length, frets + 1, `${frets} 行应有 ${frets + 1} 条横线`)
    assert.equal(diagramSize(1, 6, frets).height, diagramSize(1, 6, 0).height + DIAGRAM.fretGap * frets)
  }
})

test('横按画成一条杠，不是四个点', () => {
  const svg = chordDiagramSvg('F', shapeOf('F'), { frets: 3 })
  assert.ok(/<rect [^>]*rx=/.test(svg), 'F 的横按应是一条圆角杠')
  // 一品上被横按的三根弦不该再各画一个圆点
  const dots = Array.from(svg.matchAll(/<circle /g)).length
  assert.equal(dots, 3, `F 除横按外只剩三个按点，实际 ${dots}`)
})

test('开放把位画粗琴枕；高把位不画琴枕，改成标起始品', () => {
  const open = chordDiagramSvg('C', shapeOf('C'), { frets: 3 })
  assert.ok(/stroke-width="4.5"/.test(open), '应有粗琴枕')
  assert.ok(!open.includes('品'), '开放把位不该标起始品')

  const high = chordDiagramSvg('Gm', shapeOf('Gm'), { frets: 4 })
  assert.ok(!/stroke-width="4.5"/.test(high), '高把位不该画琴枕')
  assert.ok(high.includes('3品'), '应标明从第 3 品起')
})

test('闷弦画 ×，空弦画 ○，按住的弦两者都不画', () => {
  const svg = chordDiagramSvg('Am', shapeOf('Am'), { frets: 3 })
  assert.equal((svg.match(/×/g) ?? []).length, 1) // 六弦闷
  assert.equal((svg.match(/○/g) ?? []).length, 2) // 五弦、一弦空
})

test('同一根手指按在不同品上不连成横按——那是换把，不是横按', () => {
  // 有谱么上传者自定义的一个真实指法：食指先后按 3、2、1 品
  const shape = { frets: [0, 3, 2, 0, 1, 0], fingers: [0, 1, 1, 0, 1, 0] }
  const svg = chordDiagramSvg('Ax1', shape, { frets: 3 })
  assert.ok(!/<rect [^>]*rx=/.test(svg), '不该画横按杠')
  assert.equal(Array.from(svg.matchAll(/<circle /g)).length, 3)
})
