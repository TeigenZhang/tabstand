// ============================================================
// search-rank.mjs — order aggregated search results so the sheet
// you'd actually import is the first one
//
// Calibrated against the library itself: every imported song records
// the page it came from (meta.json `source`), so "which result did I
// pick" is known for real searches. What those picks share:
//   - the song name is exactly the query, not a longer title that
//     merely contains it (十九岁 ≠ 十九岁时候的歌)
//   - a free, complete sheet — paywalled previews can't be imported
//   - the canonical artist (赵雷's 阿刁, not a drum chart of a cover)
//   - a guitar chart that fits the target shelf (弹唱 for strumming)
//   - C调, every single time
//   - mostly from the same one or two sites
//
// Ranking is two-level: a relevance TIER first (is it even the right
// song, as a guitar sheet?), then a preference SCORE inside the tier.
// Keeping them apart means no pile of small bonuses can float a wrong
// song above the right one. Pure + dependency-free, unit-tested.
// ============================================================

// Preference weights inside a relevance tier
export const WEIGHTS = {
  free: 6, // complete sheet vs. a paywalled preview grab refuses
  artist: 4, // names the artist the query asked for
  otherArtist: -3, // names a different artist than the query / consensus
  styleFit: 2, // 弹唱 on the strumming shelf, 指弹 on the fingerstyle one
  styleMiss: -2,
  // The key was C in every import, across four sites; the site was the
  // same one only six times in ten — so key must outweigh site.
  preferredKey: 4,
  siteMax: 2, // cap on the learned per-site affinity
}

// Keys the library's imports were in — all of them C so far
export const PREFERRED_KEYS = ['C']

// A chart for another instrument, unless the title also says guitar
const OTHER_INSTRUMENT = /鼓谱|架子鼓|尤克里里|ukulele|钢琴|键盘|口琴|贝斯谱|古筝|简谱|歌词/i
const GUITAR = /吉他|六线谱|弹唱|指弹/

const STYLE = {
  strumming: { fit: /弹唱|扫弦|伴奏|分解/, miss: /指弹|独奏/ },
  fingerstyle: { fit: /指弹|独奏/, miss: /弹唱|扫弦/ },
}

const norm = (s) => (s || '').toLowerCase().replace(/\s+/g, '')

// ------------------------------------------------------------
// Query → { song, artist }. "赵雷 阿刁", "阿刁 赵雷" and "赵雷阿刁"
// all resolve the same way; the artist is only recognised from the
// known vocabulary (CJK has no word boundaries to guess from).
// ------------------------------------------------------------
export function parseQuery(query, knownArtists = []) {
  const q = (query || '').trim().replace(/\s+/g, ' ')
  const artists = knownArtists
    .filter((a) => typeof a === 'string' && a.length >= 2)
    .sort((a, b) => b.length - a.length)
  const lower = q.toLowerCase()

  if (q.includes(' ')) {
    const tokens = q.split(' ')
    const idx = tokens.findIndex((t) => artists.some((a) => a.toLowerCase() === t.toLowerCase()))
    if (idx >= 0 && tokens.length > 1) {
      return { song: tokens.filter((_, i) => i !== idx).join(' '), artist: tokens[idx] }
    }
    return { song: q, artist: '' }
  }

  for (const a of artists) {
    const al = a.toLowerCase()
    if (lower.length <= al.length) continue
    if (lower.startsWith(al)) return { song: q.slice(a.length), artist: a }
    if (lower.endsWith(al)) return { song: q.slice(0, q.length - a.length), artist: a }
  }
  return { song: q, artist: '' }
}

// ------------------------------------------------------------
// Relevance tier: 2 = exactly this song as a guitar sheet,
// 1 = a longer title that contains it, 0 = off-target
// ------------------------------------------------------------
function songTier(row, song, artist) {
  const want = norm(song)
  if (!want) return 0
  if (OTHER_INSTRUMENT.test(row.title) && !GUITAR.test(row.title.replace(OTHER_INSTRUMENT, ''))) {
    return 0
  }
  // A parsed song can still carry the artist ("赵雷 鼓楼 吉他谱+视频…")
  let got = norm(row.song)
  for (const a of [artist, row.artist]) {
    const na = norm(a)
    if (na && got !== na) got = got.replace(na, '')
  }
  if (got === want) return 2
  return norm(row.title).includes(want) ? 1 : 0
}

// The artist most exact-song results agree on — the canonical version
// when the query didn't say. Needs two votes and a strict lead.
function consensusArtist(rows) {
  const votes = new Map()
  for (const { row, tier } of rows) {
    if (tier === 2 && row.artist && row.confidence >= 0.75) {
      votes.set(row.artist, (votes.get(row.artist) || 0) + 1)
    }
  }
  const [first, second] = [...votes.entries()].sort((a, b) => b[1] - a[1])
  if (!first || first[1] < 2 || (second && second[1] === first[1])) return ''
  return first[0]
}

// Learned site affinity: grows with how often the library imported
// from a site, log-damped and capped so it only breaks near-ties
export function siteAffinity(count) {
  if (!count || count <= 0) return 0
  return Math.min(WEIGHTS.siteMax, Math.log2(1 + count))
}

const keyPattern = (k) => new RegExp(`(?<![A-G#♯b♭升降])${k}调`)

function preferenceScore(row, ctx) {
  let s = 0
  if (row.free) s += WEIGHTS.free

  // An artist the query named is rewarded when present. One only inferred
  // from consensus merely demotes rows naming someone else — many sites
  // (吉他社) title a sheet with the bare song name, and that isn't a flaw.
  const target = ctx.queryArtist || ctx.consensusArtist
  const namesTarget = target && (row.artist === target || row.title.includes(target))
  if (namesTarget) {
    if (ctx.queryArtist) s += WEIGHTS.artist
  } else if (target && row.artist && row.confidence >= 0.75) {
    s += WEIGHTS.otherArtist
  }

  const style = STYLE[ctx.category]
  if (style) {
    if (style.fit.test(row.title)) s += WEIGHTS.styleFit
    else if (style.miss.test(row.title)) s += WEIGHTS.styleMiss
  }

  if (ctx.preferredKeys.some((k) => keyPattern(k).test(row.title))) s += WEIGHTS.preferredKey
  s += siteAffinity(ctx.siteCounts[row.site])
  return s
}

/**
 * Rank merged search rows. Stable: equal rows keep arrival order.
 * @param {Array<{title:string, song?:string, artist?:string, confidence?:number, free:boolean, site:string}>} rows
 * @param {{ query: string, knownArtists?: string[], category?: string,
 *           siteCounts?: Record<string, number>, preferredKeys?: string[] }} opts
 */
export function rankResults(rows, opts) {
  const { song, artist } = parseQuery(opts.query, opts.knownArtists)
  const tiered = rows.map((row, i) => ({ row, i, tier: songTier(row, song, artist) }))
  const ctx = {
    queryArtist: artist,
    consensusArtist: artist ? '' : consensusArtist(tiered),
    category: opts.category,
    siteCounts: opts.siteCounts || {},
    preferredKeys: opts.preferredKeys || PREFERRED_KEYS,
  }
  return tiered
    .map((t) => ({ ...t, score: preferenceScore(t.row, ctx) }))
    .sort((a, b) => b.tier - a.tier || b.score - a.score || a.i - b.i)
    .map((t) => t.row)
}
