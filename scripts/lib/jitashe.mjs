import { fetchPage } from './grab-core.mjs'
import { parseChordPro } from './chordpro.mjs'

// ============================================================
// jitashe.mjs — 吉他社's online chord sheets.
//
// Most tabs on the site are images, GTP or PDF, and the image scraper
// handles those. A 和弦谱 page has no sheet image at all — the only
// picture on it is the album cover, which is what the scraper would
// save. The sheet itself ships as ChordPro in a data <script>, so a
// page carrying that data is typeset here instead.
// ============================================================

const HOSTS = new Set(['jitashe.org', 'www.jitashe.org', 'm.jitashe.org'])
const SHEET_PATH = /^\/(?:tab|thread)\/(\d+)\/?$/
const PAGE_DATA = /<script id="poptabdata"[^>]*>([\s\S]*?)<\/script>/
// "周杰伦(Jay Chou)" — the site appends an alias to the artist name.
const ARTIST_ALIAS = /\s*[(（][^)）]*[)）]\s*$/

/** The numeric tab id in a /tab/<id>/ or /thread/<id>/ URL, or null. */
export function parseJitasheTabId(raw) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol) || !HOSTS.has(url.hostname.toLowerCase())) return null
  return SHEET_PATH.exec(url.pathname)?.[1] ?? null
}

export function jitasheTabUrl(id) {
  return `https://www.jitashe.org/tab/${id}/`
}

function readPageData(html) {
  const json = PAGE_DATA.exec(String(html))?.[1]
  if (!json) return null
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

const clean = (value) => String(value ?? '').trim()

const hasChords = (blocks) =>
  blocks.some((block) => block.type === 'line' && block.segments.some((s) => s.chord))

/**
 * Page HTML → the renderer's document, or null when the page is not an
 * online chord sheet (the caller falls back to scraping images).
 */
export function toJitasheChordSheet(html, sourceUrl) {
  const data = readPageData(html)
  if (typeof data?.txt !== 'string') return null
  const { originalKey, playedKey, capo, blocks } = parseChordPro(data.txt)
  if (!hasChords(blocks)) return null
  return {
    title: clean(data.subject),
    artist: clean(data.forumname).replace(ARTIST_ALIAS, ''),
    subtitle: '',
    author: clean(data.author),
    originalKey,
    playedKey,
    capo,
    bpm: null,
    timeSignature: '',
    instrument: 'guitar',
    sourceLabel: '吉他社',
    sourceUrl,
    blocks,
  }
}

/**
 * Fetch a tab page, or null for a URL on another site. The caller hands
 * the same page to the image scraper when it isn't a chord sheet, so
 * either way the site sees one request.
 */
export async function fetchJitashePage(url, { dispatcher, signal } = {}) {
  return parseJitasheTabId(url) ? fetchPage(url, dispatcher, { signal }) : null
}

/** A fetched page's chord sheet, or null if it has none. */
export function jitasheSheetFromPage(page, url) {
  const id = parseJitasheTabId(url)
  return page && id ? toJitasheChordSheet(page.html, jitasheTabUrl(id)) : null
}
