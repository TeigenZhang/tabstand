// ============================================================
// search-sources.mjs — aggregate song search across tab sites
//
// Each source is fetched server-side (plain GET, SSR HTML) and
// parsed into { site, sourceId, free, title, pageUrl, thumbnail }.
// Every row is then run through parseTabTitle to attach song/artist
// candidates (for the import form's auto-prefill). Clicking a result
// feeds pageUrl into the scrape→preview→commit flow.
//
// `free` sources (jitashe, echangwang) give complete multi-page
// sheets. Paywalled sources (jitabang, dapula) only leak previews
// but jitabang has the best search, so we keep it for recall and
// let the grab step block its previews (detectPaywall in grab-core).
//
// searchAll returns { results, sources } — `sources` carries per-site
// status (ok / count / error) so the UI can say "吉他帮：超时" instead
// of a blanket "没搜到".
// ============================================================
import iconv from 'iconv-lite'
import { fetchPage } from './grab-core.mjs'
import { parseTabTitle } from './parse-title.mjs'
import { parseQuery, rankResults } from './search-rank.mjs'
import { searchYopu } from './yopu.mjs'

// GBK percent-encoding for echangwang (its search rejects UTF-8)
const gbkQuery = (q) =>
  [...iconv.encode(q, 'gbk')]
    .map((b) => '%' + b.toString(16).toUpperCase().padStart(2, '0'))
    .join('')

const stripTags = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()

const PER_SITE_LIMIT = 8

// Per-variant fetch budget. A source that doesn't answer in time is
// aborted and reported as "超时" instead of stalling the whole search
// (Promise.all waits for the slowest source).
const SEARCH_TIMEOUT_MS = 5000

// DedeCMS sites (易唱网, 绵羊乐谱) guard search with a SITE-WIDE lock —
// one lock file for every visitor — and answer a search inside the
// window with a "搜索时间间隔为N秒" notice page, which parses to zero
// rows. Fanning variants out at such a site means all but one of them
// hit the lock, so those sources get a single query, and a notice is
// waited out and retried once rather than read as "nothing found".
const lockSeconds = (html) => {
  const m = /搜索时间间隔为(\d+)秒/.exec(html)
  return m ? Number(m[1]) : 0
}
const LOCK_GRACE_MS = 300
const LOCK_WAIT_MAX_S = 10

// Absolutize a (possibly relative) URL against a site base
const abs = (base, u) => {
  try {
    return new URL(u, base).href
  } catch {
    return null
  }
}

// ------------------------------------------------------------
// Per-site parsers — each returns [{ title, pageUrl, thumbnail }]
// ------------------------------------------------------------

export function parseDapula(html) {
  const base = 'https://www.dapula.com'
  const re =
    /<a[^>]*href="(\/show\/\d+\.html)"[^>]*>\s*<img[^>]*src="([^"]+)"[^>]*alt="([^"]*)"/g
  const out = []
  for (const m of html.matchAll(re)) {
    out.push({ pageUrl: abs(base, m[1]), thumbnail: abs(base, m[2]), title: m[3] })
  }
  return out
}

export function parseJitashe(html) {
  const base = 'https://www.jitashe.org'
  const re = /<a[^>]*href="(\/tab\/\d+\/?)"[^>]*>([^<]+)<\/a>/g
  const out = []
  for (const m of html.matchAll(re)) {
    const title = m[2].trim()
    if (title) out.push({ pageUrl: abs(base, m[1]), thumbnail: null, title })
  }
  return out
}

// jitabang — WordPress, the one source that handles "歌手 歌名"
// combined queries (AND matching). Thumbnail is lazy-loaded, so
// the real URL is in data-original, not src (a placeholder).
export function parseJitabang(html) {
  const re =
    /<a class="item-img-inner" href="(https:\/\/www\.jitabang\.com\/jitapu\/\d+\.html)" title="([^"]+)"[^>]*>\s*<img[^>]*>/g
  const out = []
  for (const m of html.matchAll(re)) {
    const thumb = /data-original="([^"]+)"/.exec(m[0])?.[1] ?? null
    out.push({ pageUrl: m[1], thumbnail: thumb, title: m[2] })
  }
  return out
}

// echangwang (易唱网) — free complete sheets, GBK. Result links are
// absolute; the matched term is wrapped in <font> inside the title.
export function parseEchangwang(html) {
  const re =
    /<a href="(http:\/\/www\.echangwang\.com\/(?:pic|tab|gtp|ukulele)\/\d+\/\d+\.html)"[^>]*>(.*?)<\/a>/g
  const out = []
  for (const m of html.matchAll(re)) {
    const title = stripTags(m[2])
    if (title) out.push({ pageUrl: m[1], thumbnail: null, title })
  }
  return out
}

// 绵羊乐谱 (shaomingyang) — DedeCMS, free image sheets, UTF-8 GET
// search. Each result's "focus" anchor carries the list thumbnail
// (uploads/allimg cover ≈ the sheet's first page) and an alt that wraps
// the matched term in <font>. The search interleaves piano rows
// (/gangqinpu/); the /btb/-anchored regex keeps only the guitar tabs.
export function parseShaomingyang(html) {
  const re =
    /<a href="(https?:\/\/www\.shaomingyang\.com\/btb\/\d+\.html)" class="focus"[^>]*>\s*<img[^>]*\balt="([^"]*)"[^>]*\bsrc="([^"]+)"/g
  const out = []
  for (const m of html.matchAll(re)) {
    const title = stripTags(m[2])
    if (title) out.push({ pageUrl: m[1], thumbnail: m[3], title })
  }
  return out
}

// 吉他园地 (jitahome) — free, HTTPS, UTF-8 GET search (?key=). The list
// thumbnail (Aliyun OSS, served with a resize query) lives in a
// "list-item-img" anchor; the title sits in a separate "list-item-title"
// anchor sharing the same /<id>.html href. The two are joined by href
// (a single spanning regex would be brittle across the markup between).
export function parseJitahome(html) {
  const thumbs = new Map()
  const thumbRe =
    /<a class="list-item-img" href="(https:\/\/www\.jitahome\.com\/\d+\.html)"[^>]*>\s*<img[^>]*\bsrc="([^"]+)"/g
  for (const m of html.matchAll(thumbRe)) thumbs.set(m[1], m[2])
  const titleRe =
    /<h2 class="list-item-title">\s*<a href="(https:\/\/www\.jitahome\.com\/\d+\.html)"[^>]*>([^<]+)<\/a>/g
  const out = []
  for (const m of html.matchAll(titleRe)) {
    const title = m[2].trim()
    if (title) out.push({ pageUrl: m[1], thumbnail: thumbs.get(m[1]) ?? null, title })
  }
  return out
}

// ------------------------------------------------------------
// Sources. `id` is the stable handle used by the source filter and
// the result schema (never the Chinese display name). `searchable`
// sources are fetched + parsed; non-searchable ones are surfaced in
// the UI as an "external search" entry only — never fetched here.
// `free`: complete multi-page sheets vs. paywalled preview.
// ------------------------------------------------------------
const SOURCES = [
  {
    // 有谱么 — the one source that isn't scraped for images. It answers
    // with the sheet as DATA (chords anchored into the lyrics), which
    // this repo renders into its own pages, so an import from here is
    // 2–3 typeset pages with the lyrics and the chord positions
    // intact. `fetchRows` marks the JSON path: no HTML, no parse().
    //
    // `optIn`: what it gives you is a chord/lyric chart — no tab, no
    // intro riff written out — which is a different, thinner thing than
    // the scans the other sources return. Good when it's what you want,
    // noise in the result list when it isn't, so it only runs when it
    // is asked for by name.
    id: 'yopu',
    site: '有谱么',
    free: true,
    searchable: true,
    optIn: true,
    note: '只有和弦 + 歌词，没有六线谱',
    fetchRows: (query, { dispatcher, signal }) => searchYopu(query, { dispatcher, signal }),
  },
  {
    id: 'jitashe',
    site: '吉他社',
    free: true,
    searchable: true,
    searchUrl: (q) => `https://www.jitashe.org/search/tab/${encodeURIComponent(q)}/`,
    parse: parseJitashe,
  },
  {
    id: 'echangwang',
    site: '易唱网',
    free: true,
    searchable: true,
    searchUrl: (q) => `http://www.echangwang.com/plus/search.php?q=${gbkQuery(q)}`,
    parse: parseEchangwang,
    singleQuery: true,
    searchLock: lockSeconds,
  },
  {
    id: 'shaomingyang',
    site: '绵羊乐谱',
    free: true,
    searchable: true,
    searchUrl: (q) =>
      `http://www.shaomingyang.com/plus/search.php?q=${encodeURIComponent(q)}&kwtype=0`,
    parse: parseShaomingyang,
    singleQuery: true,
    searchLock: lockSeconds,
  },
  {
    // 吉他园地 — its GET /search?key= silently ignores the keyword and
    // returns the latest-articles list (precision killer); only the POST
    // form actually filters. So this source posts its query.
    id: 'jitahome',
    site: '吉他园地',
    free: true,
    searchable: true,
    method: 'POST',
    searchUrl: () => 'https://www.jitahome.com/search',
    body: (q) => `key=${encodeURIComponent(q)}`,
    parse: parseJitahome,
    // Answers a search with no hits as HTTP 404 — an empty result, not
    // an outage, so the UI shouldn't say 吉他园地 failed.
    emptyOn404: true,
  },
  {
    id: 'jitabang',
    site: '吉他帮',
    free: false,
    searchable: true,
    searchUrl: (q) => `https://www.jitabang.com/?s=${encodeURIComponent(q)}`,
    parse: parseJitabang,
  },
  {
    id: 'dapula',
    site: '打谱网',
    free: false,
    searchable: true,
    searchUrl: (q) =>
      `https://www.dapula.com/index.php?s=puku&c=search&keyword=${encodeURIComponent(q)}`,
    parse: parseDapula,
  },
]

// Public, UI-facing source catalogue (no functions). Drives the source
// filter chips and external-search entries.
export const SOURCE_LIST = SOURCES.map(
  ({ id, site, free, searchable, external, optIn, note }) => ({
    id,
    site,
    free,
    searchable,
    external: external ?? null,
    // Off unless the user turns it on; the note says why.
    optIn: optIn ?? false,
    note: note ?? null,
  })
)

// Hosts the thumbnail/preview proxy (/api/import/thumb) is allowed to
// fetch from. Suffix-matched against the registrable domain so CDN
// subdomains (cdn.jitahome.com, static.jitashe.org, i0.hdslb.com) pass
// while look-alikes (jitabang.com.evil.com) do NOT. This is the proxy's
// open-relay / SSRF-amplification guard, layered on top of the
// per-hop assertPublicHttpUrl IP check in grab-core.
export const THUMB_HOST_SUFFIXES = [
  'jitabang.com',
  'dapula.com',
  'shaomingyang.com',
  'jitahome.com',
  'jitashe.org',
  'echangwang.com',
  'yopu.co', // 有谱么 — allowlisted for the preview path, which renders
  'yoopu.me', //   the sheet locally rather than proxying a remote image
  'hdslb.com', // bilibili article images (preview path)
  'music.126.net', // 网易云 album art (找新歌 recommendation covers)
]

export function isAllowedThumbHost(rawUrl) {
  let host
  try {
    host = new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return false
  }
  return THUMB_HOST_SUFFIXES.some((s) => host === s || host.endsWith('.' + s))
}

// Resolve a requested id list to the searchable source ids that will
// actually run: no/empty request → every searchable source EXCEPT the
// opt-in ones; unknown ids and non-searchable ids are dropped. An
// opt-in source named explicitly does run — "opt-in" means it is never
// picked up implicitly, not that it is hard to reach. Pure, so it's
// unit-tested.
export function resolveSearchableSources(ids) {
  const requested = Array.isArray(ids) && ids.length > 0 ? ids : null
  return SOURCES.filter((s) =>
    s.searchable && (requested ? requested.includes(s.id) : !s.optIn)
  ).map((s) => s.id)
}

// Dedup by pageUrl, first occurrence wins
function dedupe(results) {
  const seen = new Set()
  const out = []
  for (const r of results) {
    if (!r.pageUrl || seen.has(r.pageUrl)) continue
    seen.add(r.pageUrl)
    out.push(r)
  }
  return out
}

// ------------------------------------------------------------
// Incremental search. Ticking a source on while results are showing
// fetches ONLY that source; the rows already on screen come back as
// `carry` so everything is ranked as one list. Carried rows are
// client input: only catalogue sources pass, and site/free are
// re-read from the catalogue rather than trusted. A carried row is
// only ever ranked and echoed back — picking one still goes through
// the scrape allowlist like any other URL.
// ------------------------------------------------------------
const MAX_CARRIED_ROWS = 100

const optionalString = (v) => (typeof v === 'string' ? v : undefined)

export function sanitizeCarriedRows(rows) {
  if (!Array.isArray(rows)) return []
  const catalogue = new Map(SOURCES.filter((s) => s.searchable).map((s) => [s.id, s]))
  return rows
    .slice(0, MAX_CARRIED_ROWS)
    .filter(
      (r) =>
        r && typeof r === 'object' && catalogue.has(r.sourceId) &&
        typeof r.pageUrl === 'string' && r.pageUrl &&
        typeof r.title === 'string'
    )
    .map((r) => {
      const source = catalogue.get(r.sourceId)
      return {
        site: source.site,
        sourceId: source.id,
        free: source.free,
        title: r.title,
        pageUrl: r.pageUrl,
        thumbnail: optionalString(r.thumbnail) ?? null,
        song: optionalString(r.song),
        artist: optionalString(r.artist),
        confidence: typeof r.confidence === 'number' ? r.confidence : undefined,
      }
    })
}

// Carried rows minus the sources being searched afresh (their new rows
// replace them), then the fresh rows; first occurrence of a pageUrl wins.
export function combineRows(carried, fresh, searchedIds) {
  const searched = new Set(searchedIds)
  return dedupe([...carried.filter((r) => !searched.has(r.sourceId)), ...fresh])
}

// Keep the best PER_SITE_LIMIT rows of each site. Applied AFTER ranking:
// capping in arrival order let a noisy variant's rows fill a site's
// quota before the variant that actually named the song got a slot.
function capPerSite(ranked) {
  const kept = new Map()
  return ranked.filter((r) => {
    const n = kept.get(r.site) || 0
    kept.set(r.site, n + 1)
    return n < PER_SITE_LIMIT
  })
}

// Common artists, longest first so "五月天" matches before a shorter
// prefix. Used to split a no-space "歌手+歌名" query ("五月天任性")
// since CJK can't be word-segmented without a dictionary, and shared
// with parseTabTitle as the known-artist vocabulary for prefill.
export const ARTISTS = [
  '万能青年旅店', '房东的猫', '逃跑计划', '隔壁老樊', '好妹妹乐队', '南拳妈妈',
  '五月天', '周杰伦', '陈奕迅', '林俊杰', '李荣浩', '薛之谦', '毛不易', '邓紫棋',
  '张学友', '王力宏', '李宗盛', '罗大佑', '陈绮贞', '宋冬野', '陈鸿宇', '刘昊霖',
  '好妹妹', '谢春花', '尧十三', '张国荣', '张惠妹', '孙燕姿', '梁静茹', '田馥甄',
  '华晨宇', '汪苏泷', '许嵩', '汪峰', '赵雷', '朴树', '陈粒', '花粥', '柳爽', '任然',
  '程响', '周深', '毛宁', 'beyond', '黄家驹', '苏打绿', '痛仰', '五条人',
]

// Capped at MAX_VARIANTS so a long, many-word query can't fan out
// into an unbounded burst of outbound requests (which would get the
// server rate-limited by the source sites).
//
// The artist alone is never sent: "赵雷" returns every 赵雷 song and
// none of them is the one asked for. With an artist recognised, the
// variants are the query as typed, the spaced "歌手 歌名" (AND-matching
// sources like jitabang) and the bare song (everything else).
const MAX_VARIANTS = 4
export function queryVariants(raw, knownArtists = ARTISTS) {
  const q = raw.trim().replace(/\s+/g, ' ')
  const variants = [q]
  const add = (v) => {
    if (v && v.length >= 2 && !variants.includes(v)) variants.push(v)
  }

  const { song, artist } = parseQuery(q, knownArtists)
  if (artist) {
    add(`${artist} ${song}`)
    add(song)
  } else {
    // Unrecognised words — each alone may be the song name that hits
    for (const token of q.split(' ')) add(token)
  }
  return variants.slice(0, MAX_VARIANTS)
}

// The one query a single-query source gets: the song name, since these
// sites match titles and a title rarely spells "歌手 歌名" together
export function singleVariant(raw, knownArtists = ARTISTS) {
  const { song } = parseQuery(raw, knownArtists)
  return song.length >= 2 ? song : raw.trim()
}

// ------------------------------------------------------------
// Per-source search: run every query variant, parse + dedupe within
// the source, attach song/artist candidates. Returns both a status
// record and the rows. A source that fails (down, markup change,
// timeout) yields { ok:false, error } + [] instead of throwing, so one
// bad source never sinks the whole search.
// ------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// One HTML search request, with the source's quirks applied: POST body,
// 404-means-empty, and waiting out a DedeCMS search lock once.
async function fetchVariant(source, v, dispatcher, retried = false) {
  const post = source.method === 'POST'
  let html
  try {
    ;({ html } = await fetchPage(source.searchUrl(v), dispatcher, {
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      ...(post
        ? {
            method: 'POST',
            body: source.body(v),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          }
        : {}),
    }))
  } catch (error) {
    if (source.emptyOn404 && error?.status === 404) return []
    throw error
  }
  const wait = source.searchLock?.(html) ?? 0
  if (wait > 0) {
    if (retried || wait > LOCK_WAIT_MAX_S) throw new Error('搜索太频繁，稍后再试')
    await sleep(wait * 1000 + LOCK_GRACE_MS)
    return fetchVariant(source, v, dispatcher, true)
  }
  return source.parse(html)
}

async function searchSite(source, variants, query, dispatcher, knownArtists) {
  const status = { id: source.id, site: source.site, free: source.free, ok: false, count: 0 }
  // Variants are independent — a single variant 404/timeout shouldn't
  // drop the whole source, so settle them individually.
  // POST sources (吉他园地…) send the query in a urlencoded form body;
  // GET sources put it in the URL. searchUrl(v) is the endpoint either way.
  // A JSON source (有谱么) returns parsed rows straight from its API;
  // an HTML source is fetched and regex-parsed. Everything after this
  // — timeout accounting, dedupe, prefill, ranking — is shared.
  const settled = await Promise.allSettled(
    (source.singleQuery ? [singleVariant(query, knownArtists)] : variants).map((v) =>
      source.fetchRows
        ? source.fetchRows(v, { dispatcher, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) })
        : fetchVariant(source, v, dispatcher)
    )
  )
  const pages = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value)
  if (pages.length === 0) {
    const reason = settled.find((s) => s.status === 'rejected')?.reason
    const timedOut = reason?.name === 'TimeoutError' || reason?.name === 'AbortError'
    status.error = timedOut ? '超时' : reason instanceof Error ? reason.message : '请求失败'
    return { status, rows: [] }
  }

  const rows = dedupe(pages.flat()).map((r) => {
    // A source that knows its own metadata (有谱么 ships title/artist as
    // separate fields) keeps it; the rest have theirs guessed out of a
    // page title, which is the only thing there is to go on.
    const parsed = parseTabTitle(r.title, { query, knownArtists })
    return {
      ...r,
      site: source.site,
      sourceId: source.id,
      free: source.free,
      song: r.song || parsed.song,
      artist: r.artist || parsed.artist,
      confidence: r.artist ? r.confidence ?? 1 : parsed.confidence,
    }
  })
  status.ok = true
  return { status, rows }
}

// ------------------------------------------------------------
// Public: search the selected sources × query-variants and merge.
// One source failing drops to [] (tracked in `sources`) instead of
// failing the whole search.
//
// opts.sources  — stable ids to include (default: all searchable)
// opts.libraryArtists — artists already in the local library, folded
//                       into the prefill vocabulary
// opts.category — shelf the import will land on (弹唱 vs 指弹 fit)
// opts.siteCounts — { 站名: 入库次数 } from the library's recorded
//                   sources, the learned site affinity
// opts.carry   — rows already shown for this query (incremental add);
//                 ranked together with the fresh ones
// ------------------------------------------------------------
export async function searchAll(query, dispatcher, opts = {}) {
  const { sources, libraryArtists = [], category, siteCounts, carry } = opts
  const selectedIds = resolveSearchableSources(sources)
  const selected = SOURCES.filter((s) => selectedIds.includes(s.id))

  // Artist vocabulary = known-artist table ∪ local library artists.
  // We deliberately DON'T fold raw query tokens in here, or the song
  // name would pollute artist detection ("晴天" as a query token would
  // get mis-read as an artist).
  const knownArtists = Array.from(new Set([...ARTISTS, ...libraryArtists]))
  const variants = queryVariants(query, knownArtists)

  const settled = await Promise.all(
    selected.map((source) => searchSite(source, variants, query, dispatcher, knownArtists))
  )

  // Dedupe across sources (and any carried rows), rank (see
  // search-rank.mjs), then cap per site
  const merged = combineRows(
    sanitizeCarriedRows(carry),
    settled.flatMap((s) => s.rows),
    selectedIds
  )
  const results = capPerSite(
    rankResults(merged, { query, knownArtists, category, siteCounts })
  )

  const sourceStatus = settled.map(({ status }) => ({
    ...status,
    count: results.filter((r) => r.sourceId === status.id).length,
  }))
  return { results, sources: sourceStatus }
}
