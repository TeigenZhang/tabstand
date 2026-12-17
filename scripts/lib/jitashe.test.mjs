import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fetchJitashePage,
  jitasheSheetFromPage,
  jitasheTabUrl,
  parseJitasheTabId,
  toJitasheChordSheet,
} from './jitashe.mjs'

const page = (data) =>
  `<html><script id="poptabdata" type="text/html">${JSON.stringify(data)}</script></html>`

const CHORD_PAGE = page({
  poptype: '0',
  subject: '尘星',
  author: '猫橙密语',
  forumname: '夏日入侵企画',
  txt: '{meta: 原调: 1=A}\n{meta: 选调: 1=G}\n{meta: Capo=2}\n{comment: 主歌}\n[G]彗星',
})

test('parseJitasheTabId accepts tab and thread URLs on the site', () => {
  assert.equal(parseJitasheTabId('https://www.jitashe.org/tab/1000001/'), '1000001')
  assert.equal(parseJitasheTabId('https://www.jitashe.org/thread/1000001/'), '1000001')
  assert.equal(parseJitasheTabId('https://m.jitashe.org/tab/1000001'), '1000001')
})

test('parseJitasheTabId rejects other pages and look-alike hosts', () => {
  assert.equal(parseJitasheTabId('https://www.jitashe.org/search/tab/尘星/'), null)
  assert.equal(parseJitasheTabId('https://jitashe.org.evil.com/tab/1/'), null)
  assert.equal(parseJitasheTabId('not a url'), null)
})

test('jitasheTabUrl gives the canonical page', () => {
  assert.equal(jitasheTabUrl('1000001'), 'https://www.jitashe.org/tab/1000001/')
})

test('toJitasheChordSheet builds a renderable document from the page data', () => {
  const sheet = toJitasheChordSheet(CHORD_PAGE, 'https://www.jitashe.org/tab/1000001/')
  assert.equal(sheet.title, '尘星')
  assert.equal(sheet.artist, '夏日入侵企画')
  assert.equal(sheet.author, '猫橙密语')
  assert.deepEqual([sheet.originalKey, sheet.playedKey, sheet.capo], ['A', 'G', 2])
  assert.equal(sheet.sourceLabel, '吉他社')
  assert.equal(sheet.sourceUrl, 'https://www.jitashe.org/tab/1000001/')
  assert.equal(sheet.blocks.length, 2)
})

test('toJitasheChordSheet drops the English alias from the artist', () => {
  const html = page({ subject: '晴天', forumname: '周杰伦(Jay Chou)', txt: '[G]故事' })
  assert.equal(toJitasheChordSheet(html, 'u').artist, '周杰伦')
})

test('toJitasheChordSheet returns null for image, GTP and PDF pages', () => {
  assert.equal(toJitasheChordSheet('<div class="imgtab"><img src="a.png"></div>', 'u'), null)
})

test('toJitasheChordSheet returns null when the data holds no chords', () => {
  assert.equal(toJitasheChordSheet(page({ subject: 'x', txt: '只有文字\n没有和弦' }), 'u'), null)
  assert.equal(toJitasheChordSheet(page({ subject: 'x' }), 'u'), null)
})

test('toJitasheChordSheet treats broken page data as no chord sheet', () => {
  const html = '<script id="poptabdata" type="text/html">{not json</script>'
  assert.equal(toJitasheChordSheet(html, 'u'), null)
})

test('fetchJitashePage does nothing for a URL on another site', async () => {
  assert.equal(await fetchJitashePage('https://yopu.co/view/Ab12Cd34'), null)
})

test('jitasheSheetFromPage records the canonical URL for a pasted thread link', () => {
  const sheet = jitasheSheetFromPage({ html: CHORD_PAGE }, 'https://www.jitashe.org/thread/1000001/')
  assert.equal(sheet.sourceUrl, 'https://www.jitashe.org/tab/1000001/')
})

test('jitasheSheetFromPage has no sheet when there was no page', () => {
  assert.equal(jitasheSheetFromPage(null, 'https://www.jitashe.org/tab/1/'), null)
})
