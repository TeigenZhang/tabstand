// ============================================================
// netease.mjs — 网易云音乐 client. The recommender's candidate
// source: what you actually listen to.
//
// The upstream package is used as a LIBRARY, not a server — no extra
// process, no extra port, same single-process shape as the rest of
// tabstand. Every call is server-side only; the cookie never leaves
// this file's callers.
//
// Credentials live in data/netease.json (gitignored, 0600), keyed by
// 角色 so a shared library can bind one 网易云 account per person and
// the roles that bind nothing simply have no recommendations.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import nem from 'NeteaseCloudMusicApi'

const AUTH_FILE = path.join(process.cwd(), 'data', 'netease.json')

// 网易云 rate-limits by IP and will start answering 4xx to a burst.
// One request per this interval, process-wide, is well under the line
// and still pulls a full history in a few seconds.
const MIN_INTERVAL_MS = 350

// ------------------------------------------------------------
// Credential store
// ------------------------------------------------------------

// { accounts: { "<owner>": { uid, nickname, cookie, savedAt } }, realIP? }
export function readAuth() {
  try {
    const parsed = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8'))
    if (typeof parsed !== 'object' || parsed === null) return { accounts: {} }
    return {
      ...parsed,
      accounts:
        typeof parsed.accounts === 'object' && parsed.accounts !== null
          ? parsed.accounts
          : {},
    }
  } catch {
    return { accounts: {} } // absent (fresh clone) or malformed → nobody bound
  }
}

// Atomic + 0600: this file holds MUSIC_U, which IS the account. A
// half-written cookie would silently fail every later call, and a
// world-readable one is a credential leak on a shared machine.
export function writeAuth(auth) {
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true })
  const tmp = `${AUTH_FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, AUTH_FILE)
  fs.chmodSync(AUTH_FILE, 0o600)
}

export function accountFor(owner) {
  const auth = readAuth()
  const account = auth.accounts[owner]
  if (!account?.cookie || !account?.uid) return null
  return { ...account, realIP: auth.realIP ?? undefined }
}

export function boundOwners() {
  const { accounts } = readAuth()
  return Object.keys(accounts).filter((o) => accounts[o]?.cookie && accounts[o]?.uid)
}

// ------------------------------------------------------------
// Paced caller
// ------------------------------------------------------------

let lastCallAt = 0
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Serialize + space out every upstream call. `fn` is a module from the
// package; `query` always carries the cookie (and optionally realIP,
// for an install whose egress IP looks foreign to 网易云).
async function call(fn, query, account) {
  const wait = lastCallAt + MIN_INTERVAL_MS - Date.now()
  if (wait > 0) await sleep(wait)
  lastCallAt = Date.now()
  const res = await fn({
    ...query,
    cookie: account.cookie,
    ...(account.realIP ? { realIP: account.realIP } : {}),
    // Defeat the package's 2-minute response cache — a nightly refresh
    // must see today's play counts, not a stale replay.
    timestamp: Date.now(),
  })
  const body = res?.body ?? {}
  if (body.code && body.code !== 200) {
    const error = new Error(
      `网易云接口返回 ${body.code}${body.message ? `：${body.message}` : ''}`
    )
    // 301 是「需要登录」——cookie 过期了。这不是 if，是 when。
    // Flagged rather than merely worded, because the scheduled refresh
    // has to be able to tell "your credential died, go re-scan the QR"
    // apart from "网易云 hiccuped", and only the first one is worth
    // interrupting the user about.
    if (body.code === 301 || body.code === 302) error.needsLogin = true
    throw error
  }
  return body
}

// ------------------------------------------------------------
// Candidate sources
// ------------------------------------------------------------

// One 听歌排行 row → the flat shape the recommender scores.
// `type` says which chart it came from; the caller merges the two.
const toTrack = (row) => {
  const song = row?.song ?? {}
  return {
    id: song.id,
    title: song.name ?? '',
    artist: (song.ar ?? song.artists ?? []).map((a) => a.name).filter(Boolean).join('/'),
    artistIds: (song.ar ?? song.artists ?? []).map((a) => a.id).filter(Boolean),
    picUrl: song.al?.picUrl ?? song.album?.picUrl ?? null,
    playCount: Number(row?.playCount) || 0,
  }
}

// 听歌排行. type=1 → weekData (最近一周), type=0 → allData (所有时间).
// Requires the account's own cookie; the chart must not be hidden in
// 网易云 privacy settings or this comes back empty.
export async function playRecord(account, type) {
  const body = await call(nem.user_record, { uid: account.uid, type }, account)
  const rows = (type === 1 ? body.weekData : body.allData) ?? []
  return rows.map(toTrack).filter((t) => t.id && t.title)
}

// 最近播放 — the last `limit` DISTINCT songs (upstream caps at 300),
// each with the time of its most recent play. No counts: recency only.
export async function recentSongs(account, limit = 300) {
  const body = await call(nem.record_recent_song, { limit }, account)
  return (body.data?.list ?? [])
    .map((row) => ({ ...toTrack({ song: row?.data }), playedAt: Number(row?.playTime) || 0 }))
    .filter((t) => t.id && t.title && t.playedAt)
}

// 月度听歌报告 for the month containing `endTime` (omitted → last
// finished month). Raw `data`; listen-heat.mjs parses it.
export async function monthReport(account, endTime) {
  const body = await call(
    nem.listen_data_report,
    { type: 'month', ...(endTime ? { endTime } : {}) },
    account
  )
  return body.data ?? null
}

// 红心列表 — ids only, names come from songDetail
export async function likedIds(account) {
  const body = await call(nem.likelist, { uid: account.uid }, account)
  return new Set((body.ids ?? []).map(Number))
}

// Hydrate bare ids (红心 returns nothing but ids) into full tracks.
// Upstream caps a batch at 1000 ids; chunk below that.
const DETAIL_BATCH = 500

export async function songDetail(account, ids) {
  const out = []
  const list = Array.from(ids)
  for (let i = 0; i < list.length; i += DETAIL_BATCH) {
    const chunk = list.slice(i, i + DETAIL_BATCH)
    const body = await call(nem.song_detail, { ids: chunk.join(',') }, account)
    for (const song of body.songs ?? []) {
      out.push({ ...toTrack({ song }), playCount: 0 })
    }
  }
  return out.filter((t) => t.id && t.title)
}

// The 想弹的歌 channel: songs you deliberately put in a playlist.
// Everything else the recommender uses is INFERRED from listening,
// which is noisy — hours of coding-background 纯音乐 outrank the song
// you actually want to learn. A playlist entry is stated intent, so it
// is the one signal worth trusting outright.
//
// Returns the tracks of every self-created playlist whose name matches
// one of `names` (exact, after trimming). No match → empty, silently:
// the channel is opt-in.
// Both listings are paged. Someone with 68 subscribed playlists is one
// good week away from 200, and a 想弹的歌 list grows for years — reading
// only the first page would silently drop the tail, which is the worst
// kind of bug for a feature whose whole promise is "it jumps the queue".
const PLAYLIST_PAGE = 100
const TRACK_PAGE = 500
// Runaway guards. Nobody has 10k playlists or a 100k-track playlist;
// these only exist so a misbehaving upstream can't loop forever.
const MAX_PLAYLIST_PAGES = 100
const MAX_TRACK_PAGES = 200

export async function intentPlaylistTracks(account, names = []) {
  if (names.length === 0) return []
  const wanted = new Set(names.map((n) => String(n).trim()).filter(Boolean))
  if (wanted.size === 0) return []

  const mine = []
  for (let page = 0; page < MAX_PLAYLIST_PAGES; page++) {
    const body = await call(
      nem.user_playlist,
      { uid: account.uid, limit: PLAYLIST_PAGE, offset: page * PLAYLIST_PAGE },
      account
    )
    const batch = body.playlist ?? []
    for (const p of batch) {
      if (String(p.userId) === String(account.uid) && wanted.has(String(p.name ?? '').trim())) {
        mine.push(p)
      }
    }
    // `more` is upstream's own "there is a next page"; the length check
    // covers responses that omit it.
    if (!body.more || batch.length < PLAYLIST_PAGE) break
  }

  const out = []
  for (const playlist of mine) {
    // Paginate by the playlist's declared trackCount, NOT by how many
    // songs came back. A page containing delisted or region-blocked
    // tracks returns fewer rows than requested, and treating that as
    // "last page" would silently drop everything after it.
    const total = Number(playlist.trackCount) || 0
    const pages = Math.min(Math.ceil(total / TRACK_PAGE) || 1, MAX_TRACK_PAGES)
    for (let page = 0; page < pages; page++) {
      const detail = await call(
        nem.playlist_track_all,
        { id: playlist.id, limit: TRACK_PAGE, offset: page * TRACK_PAGE },
        account
      )
      for (const song of detail.songs ?? []) {
        const track = toTrack({ song })
        if (track.id && track.title) out.push(track)
      }
    }
  }
  return out
}

// 相似歌手 for one artist id — the second hop that lets a candidate
// by an artist you've never played still score as "probably singable"
export async function similarArtists(account, artistId) {
  const body = await call(nem.simi_artist, { id: artistId }, account)
  return (body.artists ?? []).map((a) => a.name).filter(Boolean)
}

// Verify a stored cookie is still good, and learn the uid/nickname
export async function loginStatus(cookie, realIP) {
  const res = await nem.login_status({ cookie, realIP, timestamp: Date.now() })
  const profile = res?.body?.data?.profile ?? res?.body?.profile ?? null
  if (!profile?.userId) return null
  return { uid: String(profile.userId), nickname: profile.nickname ?? '' }
}

// ------------------------------------------------------------
// QR login — 3 steps.密码登录 is dead (网易云盾 captcha), so this is
// the only path that reliably yields a usable cookie.
// ------------------------------------------------------------

export async function qrKey() {
  const res = await nem.login_qr_key({ timestamp: Date.now() })
  const key = res?.body?.data?.unikey
  if (!key) throw new Error('获取二维码 key 失败')
  return key
}

export async function qrUrl(key) {
  const res = await nem.login_qr_create({ key, timestamp: Date.now() })
  const url = res?.body?.data?.qrurl
  if (!url) throw new Error('生成二维码失败')
  return url
}

// 800 过期 / 801 等待扫码 / 802 待确认 / 803 成功(带 cookie)
export async function qrCheck(key) {
  const res = await nem.login_qr_check({ key, timestamp: Date.now() })
  return { code: res?.body?.code ?? 0, cookie: res?.body?.cookie ?? '' }
}

export const QR_STATUS = {
  800: '二维码已过期',
  801: '等待扫码',
  802: '已扫码，请在手机上确认',
  803: '授权成功',
}
