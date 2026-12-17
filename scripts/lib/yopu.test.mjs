import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import {
  assertFullSheet,
  decodeFramePayload,
  encodeApiPath,
  flattenSearchResults,
  parseChordDefinition,
  parseChordDefinitions,
  parseItemList,
  parseYopuInstrument,
  parseYopuUrl,
  readPageModel,
  sheetTokenParam,
  toLyricSheet,
  unshuffleBytes,
  YOPU_STALE_KEY,
} from './yopu.mjs'

// ============================================================
// yopu.test.mjs — node --test
//
// Two things are worth locking down here. First the wire format: the
// byte shuffle is ported arithmetic, and arithmetic ported wrong
// decodes to garbage that looks like "the site changed" — so the tests
// re-implement the ENCODER and prove the decoder inverts it. Second
// the item stream → blocks mapping, which is where chord↔lyric
// correspondence is actually established; if a chord lands on the
// wrong segment nothing downstream can notice.
// ============================================================

// ------------------------------------------------------------
// The site's encoder, written from its own viewer bundle. Present
// only as the thing unshuffleBytes has to undo.
// ------------------------------------------------------------
const mod = (value, m) => ((value % m) + m) % m

class Encoder {
  constructor(seed) {
    this.x = mod(seed, 65536)
  }

  get value() {
    return this.x / 65536
  }

  next() {
    this.x = mod(601 * this.x + 11, 65536)
  }
}

function shuffleBytes(bytes) {
  const random = new Encoder(bytes.length)
  for (let i = bytes.length - 1; i > 0; i -= 1) {
    random.next()
    const j = Math.floor(random.value * (i + 1))
    const swap = bytes[i]
    bytes[i] = bytes[j]
    bytes[j] = swap
  }
  return bytes
}

test('parseYopuUrl accepts the sheet URLs the site hands out', () => {
  assert.equal(parseYopuUrl('https://yopu.co/view/Ab12Cd34'), 'Ab12Cd34')
  assert.equal(parseYopuUrl('https://yopu.co/view/Ab12Cd34#instrument=guitar'), 'Ab12Cd34')
  assert.equal(parseYopuUrl('https://yopu.co/view/Ab12Cd34/'), 'Ab12Cd34')
  assert.equal(parseYopuUrl('https://www.yoopu.me/view/abcd1234'), 'abcd1234')
})

test('parseYopuUrl rejects anything that is not a sheet page', () => {
  assert.equal(parseYopuUrl('https://yopu.co/explore#q=南北'), null)
  assert.equal(parseYopuUrl('https://yopu.co/view/'), null)
  // A look-alike host must not be treated as yopu — the import path
  // sends a Referer and trusts the response shape.
  assert.equal(parseYopuUrl('https://yopu.co.evil.com/view/Ab12Cd34'), null)
  assert.equal(parseYopuUrl('file:///view/Ab12Cd34'), null)
  assert.equal(parseYopuUrl('not a url'), null)
})

test('parseYopuInstrument reads the viewer hash, ignoring unknown values', () => {
  assert.equal(parseYopuInstrument('https://yopu.co/view/x#instrument=guitar'), 'guitar')
  assert.equal(parseYopuInstrument('https://yopu.co/view/x#dark=true&instrument=ukulele'), 'ukulele')
  assert.equal(parseYopuInstrument('https://yopu.co/view/x#instrument=piano'), null)
  assert.equal(parseYopuInstrument('https://yopu.co/view/x'), null)
})

test('unshuffleBytes inverts the site shuffle', () => {
  for (const length of [1, 2, 17, 256, 1601]) {
    const original = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) % 256)
    const scrambled = shuffleBytes(Uint8Array.from(original))
    if (length > 2) assert.notDeepEqual(Array.from(scrambled), Array.from(original))
    assert.deepEqual(Array.from(unshuffleBytes(scrambled)), Array.from(original))
  }
})

// A v3 payload is [u32le length][brotli JSON][optional brotli score],
// and the whole frame is byte-shuffled.
function framedPayload(sheet, trailing = Buffer.alloc(0)) {
  const json = zlib.brotliCompressSync(Buffer.from(JSON.stringify(sheet), 'utf-8'))
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32LE(json.length)
  return Buffer.from(shuffleBytes(Uint8Array.from(Buffer.concat([prefix, json, trailing]))))
}

test('decodeFramePayload reads the length-prefixed frame', () => {
  const sheet = { title: '南北', artist: '鹿先森乐队', content: '{"itemList":[]}' }
  assert.deepEqual(decodeFramePayload(framedPayload(sheet)), sheet)
})

test('decodeFramePayload ignores the score blob after the sheet', () => {
  const sheet = { title: '南北', content: '{"itemList":[]}' }
  assert.deepEqual(decodeFramePayload(framedPayload(sheet, Buffer.from([9, 9, 9]))), sheet)
})

test('decodeFramePayload reports a format change instead of throwing raw', () => {
  assert.throws(() => decodeFramePayload(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])), /站点格式可能已变/)
  assert.throws(() => decodeFramePayload(Buffer.from([1, 2])), /站点格式可能已变/)
})

// ------------------------------------------------------------
// Encoded API paths, page model, text responses
// ------------------------------------------------------------

test('encodeApiPath reproduces a URL captured from the site itself', () => {
  assert.equal(
    encodeApiPath('/report/load?ready=69&source=200'),
    'PTAoLmFzc2EzPykzamUlODluPWNsOC4vOS5sLC56OTM'
  )
})

test('readPageModel decodes the data-model the page ships', () => {
  const model = { user: { name: '小红' }, synd: {}, referrer: {}, st: 'session-token' }
  const bytes = shuffleBytes(Uint8Array.from(Buffer.from(JSON.stringify(model), 'utf-8')))
  const chars = Array.from(bytes, (b) => String.fromCharCode(b ^ 171)).join('')
  const html = `<div id="c" style='display: none' data-model="${encodeURIComponent(chars)}"></div>`
  assert.deepEqual(readPageModel(html), model)
})

test('readPageModel reports a page without a model as a format change', () => {
  assert.throws(() => readPageModel('<html></html>'), /站点格式可能已变/)
})

test('sheetTokenParam is deterministic and URL-safe', () => {
  const token = sheetTokenParam('session-token')
  assert.equal(token, sheetTokenParam('session-token'))
  assert.match(token, /^[A-Za-z0-9_-]+$/)
  assert.notEqual(token, sheetTokenParam('other-token'))
})

test('decodeFramePayload also decodes a v4 search response', () => {
  const payload = { totalResultNum: 1, results: [{ title: '尘星', sheets: [] }] }
  assert.deepEqual(decodeFramePayload(framedPayload(payload)), payload)
})

test('assertFullSheet refuses a trailer rather than saving half a song', () => {
  assert.throws(() => assertFullSheet({ trailerBarNum: 14, totalBarNum: 22 }), /试看版/)
  assert.throws(() => assertFullSheet({ trailerBarNum: 14 }), /试看版/)
})

test('assertFullSheet blames the key, not the login, for a trailer', () => {
  // Reached only after the page confirmed a logged-in user: sending the
  // user off to re-login here was the old, wrong diagnosis.
  assert.throws(
    () => assertFullSheet({ format: 'xhe', trailerBarNum: 14, totalBarNum: 22 }),
    (error) => error.message === YOPU_STALE_KEY && !/yopu:login/.test(error.message)
  )
})

test('assertFullSheet leaves non-chord formats to the format check', () => {
  const sheet = { format: 'gp', trailerBarNum: 4, totalBarNum: 60 }
  assert.equal(assertFullSheet(sheet), sheet)
})

test('sheetTokenParam encodes with the key it is given', () => {
  assert.notEqual(sheetTokenParam('tok', 'AlphaKey_1234'), sheetTokenParam('tok', 'BravoKey_5678'))
})

test('assertFullSheet explains a used-up quota', () => {
  assert.throws(() => assertFullSheet({ quotaExceeded: true }), /额度/)
})

test('assertFullSheet passes a complete sheet through', () => {
  const sheet = { title: '尘星', content: '{}' }
  assert.equal(assertFullSheet(sheet), sheet)
  const whole = { trailerBarNum: 22, totalBarNum: 22 }
  assert.equal(assertFullSheet(whole), whole)
})

// ------------------------------------------------------------
// Item stream → blocks
// ------------------------------------------------------------

const content = (items) => JSON.stringify({ itemList: items })
const chordAnchor = (chord, value = '') => ({
  type: 'CHORD_ANCHOR',
  value,
  attributes: { chord },
})

test('a chord anchor owns the character under it, text before it stands alone', () => {
  const blocks = parseItemList(
    content([
      { type: 'TEXT', value: '好累 ' },
      chordAnchor('C', '可'),
      { type: 'TEXT', value: '思绪' },
      chordAnchor('G', '还'),
      { type: 'TEXT', value: '在纷飞' },
      { type: 'LINE_BREAK' },
    ])
  )
  assert.deepEqual(blocks, [
    {
      type: 'line',
      segments: [
        { chord: null, text: '好累 ' },
        { chord: 'C', text: '可思绪' },
        { chord: 'G', text: '还在纷飞' },
      ],
    },
  ])
})

test('a headline closes the open line and stands on its own', () => {
  const blocks = parseItemList(
    content([
      { type: 'TEXT', value: '尾巴' },
      { type: 'HEADLINE', value: '副歌' },
      chordAnchor('F', '我'),
      { type: 'LINE_BREAK' },
    ])
  )
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['line', 'section', 'line']
  )
  assert.equal(blocks[1].label, '副歌')
})

test('a voicing suffix is stripped from the printed chord name', () => {
  const blocks = parseItemList(content([chordAnchor('C@x32010', '我'), { type: 'LINE_BREAK' }]))
  assert.deepEqual(blocks[0].segments, [{ chord: 'C', text: '我' }])
})

test('editor spacing does not become page spacing', () => {
  const blocks = parseItemList(
    content([
      { type: 'LINE_BREAK' },
      { type: 'LINE_BREAK' },
      { type: 'HEADLINE', value: '主歌' },
      { type: 'LINE_BREAK' },
      chordAnchor('C', '我'),
      { type: 'LINE_BREAK' },
      { type: 'LINE_BREAK' },
      { type: 'LINE_BREAK' },
    ])
  )
  // Leading blanks, the blank right after a heading, and the trailing
  // run are all dropped; nothing else is.
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['section', 'line']
  )
})

test('a whitespace-only tail is not carried into the line width', () => {
  const blocks = parseItemList(
    content([chordAnchor('C', '我'), { type: 'TEXT', value: '   ' }, { type: 'LINE_BREAK' }])
  )
  assert.deepEqual(blocks[0].segments, [{ chord: 'C', text: '我   ' }])
})

test('tab markers become spaces so the columns still line up', () => {
  const blocks = parseItemList(
    content([
      {
        type: 'TAB',
        value: '',
        attributes: { tab: '@Am          @F\n|---x--------|---x--------|\n%-- -- -- --  ' },
      },
    ])
  )
  assert.deepEqual(blocks, [
    {
      type: 'tab',
      lines: [' Am           F', '|---x--------|---x--------|', ' -- -- -- --'],
    },
  ])
})

test('a rhythm under its own 节奏型 heading is not labelled twice', () => {
  const withHeading = parseItemList(
    content([
      { type: 'HEADLINE', value: '节奏型' },
      { type: 'RHYTHM', value: '', attributes: { rhythm: '(5 3) (2 3)' } },
    ])
  )
  assert.equal(withHeading[1].labelled, true)

  const bare = parseItemList(
    content([
      { type: 'HEADLINE', value: '前奏' },
      { type: 'RHYTHM', value: '', attributes: { rhythm: '(5 3) (2 3)' } },
    ])
  )
  assert.equal(bare[1].labelled, false)
})

test('unparseable content yields no blocks rather than throwing', () => {
  assert.deepEqual(parseItemList('not json'), [])
  assert.deepEqual(parseItemList(undefined), [])
  assert.deepEqual(parseItemList('{"itemList":"nope"}'), [])
})

// ------------------------------------------------------------
// Sheet object → document
// ------------------------------------------------------------

const rawSheet = (overrides = {}) => ({
  title: '南北',
  artist: '鹿先森乐队',
  author: 'Ted',
  key: 'C#',
  keyUse: 'C',
  capo: 2,
  bpm: 132,
  timeSignature: '4/4',
  format: 'xhe',
  id: 'Ab12Cd34',
  content: content([chordAnchor('C', '我'), { type: 'LINE_BREAK' }]),
  ...overrides,
})

test('toLyricSheet carries the sheet facts through untouched', () => {
  const document = toLyricSheet(rawSheet(), { sourceUrl: 'https://yopu.co/view/Ab12Cd34' })
  assert.equal(document.title, '南北')
  assert.equal(document.artist, '鹿先森乐队')
  assert.equal(document.author, 'Ted')
  assert.equal(document.originalKey, 'C#')
  assert.equal(document.playedKey, 'C')
  assert.equal(document.capo, 2)
  assert.equal(document.bpm, 132)
  assert.equal(document.sourceUrl, 'https://yopu.co/view/Ab12Cd34')
  assert.equal(document.blocks.length, 1)
})

test('a GuitarPro sheet is refused by name, not rendered blank', () => {
  assert.throws(() => toLyricSheet(rawSheet({ format: 'gp', content: undefined })), /GP/)
})

test('a sheet with no chord/lyric content is refused', () => {
  assert.throws(() => toLyricSheet(rawSheet({ content: content([]) })), /没有可导入/)
  assert.throws(() => toLyricSheet(null), /没有返回曲谱数据/)
})

// ------------------------------------------------------------
// Search payload → rows
// ------------------------------------------------------------

const sheet = (id, overrides = {}) => ({ id, type: 'guitar', format: 'xhe', ...overrides })

test('both result shapes yield rows — grouped and flat', () => {
  const rows = flattenSearchResults({
    results: [
      { title: '甲', artist: '某乐队', sheets: [sheet('aaaa1111'), sheet('bbbb2222')] },
      // A song with a single upload arrives as the sheet itself.
      { title: '乙', artist: '某人', ...sheet('cccc3333') },
    ],
  })
  assert.deepEqual(
    rows.map((r) => r.pageUrl),
    [
      'https://yopu.co/view/aaaa1111',
      'https://yopu.co/view/bbbb2222',
      'https://yopu.co/view/cccc3333',
    ]
  )
  assert.deepEqual(rows[2], {
    pageUrl: 'https://yopu.co/view/cccc3333',
    thumbnail: null,
    title: '乙 - 某人',
    song: '乙',
    artist: '某人',
    confidence: 1,
  })
})

test('formats and instruments we cannot render are never offered', () => {
  const rows = flattenSearchResults({
    results: [
      {
        title: '甲',
        artist: '某人',
        sheets: [
          sheet('gp000001', { format: 'gp' }),
          sheet('jc000002', { format: 'jcx' }),
          sheet('pi000003', { type: 'piano' }),
          sheet('uk000004', { type: 'ukulele' }),
        ],
      },
      { title: '乙', artist: '某人' }, // no id: not a sheet at all
    ],
  })
  assert.deepEqual(
    rows.map((r) => r.pageUrl),
    ['https://yopu.co/view/uk000004']
  )
})

test('one popular song cannot crowd out the list', () => {
  const rows = flattenSearchResults(
    {
      results: [
        { title: '甲', artist: '某人', sheets: Array.from({ length: 9 }, (_, i) => sheet(`aaa${i}1111`)) },
        { title: '乙', artist: '某人', sheets: [sheet('bbbb2222')] },
      ],
    },
    { perSong: 2, limit: 12 }
  )
  assert.equal(rows.filter((r) => r.song === '甲').length, 2)
  assert.equal(rows.length, 3)
})

test('the row limit is honoured across songs', () => {
  const rows = flattenSearchResults(
    {
      results: Array.from({ length: 10 }, (_, i) => ({
        title: `歌${i}`,
        artist: '某人',
        ...sheet(`cccc${i}111`),
      })),
    },
    { limit: 4 }
  )
  assert.equal(rows.length, 4)
})

test('an empty or malformed payload is simply no rows', () => {
  assert.deepEqual(flattenSearchResults({}), [])
  assert.deepEqual(flattenSearchResults(null), [])
  assert.deepEqual(flattenSearchResults({ results: [null, {}] }), [])
})

// ------------------------------------------------------------
// The sheet's own chord definitions
// ------------------------------------------------------------

test('parseChordDefinition reads strings low → high with fingers', () => {
  // Verbatim from a real yopu sheet — the uploader's Am7 voicing.
  assert.deepEqual(parseChordDefinition('AM7=1;0,0,2(2),0,1(1),0'), {
    name: 'AM7',
    shape: { frets: [0, 0, 2, 0, 1, 0], fingers: [0, 0, 2, 0, 1, 0] },
  })
})

test('parseChordDefinition shifts by the base fret and mutes non-numbers', () => {
  assert.deepEqual(parseChordDefinition('Bb=6;x,1(1),3(3),3(3),3(3),1(1)').shape, {
    frets: [null, 6, 8, 8, 8, 6],
    fingers: [0, 1, 3, 3, 3, 1],
  })
})

test('parseChordDefinition refuses what it cannot draw honestly', () => {
  assert.equal(parseChordDefinition('C=1;0,2(2),3(3),0'), null) // ukulele
  assert.equal(parseChordDefinition('N.C.=1;x,x,x,x,x,x'), null)
  assert.equal(parseChordDefinition('garbage'), null)
})

test('parseChordDefinitions keeps the first definition of a name', () => {
  const shapes = parseChordDefinitions(['G=1;3,2,0,0,0,3', 'G=3;1,x,x,x,x,1', 42])
  assert.deepEqual(Object.keys(shapes), ['G'])
  assert.deepEqual(shapes.G.frets, [3, 2, 0, 0, 0, 3])
})

test('toLyricSheet carries the definitions to the renderer', () => {
  const content = JSON.stringify({
    itemList: [{ type: 'CHORD_ANCHOR', value: '说', attributes: { chord: 'EM7' } }],
  })
  const sheet = toLyricSheet({
    format: 'xhe',
    content,
    definitions: ['EM7=1;0,2(2),2(3),0,3(4),0'],
  })
  assert.deepEqual(sheet.chordShapes.EM7.frets, [0, 2, 2, 0, 3, 0])
})
