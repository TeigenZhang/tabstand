import fs from 'node:fs'
import path from 'node:path'
import { guestOwner } from '@/lib/guest'
// @ts-ignore — plain-JS module shared with the scan CLI
import { normalizeSongSource } from '../../scripts/lib/song-source.mjs'

// ============================================================
// Manifest access — server components read from disk on every
// request, so a re-scan takes effect without restarting dev
// ============================================================

export interface Version {
  name: string
  pages: string[]
}

export interface Song {
  rev: number // newest page mtime — cache-buster for cover/page URLs
  addedAt: number // ms since epoch, when it entered the library (0 = unknown)
  name: string // directory name — identity / URL slug
  title: string // human-facing name (meta.title || name)
  owner: string // 角色 — whose collection this song belongs to
  category: string
  categoryLabel: string
  pinyin: string
  initials: string
  artist: string // '' when unset
  artistPinyin: string
  artistInitials: string
  /** Page this sheet was imported from — null for uploads, and for
   *  everything imported before the field existed. */
  source: SongSource | null
  pages: string[]
  versions: Version[]
}

export interface SongSource {
  site: string
  url: string
}

export interface Owner {
  name: string
  count: number
}

export interface Manifest {
  categories: { key: string; label: string }[]
  owners: Owner[]
  total: number
  songs: Song[]
}

const MANIFEST_FILE = path.join(process.cwd(), 'data', 'manifest.json')

const EMPTY: Manifest = { categories: [], owners: [], total: 0, songs: [] }

// A manifest on disk may predate a field (角色 was added later, and
// `npm start` serves whatever the last scan wrote). Reading is the one
// choke point every consumer goes through, so the shape is normalized
// here rather than defended against at each call site.
function normalize(raw: unknown): Manifest {
  if (typeof raw !== 'object' || raw === null) return EMPTY
  const m = raw as Partial<Manifest>
  const songs = Array.isArray(m.songs) ? m.songs : []
  const owners = Array.isArray(m.owners) ? m.owners : []
  return {
    categories: Array.isArray(m.categories) ? m.categories : [],
    // Pre-roles manifest: derive the roster from the songs themselves so
    // the filter still works before the next scan (usually empty → the
    // role UI stays hidden, which is the correct pre-roles behaviour).
    owners: owners.length > 0 ? owners : deriveOwners(songs),
    total: typeof m.total === 'number' ? m.total : songs.length,
    // Pre-source manifest (or a hand-edited meta.json that got scanned):
    // every consumer may assume `source` is either a usable link or
    // null, because it is settled here.
    songs: songs.map((song) => ({
      ...song,
      source: normalizeSongSource(song.source) as SongSource | null,
      addedAt: typeof song.addedAt === 'number' ? song.addedAt : 0,
    })),
  }
}

function deriveOwners(songs: Song[]): Owner[] {
  const counts = new Map<string, number>()
  for (const s of songs) {
    const name = s.owner?.trim()
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN')
  )
}

export function readManifest(): Manifest {
  try {
    return scopeToGuest(
      normalize(JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf-8')))
    )
  } catch (error) {
    console.error('Failed to read manifest, run `npm run scan` first:', error)
    return EMPTY
  }
}

// The guest instance is locked to one 角色. Scoping HERE — the single
// choke point every server consumer already reads through — is what
// makes the lock hold everywhere at once: the grid, the 角色 filter
// (one role left → it hides itself), 随便弹, 下一首/随机, the song
// page's notFound() on a direct URL, and the image route's allowlist.
// The alternative is one `if (guest)` per feature, and the one that
// gets forgotten is the one that hands a friend someone else's library.
function scopeToGuest(manifest: Manifest): Manifest {
  const only = guestOwner()
  if (!only) return manifest
  const songs = manifest.songs.filter((s) => s.owner === only)
  return {
    ...manifest,
    owners: manifest.owners.filter((o) => o.name === only),
    total: songs.length,
    songs,
  }
}

// Distinct artist names already in the library — folded into the
// title-parsing vocabulary so re-importing a known artist (even one
// not in the hardcoded ARTISTS table) prefills with high confidence.
export function libraryArtists(): string[] {
  const seen = new Set<string>()
  for (const s of readManifest().songs) {
    const a = s.artist?.trim()
    if (a) seen.add(a)
  }
  return Array.from(seen)
}

// How many songs were imported from each tab site (by display name) —
// the search ranking's learned site affinity: where the sheets that
// made it into the library tend to come from.
export function librarySiteCounts(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const s of readManifest().songs) {
    const site = s.source?.site
    if (site) counts[site] = (counts[site] ?? 0) + 1
  }
  return counts
}

export function findSong(
  manifest: Manifest,
  category: string,
  name: string
): Song | undefined {
  return manifest.songs.find(
    (s) => s.category === category && s.name === name
  )
}
