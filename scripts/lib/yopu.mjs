import zlib from 'node:zlib'
import { fetchBytes } from './grab-core.mjs'
import { YOPU_LOGIN_HINT, readYopuCookie, renewYopuSession } from './yopu-auth.mjs'
import { latestConstants, refreshApiVersion, resolveConstants } from './yopu-bundle.mjs'

// ============================================================
// yopu.mjs — 有谱么 (yopu.co) as a *structured* source.
//
// Every other source in this repo is scraped for sheet IMAGES. yopu
// has none: a sheet there is data — chords anchored into positions in
// the lyric text — which is strictly better for us. We fetch the data
// and render our own pages, so an import comes out as 2–3 clean,
// consistently-typeset pages with the chords sitting exactly over the
// syllable they change on, instead of somebody's photographed scan.
//
// Wire format (v4, reverse-engineered from the site's own viewer bundle):
//   Every API path is requested as /z/<encoded path>; the plain /api/
//   form answers 404. All calls need a logged-in session (401 without
//   one) and a same-site Referer.
//   GET /view/<code> → HTML whose data-model holds a page token (`st`).
//   GET /api/sheet?code=<code>&instrument=<i>&screen=2&t=<token>&v=<version>
//   → a byte-shuffled frame: [u32le length][brotli JSON][optional score].
//     Without a valid token the server sends a truncated trailer.
//   GET /api/search/sheets?q=<q>&page=0&instrument=<i>&v=<version>
//   → the same frame as the sheet API (v3 answered XORed JSON text).
//   A stale `v` is answered with HTTP 426 (Upgrade Required); the
//   viewer bundle's own constant is the source of truth.
//   The token key and `v` rotate with site releases, so they are read
//   from the live bundle at request time (yopu-bundle.mjs), not pinned.
//
// The obfuscation is not a lock — the site ships the inverse to every
// visitor. Access control is the login, which is the user's own.
// ============================================================

const HOST_SUFFIXES = ['yopu.co', 'yoopu.me']

// The site renders these; a `piano` / `jian` (简谱) sheet has chord
// data we can't lay out as a guitar chord/lyric page.
export const INSTRUMENTS = ['guitar', 'ukulele']

// Chord/lyric sheets are `xhe` (the site's own editor format). `gp`
// (GuitarPro) and `jcx` sheets answer the same API with no `content`
// at all — importable only as whatever the site renders, which we
// can't reach. Detected and reported rather than silently blanked.
export const SUPPORTED_FORMAT = 'xhe'

// Two or three requests: the page for its token, the bundle (first
// time per site release only), then the sheet.
const SHEET_TIMEOUT_MS = 20000

// ------------------------------------------------------------
// URLs
// ------------------------------------------------------------

/** The sheet code in a /view/<code> URL, or null if it isn't one. */
export function parseYopuUrl(raw) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol)) return null
  const host = url.hostname.toLowerCase()
  if (!HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return null
  const match = /^\/view\/([A-Za-z0-9_-]{4,32})\/?$/.exec(url.pathname)
  return match ? match[1] : null
}

export function isYopuUrl(raw) {
  return parseYopuUrl(raw) !== null
}

export function yopuViewUrl(code) {
  return `https://yopu.co/view/${encodeURIComponent(code)}`
}

/**
 * The instrument named in a /view/<code>#instrument=guitar hash.
 *
 * The site keeps the reader's instrument choice in the fragment, so a
 * pasted URL often carries "how I was looking at it" — worth honouring
 * (a ukulele-typed sheet read on guitar is a normal thing there).
 */
export function parseYopuInstrument(raw) {
  const hash = String(raw ?? '').split('#')[1]
  if (!hash) return null
  for (const part of hash.split('&')) {
    const [key, value] = part.split('=')
    if (key === 'instrument' && INSTRUMENTS.includes(value)) return value
  }
  return null
}

// ------------------------------------------------------------
// Payload deobfuscation
//
// The site's PRNG: x ← (601·x + 11) mod 65536, seeded with the payload
// length. Encoding walks i = n-1 … 1 swapping byte i with byte
// floor(value·(i+1)); decoding fast-forwards the generator to the end
// (skip) and walks it backwards, undoing the swaps in reverse order.
// ------------------------------------------------------------

const MODULUS = 65536
const MULTIPLIER = 601

const mod = (value, m) => {
  const rem = value % m
  return rem < 0 ? rem + m : rem
}

// (base^exponent) mod m by squaring — `skip` needs it to jump the
// generator n steps without running n iterations.
const powMod = (base, exponent, m) => {
  let result = 1
  let factor = mod(base, m)
  let remaining = exponent
  while (remaining > 0) {
    if (mod(remaining, 2) === 1) result = mod(result * factor, m)
    remaining = Math.floor(remaining / 2)
    factor = mod(factor * factor, m)
  }
  return result
}

class ShuffleRandom {
  constructor(seed = 1) {
    this.x = mod(seed, MODULUS)
  }

  get value() {
    return this.x / MODULUS
  }

  prev() {
    // Inverse of x ← 601x + 11 (mod 65536): 601⁻¹ ≡ 9705.
    this.x = mod(9705 * (this.x - 11), MODULUS)
  }

  next() {
    this.x = mod(MULTIPLIER * this.x + 11, MODULUS)
  }

  skip(steps) {
    const offset = ((powMod(MULTIPLIER, steps, MULTIPLIER * MODULUS - MODULUS) - 1) / 600) * 11
    this.x = mod(offset + powMod(MULTIPLIER, steps, MODULUS) * this.x, MODULUS)
  }
}

/** Undo the byte shuffle, in place. */
export function unshuffleBytes(bytes) {
  const length = bytes.length
  const random = new ShuffleRandom(length)
  random.skip(length)
  for (let i = 1; i < length; i += 1) {
    random.prev()
    const j = Math.floor(random.value * (i + 1))
    const swap = bytes[i]
    bytes[i] = bytes[j]
    bytes[j] = swap
  }
  return bytes
}

function shuffleBytes(bytes) {
  const random = new ShuffleRandom(bytes.length)
  for (let i = bytes.length - 1; i > 0; i -= 1) {
    random.next()
    const j = Math.floor(random.value * (i + 1))
    const swap = bytes[i]
    bytes[i] = bytes[j]
    bytes[j] = swap
  }
  return bytes
}

// The token key and API version rotate with site releases and are read
// off the live viewer bundle (yopu-bundle.mjs). The path key is a
// single character that has never moved; if it ever does, every call
// answers 404 and the error says so.
const PATH_KEY = '\\'
const PAGE_MODEL_XOR = 171
const FRAME_LENGTH_BYTES = 4

// Keyed XOR → shuffle → base64url: the site's URL and token encoding.
function obfuscate(text, key) {
  const bytes = Uint8Array.from(Buffer.from(text, 'latin1'))
  const keyBytes = Buffer.from(key, 'latin1')
  for (let i = 0; i < bytes.length; i += 1) bytes[i] ^= keyBytes[i % keyBytes.length]
  return Buffer.from(shuffleBytes(bytes)).toString('base64url')
}

/** The /z/ segment for an API path. The path must already be URL-encoded. */
export function encodeApiPath(apiPath) {
  return obfuscate(apiPath, PATH_KEY)
}

/** The sheet API's `t` parameter, derived from the page token. */
export function sheetTokenParam(pageToken, tokenKey = latestConstants().tokenKey) {
  return obfuscate(pageToken, tokenKey)
}

/** The object the page ships in its #c element's data-model attribute. */
export function readPageModel(html) {
  const encoded = /data-model="([^"]+)"/.exec(String(html))?.[1]
  try {
    const chars = decodeURIComponent(encoded)
    const bytes = Uint8Array.from(chars, (c) => c.charCodeAt(0) ^ PAGE_MODEL_XOR)
    return JSON.parse(Buffer.from(unshuffleBytes(bytes)).toString('utf-8'))
  } catch {
    throw new Error('有谱么页面无法解析（站点格式可能已变）')
  }
}

/**
 * Raw response bytes → the JSON object inside the frame.
 *
 * Both binary APIs (sheet and, since v4, search) answer in this frame.
 */
export function decodeFramePayload(buffer) {
  const bytes = Uint8Array.from(buffer)
  unshuffleBytes(bytes)
  let json
  try {
    const frame = Buffer.from(bytes)
    const end = FRAME_LENGTH_BYTES + frame.readUInt32LE(0)
    if (end > frame.length) throw new RangeError('frame length exceeds payload')
    json = zlib.brotliDecompressSync(frame.subarray(FRAME_LENGTH_BYTES, end)).toString('utf-8')
  } catch {
    throw new Error('有谱么返回的数据无法解开（站点格式可能已变）')
  }
  try {
    return JSON.parse(json)
  } catch {
    throw new Error('有谱么返回的数据不是合法 JSON（站点格式可能已变）')
  }
}

// ------------------------------------------------------------
// Network
// ------------------------------------------------------------

const SITE_ORIGIN = 'https://yopu.co'
const CDN_HOST = 'cdn.yopu.co'

// The session cookie must never follow a redirect off the site.
const isSiteUrl = (url) => new URL(url).hostname === 'yopu.co'
const isCdnUrl = (url) => new URL(url).hostname === CDN_HOST

// What each failure actually means. Before, every one of these surfaced
// as "登录可能已失效", which sent the user off to re-login when the real
// cause was a rotated key — and the login was fine all along.
export const YOPU_STALE_VERSION =
  '有谱么接口版本又升级了，自动适配没跟上（登录本身正常）：需要更新 tabstand 代码'
export const YOPU_STALE_KEY =
  '有谱么只返回了试看版：登录正常，但站点更新了加密参数、自动适配没跟上，需要更新 tabstand 代码'

async function fetchWithSession(url, { referer, accept = '*/*', dispatcher, signal }) {
  const cookie = readYopuCookie()
  let response
  try {
    response = await fetchBytes(url, dispatcher, {
      headers: { Cookie: cookie, Accept: accept, ...(referer ? { Referer: referer } : {}) },
      signal,
      allowHost: isSiteUrl,
    })
  } catch (error) {
    const message = error?.message ?? ''
    if (/HTTP 401/.test(message)) throw new Error(YOPU_LOGIN_HINT)
    if (/HTTP 426/.test(message)) throw new Error(YOPU_STALE_VERSION)
    throw error
  }
  renewYopuSession(response.setCookies)
  return response
}

// Bundles are public static files: no cookie goes to the CDN.
async function fetchBundleText(url, { dispatcher, signal }) {
  const { buffer } = await fetchBytes(url, dispatcher, { signal, allowHost: isCdnUrl })
  return buffer.toString('utf-8')
}

const apiUrl = (apiPath) => `${SITE_ORIGIN}/z/${encodeApiPath(apiPath)}`

// The page hands out the token the sheet API wants, says whether the
// session is still logged in, and names the bundle whose constants the
// token must be encoded with.
async function fetchViewPage(code, options) {
  const { buffer } = await fetchWithSession(yopuViewUrl(code), {
    ...options,
    accept: 'text/html',
  })
  const html = buffer.toString('utf-8')
  const model = readPageModel(html)
  if (!model.user) throw new Error(YOPU_LOGIN_HINT)
  if (typeof model.st !== 'string' || !model.st) {
    throw new Error('有谱么页面没有令牌（站点格式可能已变）')
  }
  const constants = await resolveConstants(html, (url) => fetchBundleText(url, options))
  return { token: model.st, constants }
}

/**
 * Refuse anything short of the whole song.
 *
 * A trailer decodes and renders perfectly, so without this check an
 * import would quietly save the first half of a sheet. It is only
 * reached after the page confirmed a logged-in user, and a chord sheet
 * (xhe) is served whole to any logged-in user — so a trailer here
 * means the token was encoded with the wrong key, not a lapsed login.
 * Other formats are left to toLyricSheet, whose message is the useful
 * one for them.
 */
export function assertFullSheet(sheet) {
  if (sheet?.quotaExceeded) throw new Error('有谱么的查看额度已用完，稍后再试')
  if (sheet?.format && sheet.format !== SUPPORTED_FORMAT) return sheet
  if (sheet?.trailerBarNum && !(sheet.trailerBarNum >= sheet.totalBarNum)) {
    throw new Error(YOPU_STALE_KEY)
  }
  return sheet
}

export async function fetchYopuSheet(code, { instrument = 'guitar', dispatcher, signal } = {}) {
  const chosen = INSTRUMENTS.includes(instrument) ? instrument : 'guitar'
  const options = { dispatcher, signal: signal ?? AbortSignal.timeout(SHEET_TIMEOUT_MS) }
  const { token, constants } = await fetchViewPage(code, options)
  const apiPath =
    `/api/sheet?code=${encodeURIComponent(code)}` +
    `&instrument=${chosen}&screen=2` +
    `&t=${sheetTokenParam(token, constants.tokenKey)}&v=${constants.apiVersion}`
  const { buffer } = await fetchWithSession(apiUrl(apiPath), {
    ...options,
    referer: yopuViewUrl(code),
  })
  return assertFullSheet(decodeFramePayload(buffer))
}

/**
 * A search result entry → the sheets it offers.
 *
 * The API answers in two shapes and mixes them in one list: a song
 * with several uploads arrives GROUPED (`sheets: [...]`), a song with
 * one arrives FLAT (the sheet's own fields on the entry). Reading only
 * the grouped shape silently drops every single-upload song — which is
 * most of the long tail, and was exactly how the sheet that prompted
 * this source went missing from its own search.
 */
const entrySheets = (entry) =>
  Array.isArray(entry?.sheets) && entry.sheets.length > 0
    ? entry.sheets
    : entry?.id
      ? [entry]
      : []

/**
 * Search payload → one row per importable sheet.
 *
 * Formats we can't render are dropped rather than offered as an import
 * that fails on click, and a song contributes at most `perSong` rows so
 * one popular title can't crowd out the rest of the list.
 */
export function flattenSearchResults(payload, { perSong = 2, limit = 12 } = {}) {
  const rows = []
  for (const entry of payload?.results ?? []) {
    let kept = 0
    for (const sheet of entrySheets(entry)) {
      if (kept >= perSong || rows.length >= limit) break
      if (sheet.format !== SUPPORTED_FORMAT) continue
      if (!INSTRUMENTS.includes(sheet.type)) continue
      if (!sheet.id) continue
      kept += 1
      rows.push({
        pageUrl: yopuViewUrl(sheet.id),
        // The list has no cover image — yopu sheets are typeset live,
        // there is nothing to link to. The UI's on-demand 预览 button
        // renders page 1 instead.
        thumbnail: null,
        title: `${entry.title ?? ''}${entry.artist ? ` - ${entry.artist}` : ''}`.trim(),
        song: entry.title ?? '',
        artist: entry.artist ?? '',
        // Straight from the API, not guessed off a page title.
        confidence: 1,
      })
    }
    if (rows.length >= limit) break
  }
  return rows
}

const searchPath = (query, version) =>
  `/api/search/sheets?q=${encodeURIComponent(query)}&page=0&instrument=guitar&v=${version}`

// A 426 means `v` moved on. Search has no page of its own to read the
// bundle from, so it asks the explore page — the one whose search box
// the site itself serves — and retries once with what that bundle says.
async function refreshVersionFromExplore(options) {
  const { buffer } = await fetchWithSession(`${SITE_ORIGIN}/explore`, {
    ...options,
    accept: 'text/html',
  })
  return refreshApiVersion(buffer.toString('utf-8'), (url) => fetchBundleText(url, options))
}

/** Search yopu, flattened to one row per importable sheet. */
export async function searchYopu(query, { dispatcher, signal, perSong = 2, limit = 12 } = {}) {
  const options = { dispatcher, signal }
  const search = (version) =>
    fetchWithSession(apiUrl(searchPath(query, version)), {
      ...options,
      referer: `${SITE_ORIGIN}/explore`,
    })

  // Search shares `v` with the sheet API: start from whatever a sheet
  // fetch (or the last refresh) saw.
  const tried = latestConstants().apiVersion
  let response
  try {
    response = await search(tried)
  } catch (error) {
    if (error?.message !== YOPU_STALE_VERSION) throw error
    const fresh = await refreshVersionFromExplore(options)
    if (!fresh || fresh === tried) throw error
    response = await search(fresh)
  }
  return flattenSearchResults(decodeFramePayload(response.buffer), { perSong, limit })
}

// ------------------------------------------------------------
// Sheet content → chord/lyric document
//
// The content is a flat stream of typed items, the way the site's
// editor stores a document:
//   HEADLINE      section label ("主歌" / "副歌"), owns its own line
//   TEXT          a run of lyric text
//   CHORD_ANCHOR  a chord, plus the ONE character it sits above
//   LINE_BREAK    end of line
//   RHYTHM        a strum/fingerpick pattern
//   TAB           an ASCII tab block (intro riffs, mostly)
// ------------------------------------------------------------

const ITEM = {
  headline: 'HEADLINE',
  text: 'TEXT',
  chord: 'CHORD_ANCHOR',
  lineBreak: 'LINE_BREAK',
  rhythm: 'RHYTHM',
  tab: 'TAB',
}

// A chord may carry a voicing suffix ("C@x32010") that only matters to
// the site's fingering diagrams; the printed name is the part before it.
const chordName = (raw) => String(raw ?? '').replace(/@.*$/, '').trim()

/**
 * Flatten the item stream into blocks the renderer can lay out.
 *
 * Segments are the unit of chord↔lyric correspondence: each one is a
 * chord (or none, for the text before the first chord of a line) plus
 * the text that belongs UNDER it, so the renderer can place both at
 * the same x without re-deriving anything.
 */
export function parseItemList(content) {
  let items
  try {
    items = JSON.parse(typeof content === 'string' ? content : '{}').itemList
  } catch {
    items = null
  }
  if (!Array.isArray(items)) return []

  const blocks = []
  let segments = []

  const pushText = (text) => {
    if (!text) return
    if (segments.length === 0) segments.push({ chord: null, text: '' })
    segments[segments.length - 1].text += text
  }

  const flushLine = () => {
    // Drop trailing whitespace-only tails so a line's width is its ink,
    // not the editor's padding.
    while (segments.length > 0) {
      const last = segments[segments.length - 1]
      if (last.chord === null && last.text.trim() === '') segments.pop()
      else break
    }
    if (segments.length === 0) {
      blocks.push({ type: 'blank' })
    } else {
      blocks.push({ type: 'line', segments })
    }
    segments = []
  }

  for (const item of items) {
    switch (item?.type) {
      case ITEM.headline:
        // A headline is a block element in the site's own renderer, so
        // it ends whatever line was open and stands on its own.
        if (segments.length > 0) flushLine()
        blocks.push({ type: 'section', label: String(item.value ?? '').trim() })
        break
      case ITEM.text:
        pushText(String(item.value ?? ''))
        break
      case ITEM.chord: {
        const chord = chordName(item.attributes?.chord)
        if (!chord) {
          pushText(String(item.value ?? ''))
          break
        }
        segments.push({ chord, text: String(item.value ?? '') })
        break
      }
      case ITEM.rhythm: {
        if (segments.length > 0) flushLine()
        const pattern = String(item.attributes?.rhythm ?? '').trim()
        // Most sheets put the pattern under a 「节奏型」 heading of their
        // own; labelling it again would print the word twice.
        const previous = blocks[blocks.length - 1]
        const labelled =
          previous?.type === 'section' && /节奏|扫弦|分解|指法/.test(previous.label ?? '')
        if (pattern) blocks.push({ type: 'rhythm', pattern, labelled })
        break
      }
      case ITEM.tab: {
        if (segments.length > 0) flushLine()
        const lines = normalizeTab(item.attributes?.tab)
        if (lines.length > 0) blocks.push({ type: 'tab', lines })
        break
      }
      case ITEM.lineBreak:
        flushLine()
        break
      default:
        break
    }
  }
  if (segments.length > 0) flushLine()

  return trimBlanks(blocks)
}

/**
 * ASCII tab, ready to print in a monospace column.
 *
 * `@` marks a chord name on the tab's header line and `%` opens its
 * beat row. Dropping either outright would shift that line one column
 * left of the strings it belongs over, so both become a space and the
 * columns hold.
 */
function normalizeTab(raw) {
  return String(raw ?? '')
    .split('\n')
    .map((line) => line.replace(/@/g, ' ').replace(/^%/, ' ').replace(/\s+$/, ''))
    .filter((line, index, all) => line.trim() !== '' || (index > 0 && index < all.length - 1))
}

// Leading/trailing/repeated blank blocks are the editor's spacing, not
// the song's — they'd cost a page over a whole sheet.
function trimBlanks(blocks) {
  const out = []
  for (const block of blocks) {
    if (block.type !== 'blank') {
      out.push(block)
      continue
    }
    const previous = out[out.length - 1]
    if (!previous || previous.type === 'blank' || previous.type === 'section') continue
    out.push(block)
  }
  while (out.length > 0 && out[out.length - 1].type === 'blank') out.pop()
  return out
}

// ------------------------------------------------------------
// The sheet's own chord fingerings
//
// An uploader can define fingerings for the chords they use, and the
// site draws those over its built-in library. They are the sheet's
// word on how THIS arrangement is played — and often the only shape
// there is for a name a library won't know (an uploader's "AM7").
//
// Wire format, from the viewer bundle: `NAME=BASE;s1,s2,s3,s4,s5,s6`,
// strings low → high. BASE is the fret the grid starts on (min 1);
// each string is `n` or `n(finger)`, relative to BASE: 0 is open,
// anything non-numeric is muted, and n > 0 sounds at n + BASE − 1.
// ------------------------------------------------------------

const GUITAR_STRINGS = 6
const DEFINITION_RE = /^([^=]+)=(\d+);(.+)$/
const STRING_RE = /^(\d+)(?:\((\w+)\))?$/

// Fingers 1–4 and T(humb) are labels a player reads; anything else the
// editor allows is dropped rather than printed as noise.
const fingerLabel = (raw) => (/^[1-4]$/.test(raw ?? '') ? Number(raw) : raw === 'T' ? 'T' : 0)

/** One definition string → { name, shape } | null. */
export function parseChordDefinition(raw) {
  const match = DEFINITION_RE.exec(String(raw ?? '').trim())
  if (!match) return null
  const name = chordName(match[1])
  const offset = Math.max(Number(match[2]), 1) - 1
  const strings = match[3].split(',').map((s) => s.trim())
  if (!name || strings.length !== GUITAR_STRINGS) return null

  const frets = []
  const fingers = []
  for (const string of strings) {
    const fretted = STRING_RE.exec(string)
    if (!fretted) {
      frets.push(null)
      fingers.push(0)
      continue
    }
    const fret = Number(fretted[1])
    frets.push(fret > 0 ? fret + offset : 0)
    fingers.push(fret > 0 ? fingerLabel(fretted[2]) : 0)
  }
  // All-muted is an empty grid, not a chord.
  if (frets.every((fret) => fret === null)) return null
  return { name, shape: { frets, fingers } }
}

/**
 * The sheet's definitions as { [chord name]: shape }. Guitar only: a
 * six-string definition is meaningless on a ukulele sheet and the
 * renderer draws no strip for one anyway. The first definition of a
 * name wins, as on the site.
 */
export function parseChordDefinitions(definitions) {
  const shapes = {}
  for (const raw of Array.isArray(definitions) ? definitions : []) {
    const parsed = parseChordDefinition(raw)
    if (parsed && !(parsed.name in shapes)) shapes[parsed.name] = parsed.shape
  }
  return shapes
}

/**
 * The API's sheet object → the renderer's document.
 *
 * Nothing is invented here: a field the sheet doesn't carry stays
 * empty and simply isn't printed in the header.
 */
export function toLyricSheet(raw, { sourceUrl = '', instrument = 'guitar' } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('有谱么没有返回曲谱数据')
  if (raw.format && raw.format !== SUPPORTED_FORMAT) {
    throw new Error(
      `这份是 ${String(raw.format).toUpperCase()} 曲谱（不是和弦弹唱谱），` +
        '本工具只能导入和弦谱；换一份 xhe 谱或用「传图片」'
    )
  }

  const blocks = parseItemList(raw.content)
  if (blocks.length === 0) throw new Error('这份曲谱没有可导入的和弦/歌词内容')

  return {
    title: String(raw.title ?? '').trim(),
    artist: String(raw.artist ?? '').trim(),
    subtitle: String(raw.subtitle ?? '').trim(),
    // The uploader's name — printed as attribution, since the whole
    // page is their transcription.
    author: String(raw.author ?? raw.owner?.displayName ?? '').trim(),
    originalKey: String(raw.key ?? '').trim(),
    playedKey: String(raw.keyUse ?? '').trim(),
    capo: Number.isFinite(raw.capo) ? Number(raw.capo) : 0,
    bpm: Number.isFinite(raw.bpm) ? Number(raw.bpm) : null,
    timeSignature: String(raw.timeSignature ?? '').trim(),
    instrument,
    chordShapes: parseChordDefinitions(raw.definitions),
    sourceLabel: '有谱么',
    sourceUrl: sourceUrl || (raw.id ? yopuViewUrl(raw.id) : ''),
    blocks,
  }
}

/** One call: URL → document ready to render. */
export async function fetchYopuLyricSheet(url, { dispatcher, signal } = {}) {
  const code = parseYopuUrl(url)
  if (!code) throw new Error('不是有谱么的曲谱网址（应形如 https://yopu.co/view/<码>）')
  const instrument = parseYopuInstrument(url) ?? 'guitar'
  const raw = await fetchYopuSheet(code, { instrument, dispatcher, signal })
  return toLyricSheet(raw, { sourceUrl: yopuViewUrl(code), instrument })
}
