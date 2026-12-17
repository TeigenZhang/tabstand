// ============================================================
// listen-heat.mjs — "what have you been into LATELY", as one number
// per song, decayed by when you actually listened.
//
// WHY NOT "SINCE THE LAST REFRESH"
//
// Refreshes are manual and irregular. Cutting the window at the last
// refresh makes the list depend on when a button was pressed: refresh
// twice in a day and the second window is empty; wait four months and
// a stale obsession reads as fresh. What matters is when the LISTENING
// happened. "What haven't I been shown yet" is a separate question, and
// reco-seen already answers it.
//
// THE EVIDENCE, AND HOW IT IS COMBINED
//
// 网易云 exposes three partial views, none sufficient alone:
//   · 听歌排行·周    counts, but only the last 7 days
//   · 最近播放       the last 300 distinct songs, each with the time of
//                   its LAST play — recency without counts
//   · 月度听歌报告   per finished month, the top 20 in play order, with
//                   exact counts for the top 4 only
// Each is turned into estimated plays at a point in time, then decayed
// with a 30-day half-life and summed. Overlapping views of the same
// plays are reconciled by taking the larger, never by adding.
//
// The two windowed views are also written to a local ledger on every
// refresh, so a refresh after a long gap still sees what the 300-song
// window has since forgotten.
// ============================================================
import { artistKeys } from './text.mjs'

const DAY = 24 * 60 * 60 * 1000

// A month ago counts half as much as today — long enough that a phase
// you were in six weeks ago still registers, short enough that last
// spring's obsession has faded out.
export const HALF_LIFE_DAYS = 30

// Evidence older than this is dropped outright (≤ 1/16 weight anyway).
export const WINDOW_DAYS = 120

// A song in a month's top 20 below the counted ranks. It was played at
// least once and at most as often as the 4th place; two is the honest
// middle for a typical month.
export const UNCOUNTED_MONTH_PLAYS = 2

// Distinct recently-played songs by one artist at which "you're into
// this artist right now" saturates.
export const ARTIST_HEAT_FULL_AT = 4

// The week chart is a rolling 7 days; its plays are placed mid-window.
const WEEK_AGE_MS = 3.5 * DAY

export const decay = (ageMs) => Math.pow(0.5, Math.max(0, ageMs) / (HALF_LIFE_DAYS * DAY))

// Calendar month in China time — the zone 网易云 cuts its reports in.
const CN_OFFSET = 8 * 60 * 60 * 1000
export const monthKey = (ts) => new Date(ts + CN_OFFSET).toISOString().slice(0, 7)

// endTime that makes the month report return the month `back` months
// before the current one: noon on its last day, China time.
export function monthEndTime(now, back) {
  const cn = new Date(now + CN_OFFSET)
  const firstOfNext = Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth() - back + 1, 1)
  return firstOfNext - CN_OFFSET - 12 * 60 * 60 * 1000
}

// ------------------------------------------------------------
// Parsing 网易云's month report (pure)
// ------------------------------------------------------------

const playsFromText = (text) => {
  const m = /(\d+)\s*次/.exec(String(text ?? ''))
  return m ? Number(m[1]) : null
}

// → { start, end, songs: [{ id, title, artist, artistIds, picUrl, rank, plays }] }
// `plays` is null where the report gives an order but no count.
export function parseMonthReport(data) {
  if (!data || !Number(data.startTime)) return null
  const counts = new Map()
  const top = data.topSongBlock
  if (top?.songId && Number(top.playCount) > 0) counts.set(Number(top.songId), Number(top.playCount))
  for (const s of top?.sections ?? []) {
    const n = playsFromText(s?.text)
    if (s?.songId && n) counts.set(Number(s.songId), n)
  }
  const songs = (data.wallpaperBlock?.items ?? [])
    .map((item, i) => {
      const artists = item?.artists ?? []
      return {
        id: Number(item?.songId),
        title: item?.songName ?? '',
        artist: artists.map((a) => a.artistName).filter(Boolean).join('/'),
        artistIds: artists.map((a) => a.artistId).filter(Boolean),
        picUrl: item?.picUrl ?? null,
        rank: i + 1,
        plays: counts.get(Number(item?.songId)) ?? null,
      }
    })
    .filter((s) => s.id && s.title)
  return { start: Number(data.startTime), end: Number(data.endTime) || Number(data.startTime), songs }
}

// ------------------------------------------------------------
// Ledger — accumulated across refreshes (pure transforms)
//
// { songs:  { [id]: { id, title, artist, artistIds, picUrl, plays: [ts] } },
//   months: { 'YYYY-MM': { start, end, songs: [{ id, rank, plays }] } } }
// ------------------------------------------------------------

export const emptyLedger = () => ({ songs: {}, months: {} })

const songInfo = (t) => ({
  id: Number(t.id),
  title: t.title,
  artist: t.artist ?? '',
  artistIds: t.artistIds ?? [],
  picUrl: t.picUrl ?? null,
})

// Fold in one 最近播放 pull. Each row is a song's LAST play time, so the
// same song seen by two refreshes with different times is two plays.
export function recordRecent(ledger, recent, now) {
  const cutoff = now - WINDOW_DAYS * DAY
  const songs = { ...ledger.songs }
  for (const t of recent) {
    const id = Number(t.id)
    const at = Number(t.playedAt)
    if (!id || !at || at < cutoff) continue
    const prev = songs[id]
    const plays = new Set(prev?.plays ?? [])
    plays.add(at)
    songs[id] = { ...(prev ?? {}), ...songInfo(t), plays: Array.from(plays).sort((a, b) => a - b) }
  }
  return { ...ledger, songs }
}

export function recordMonth(ledger, report) {
  if (!report) return ledger
  const songs = { ...ledger.songs }
  for (const s of report.songs) {
    songs[s.id] = { ...songInfo(s), ...(songs[s.id] ?? {}), plays: songs[s.id]?.plays ?? [] }
  }
  return {
    songs,
    months: {
      ...ledger.months,
      [monthKey(report.start)]: {
        start: report.start,
        end: report.end,
        songs: report.songs.map(({ id, rank, plays }) => ({ id, rank, plays })),
      },
    },
  }
}

// Drop what has decayed out of the window, so the file stays small.
export function pruneLedger(ledger, now) {
  const cutoff = now - WINDOW_DAYS * DAY
  const months = Object.fromEntries(
    Object.entries(ledger.months).filter(([, m]) => m.end >= cutoff)
  )
  const inMonths = new Set(Object.values(months).flatMap((m) => m.songs.map((s) => s.id)))
  const songs = {}
  for (const [id, s] of Object.entries(ledger.songs)) {
    const plays = (s.plays ?? []).filter((at) => at >= cutoff)
    if (plays.length > 0 || inMonths.has(Number(id))) songs[id] = { ...s, plays }
  }
  return { songs, months }
}

// ------------------------------------------------------------
// Heat (pure)
// ------------------------------------------------------------

// → Map<id, { heat, plays, lastPlayedAt }>
//   heat  — decayed estimated plays; the ranking signal
//   plays — undecayed estimate inside the window; what the card shows
export function songHeat(ledger, weekTracks = [], now) {
  const cutoff = now - WINDOW_DAYS * DAY
  // id → monthKey → { events: [ts], reported, mid }
  const buckets = new Map()
  const bucket = (id, key) => {
    if (!buckets.has(id)) buckets.set(id, new Map())
    const byMonth = buckets.get(id)
    if (!byMonth.has(key)) byMonth.set(key, { events: [], reported: 0, mid: 0 })
    return byMonth.get(key)
  }

  for (const s of Object.values(ledger.songs ?? {})) {
    for (const at of s.plays ?? []) {
      if (at >= cutoff && at <= now) bucket(Number(s.id), monthKey(at)).events.push(at)
    }
  }
  for (const [key, m] of Object.entries(ledger.months ?? {})) {
    if (m.end < cutoff) continue
    const mid = Math.min(now, (m.start + m.end) / 2)
    // Uncounted ranks can't have outplayed the lowest counted one
    const counted = m.songs.map((s) => s.plays).filter((n) => n > 0)
    const floor = counted.length > 0 ? Math.min(...counted) : UNCOUNTED_MONTH_PLAYS
    for (const s of m.songs) {
      const b = bucket(Number(s.id), key)
      b.reported = s.plays > 0 ? s.plays : Math.min(UNCOUNTED_MONTH_PLAYS, floor)
      b.mid = mid
    }
  }

  const out = new Map()
  const weekCount = new Map(weekTracks.map((t) => [Number(t.id), Number(t.playCount) || 0]))
  const ids = new Set([...buckets.keys(), ...weekCount.keys()])
  for (const id of ids) {
    let heat = 0
    let plays = 0
    let last = 0
    let eventsThisWeek = 0
    for (const b of buckets.get(id)?.values() ?? []) {
      for (const at of b.events) {
        heat += decay(now - at)
        last = Math.max(last, at)
        if (now - at <= 7 * DAY) eventsThisWeek += 1
      }
      // The report and the ledger saw the SAME plays; only the part the
      // ledger missed is added, at mid-month.
      const missing = Math.max(0, b.reported - b.events.length)
      heat += missing * decay(now - b.mid)
      plays += Math.max(b.reported, b.events.length)
    }
    const extra = Math.max(0, (weekCount.get(id) ?? 0) - eventsThisWeek)
    heat += extra * decay(WEEK_AGE_MS)
    plays += extra
    if (extra > 0) last = Math.max(last, now - WEEK_AGE_MS)
    if (heat > 0) out.set(id, { heat, plays, lastPlayedAt: last || null })
  }
  return out
}

// Songs the ledger knows that the charts didn't bring in — a song heard
// a dozen times last month may be in neither the week nor the all-time
// top 100. Returned as plain tracks for the candidate pool.
export function ledgerTracks(ledger, heatById) {
  return Object.values(ledger.songs ?? {})
    .filter((s) => heatById.has(Number(s.id)))
    .map((s) => ({ ...songInfo(s), playCount: 0 }))
}

// artistKey → 0..1. Counts DISTINCT songs, each capped at 1: eight
// songs by one band heard once each says more about the band than one
// song on repeat.
export function artistHeat(candidates) {
  const sums = new Map()
  for (const c of candidates) {
    const h = Math.min(1, Number(c.heat) || 0)
    if (h <= 0) continue
    for (const k of artistKeys(c.artist)) sums.set(k, (sums.get(k) ?? 0) + h)
  }
  const out = new Map()
  for (const [k, sum] of sums) {
    out.set(k, Math.min(1, Math.log1p(sum) / Math.log1p(ARTIST_HEAT_FULL_AT)))
  }
  return out
}
