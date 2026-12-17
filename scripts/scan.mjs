// ============================================================
// scan.mjs — scan library/ and generate data/manifest.json
// Usage: npm run scan (runs automatically before dev/build)
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { defaultOwner } from './lib/config.mjs'
import { toFullPinyin, toInitials } from './lib/text.mjs'
import { normalizeSongSource } from './lib/song-source.mjs'
import { resolveAddedAt } from './lib/added-at.mjs'

const ROOT = process.cwd()
// Both overridable so the commit tests can scan a scratch library
// without rewriting the real manifest. Unset in normal use.
const LIBRARY_DIR = process.env.TABSTAND_LIBRARY_DIR || path.join(ROOT, 'library')
const OUTPUT_FILE =
  process.env.TABSTAND_MANIFEST_FILE || path.join(ROOT, 'data', 'manifest.json')

const CATEGORIES = [
  { key: 'strumming', label: '弹唱' },
  { key: 'fingerstyle', label: '指弹' },
]

// Owner (角色) — whose collection a song belongs to, for a library
// shared between people. Songs without meta.owner (every song imported
// before the feature existed) fall back to the default owner, so an
// upgrade needs no migration: nothing on disk changes, and a library
// with one owner hides the role UI entirely.
//
// The name itself is per-install (data/config.json) — renaming it
// re-labels every unowned song at once, which is exactly what you want
// when you claim the library as your own.
const DEFAULT_OWNER = defaultOwner()

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.jfif', '.webp'])
const VERSIONS_DIR = 'versions'

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

// Natural sort: '2.png' < '10.png'
const naturalCompare = (a, b) =>
  a.localeCompare(b, 'zh-CN', { numeric: true })

// toFullPinyin / toInitials live in lib/text.mjs — the recommender
// needs the identical notion of "same title" to dedupe candidates
// against the library.

const listImages = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(
      (e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase())
    )
    .map((e) => e.name)
    .sort(naturalCompare)

// Newest mtime across a set of pages — edits renumber files in place
// (same name, new content), so the manifest carries a revision the
// UI appends as ?v= to keep the 1h image cache honest
const maxMtime = (dir, files) =>
  files.reduce((max, f) => {
    try {
      return Math.max(max, Math.trunc(fs.statSync(path.join(dir, f)).mtimeMs))
    } catch {
      return max
    }
  }, 0)

const listSubdirs = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)

// Song-level metadata (artist, …) lives in <songDir>/meta.json —
// it travels with the song through renames and deletions
const readMeta = (songDir) => {
  try {
    const meta = JSON.parse(
      fs.readFileSync(path.join(songDir, 'meta.json'), 'utf-8')
    )
    return typeof meta === 'object' && meta !== null ? meta : {}
  } catch {
    return {} // missing or malformed → no metadata
  }
}

// ------------------------------------------------------------
// Scan one category directory
// ------------------------------------------------------------
function scanCategory({ key, label }) {
  const categoryDir = path.join(LIBRARY_DIR, key)
  if (!fs.existsSync(categoryDir)) return []

  return listSubdirs(categoryDir)
    .map((songName) => {
      const songDir = path.join(categoryDir, songName)
      const pages = listImages(songDir)

      // versions/<name>/ subdirectories → alternate arrangements
      const versionsDir = path.join(songDir, VERSIONS_DIR)
      const versions = fs.existsSync(versionsDir)
        ? listSubdirs(versionsDir)
            .map((versionName) => ({
              name: versionName,
              pages: listImages(path.join(versionsDir, versionName)),
            }))
            .filter((v) => v.pages.length > 0)
        : []

      const meta = readMeta(songDir)
      const artist = typeof meta.artist === 'string' ? meta.artist.trim() : ''

      // Owner tag — travels in meta.json like artist/title. Blank or
      // missing falls back to the primary user.
      const owner =
        typeof meta.owner === 'string' && meta.owner.trim()
          ? meta.owner.trim()
          : DEFAULT_OWNER

      // Display title vs identity: the directory name is the song's
      // permanent identity (URL slug, edit-op key, filesystem
      // uniqueness). meta.title — set only when two songs share a
      // title (e.g.《姑娘》by 陈楚生 and 隔壁老樊) and the second must
      // live in a disambiguated dir like「姑娘 (隔壁老樊)」— is the
      // human-facing name. Falls back to the dir name when unset.
      const title =
        typeof meta.title === 'string' && meta.title.trim()
          ? meta.title.trim()
          : songName

      // Where the sheet was imported from, when it was imported from a
      // page. Re-validated on the way out: meta.json is hand-editable,
      // and this ends up as an href on the song page.
      const source = normalizeSongSource(meta.source)

      // meta.versionOrder pins the display order: listed names first
      // (in that order), unlisted ones after, natural-sorted. The
      // first version doubles as cover / default open for songs
      // whose main sheet is empty.
      const orderList = Array.isArray(meta.versionOrder) ? meta.versionOrder : []
      versions.sort((a, b) => {
        const ia = orderList.indexOf(a.name)
        const ib = orderList.indexOf(b.name)
        if (ia >= 0 && ib >= 0) return ia - ib
        if (ia >= 0) return -1
        if (ib >= 0) return 1
        return naturalCompare(a.name, b.name)
      })

      // Song revision: newest page mtime across main + all versions
      // (the list cover may come from either)
      const rev = Math.max(
        maxMtime(songDir, pages),
        ...versions.map((v) =>
          maxMtime(path.join(versionsDir, v.name), v.pages)
        ),
        0
      )

      // When it entered the library — the 按添加时间 sort key
      let dirStat = null
      try {
        dirStat = fs.statSync(songDir)
      } catch {
        // vanished mid-scan; resolveAddedAt sorts it last
      }
      const addedAt = resolveAddedAt(meta, dirStat)

      return {
        rev,
        addedAt,
        name: songName, // directory name — identity / URL slug
        title, // human-facing name (meta.title || songName)
        owner, // 角色 — whose collection this song belongs to
        category: key,
        categoryLabel: label,
        // Search indexes the DISPLAY title, so typing「姑娘」still
        // finds a song whose dir is「姑娘 (隔壁老樊)」
        pinyin: toFullPinyin(title),
        initials: toInitials(title),
        artist,
        artistPinyin: artist ? toFullPinyin(artist) : '',
        artistInitials: artist ? toInitials(artist) : '',
        source, // { site, url } | null — original page, when known
        pages,
        versions,
      }
    })
    .filter((song) => song.pages.length > 0 || song.versions.length > 0)
}

// ------------------------------------------------------------
// Ordering: English titles first (alphabetical), then Chinese
// by pinyin — same convention as scripts/get_pdf.py
// ------------------------------------------------------------
function sortSongs(songs) {
  const isAscii = (s) => s.charCodeAt(0) < 128
  const english = songs
    .filter((s) => isAscii(s.name))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  const chinese = songs
    .filter((s) => !isAscii(s.name))
    .sort((a, b) => a.pinyin.localeCompare(b.pinyin))
  return [...english, ...chinese]
}

// ------------------------------------------------------------
// Main
// ------------------------------------------------------------
const songs = CATEGORIES.flatMap((category) =>
  sortSongs(scanCategory(category))
)

// Owners present in the library, default user first, the rest by song
// count then name — drives the 分角色 filter in the UI.
const ownerCounts = songs.reduce((m, s) => m.set(s.owner, (m.get(s.owner) ?? 0) + 1), new Map())
// Always surface the default owner, even at count 0 — otherwise, if the
// last default-owned song is reassigned away, import would fall back to
// owners[0] (another role) and silently misfile new songs there.
if (!ownerCounts.has(DEFAULT_OWNER)) ownerCounts.set(DEFAULT_OWNER, 0)
const owners = Array.from(ownerCounts.entries())
  .sort(
    (a, b) =>
      (a[0] === DEFAULT_OWNER ? -1 : 0) - (b[0] === DEFAULT_OWNER ? -1 : 0) ||
      b[1] - a[1] ||
      a[0].localeCompare(b[0], 'zh-CN')
  )
  .map(([name, count]) => ({ name, count }))

const manifest = {
  categories: CATEGORIES,
  owners,
  total: songs.length,
  songs,
}

// Atomic write: a concurrent reader (the running web app) never sees
// a half-written manifest — write a temp file, then rename over.
fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true })
const tmpFile = `${OUTPUT_FILE}.${process.pid}.tmp`
fs.writeFileSync(tmpFile, JSON.stringify(manifest, null, 2))
fs.renameSync(tmpFile, OUTPUT_FILE)

const counts = CATEGORIES.map(
  ({ key, label }) =>
    `${label} ${songs.filter((s) => s.category === key).length} 首`
).join('，')
console.log(`manifest 已生成：${counts}，共 ${songs.length} 首`)
