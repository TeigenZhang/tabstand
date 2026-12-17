import fs from 'node:fs'
import path from 'node:path'
import {
  LIBRARY_DIR,
  type SongMeta,
  appendImages,
  assertCategory,
  listImages,
  normalizeSongSource,
  rescanManifest,
  safeSegment,
  writeSongMeta,
} from './libraryFs'

// ============================================================
// The one safe path into the library.
//
// Extracted from importServer so that scanned-image imports and
// generated chord sheets land through the SAME code (spec §17.5) —
// conflict detection, disambiguation, atomic rename and manifest
// rescan included. A second implementation would be a second place to
// get "two arrangements silently interleaved" wrong.
//
// Filesystem commits are not transactional. The invariant everything
// here preserves: a song appears complete or not at all, because the
// last step is always a single rename of a fully-assembled directory.
// ============================================================

// Thrown when a commit would mix pages into a song/version that already
// has pages — the UI turns this into an explicit choice (append / make
// it a version / it's a different song) instead of interleaving.
export class CommitConflictError extends Error {
  existingPages: number
  constructor(target: string, existingPages: number) {
    super(`「${target}」已有 ${existingPages} 页`)
    this.name = 'CommitConflictError'
    this.existingPages = existingPages
  }
}

export type CommitMode = 'append' | 'newsong'

export interface CommitTarget {
  category: string
  /** The typed name — the song's display title. */
  title: string
  /** Directory name, disambiguated when a different song shares the title. */
  dirName: string
  songDir: string
  /** Where the pages go: the song dir, or versions/<name>. */
  targetDir: string
  /** Path of targetDir relative to songDir ('.' or 'versions/<v>'). */
  relTarget: string
  isNewSong: boolean
  /** Whether a REAL song already lived here before this commit. */
  songExisted: boolean
}

/**
 * Pick a fresh, path-safe directory for a NEW song whose title collides
 * with one already in the library — the same-title / different-artist
 * case (《姑娘》by 陈楚生 vs 隔壁老樊). Prefers「<title> (<artist>)」,
 * falls back to「<title> (2)」, (3)…. The clean title is preserved
 * separately in meta.title.
 */
function uniqueSongDir(category: string, title: string, artist?: string): string {
  const exists = (dirName: string) => fs.existsSync(path.join(LIBRARY_DIR, category, dirName))
  if (!exists(title)) return title

  const trimmed = artist?.trim()
  if (trimmed) {
    const withArtist = `${title} (${trimmed})`
    // The artist is free-form content; only usable as a path segment
    // when it is actually safe (no slashes / dot-prefix / ..).
    try {
      safeSegment(withArtist)
      if (!exists(withArtist)) return withArtist
    } catch {
      // fall through to the numeric scheme
    }
  }

  for (let i = 2; i < 1000; i++) {
    const candidate = `${title} (${i})`
    if (!exists(candidate)) return candidate
  }
  throw new Error('无法为同名歌生成唯一目录，名字太多了')
}

/** Whether a song dir holds real pages, in its main sheet or any version. */
function hasPagesAnywhere(dir: string): boolean {
  if (listImages(dir).length > 0) return true
  const versionsDir = path.join(dir, 'versions')
  if (!fs.existsSync(versionsDir)) return false
  return fs
    .readdirSync(versionsDir, { withFileTypes: true })
    .some((entry) => entry.isDirectory() && listImages(path.join(versionsDir, entry.name)).length > 0)
}

/**
 * Work out where a commit lands, and refuse an ambiguous one.
 *
 * Throws CommitConflictError when the target already holds pages and
 * the caller has not said what to do about it — otherwise two different
 * arrangements can end up interleaved into one song.
 */
export function resolveCommitTarget(opts: {
  category: string
  name: string
  version?: string
  artist?: string
  mode?: CommitMode
}): CommitTarget {
  const category = assertCategory(opts.category)
  const title = safeSegment(opts.name)
  const version = opts.version ? safeSegment(opts.version) : null

  const isNewSong = opts.mode === 'newsong'
  const dirName = isNewSong ? uniqueSongDir(category, title, opts.artist) : title
  const songDir = path.join(LIBRARY_DIR, category, dirName)
  const relTarget = version && !isNewSong ? path.join('versions', version) : '.'
  const targetDir = path.join(songDir, relTarget)

  const existingPages = listImages(targetDir).length
  if (existingPages > 0 && opts.mode !== 'append' && !isNewSong) {
    throw new CommitConflictError(version ? `${title} · ${version}` : title, existingPages)
  }

  // Keyed off actual page content plus a saved meta.json — never bare
  // dir existence. An empty leftover dir, or an empty versions/<name>/
  // a prior failed commit created, must NOT read as "existing" and rob
  // a new song of its chosen owner on retry.
  const songExisted =
    !isNewSong && (hasPagesAnywhere(songDir) || fs.existsSync(path.join(songDir, 'meta.json')))

  return { category, title, dirName, songDir, targetDir, relTarget, isNewSong, songExisted }
}

/** The meta.json a brand-new song should carry. */
export function buildSongMeta(
  target: CommitTarget,
  opts: { artist?: string; owner?: string; source?: unknown; addedAt?: Date }
): SongMeta {
  const meta: SongMeta = {}
  // Creation time — the 按添加时间 sort key. Only ever set here, so an
  // append or a new version doesn't make an old song look new.
  if (opts.addedAt) meta.addedAt = opts.addedAt.toISOString()
  // title only when the directory had to be disambiguated.
  if (target.dirName !== target.title) meta.title = target.title
  if (typeof opts.artist === 'string' && opts.artist.trim()) meta.artist = opts.artist.trim()
  if (typeof opts.owner === 'string' && opts.owner.trim()) meta.owner = opts.owner.trim()
  // Where it was imported from — only ever set at creation. An append
  // or a new version arriving from a different page must not rewrite
  // what the song says about its own origin.
  const source = normalizeSongSource(opts.source)
  if (source) meta.source = source
  return meta
}

/**
 * Land a fully-assembled build directory as a new song.
 *
 * One rename: the pages, meta.json and any extra sources appear
 * together or not at all. The build dir MUST be on the same filesystem
 * as the library — callers build it inside library/.staging for
 * exactly that reason.
 */
export function landNewSong(buildDir: string, songDir: string): void {
  try {
    fs.mkdirSync(path.dirname(songDir), { recursive: true })
    // Any empty leftover dir (songExisted is false, so it holds no real
    // content) is cleared first so the rename can't hit ENOTEMPTY.
    fs.rmSync(songDir, { recursive: true, force: true })
    fs.renameSync(buildDir, songDir)
  } catch (error) {
    fs.rmSync(buildDir, { recursive: true, force: true })
    throw error
  }
}

/**
 * Add pages to a song that already exists.
 *
 * Owner is never rewritten here, so an import form's default cannot
 * hijack someone else's song; reassignment goes through the edit op.
 */
export function appendToExistingSong(
  target: CommitTarget,
  sourceFiles: string[],
  opts: { artist?: string }
): void {
  appendImages(target.targetDir, sourceFiles)
  // Artist is song-level — written only when supplied, so an append
  // cannot blank existing metadata.
  if (typeof opts.artist === 'string' && opts.artist.trim()) {
    writeSongMeta(target.songDir, { artist: opts.artist })
  }
}

/**
 * Refresh the derived manifest after a landed commit.
 *
 * Reported as a flag rather than thrown: the song IS in the library, so
 * a rescan failure must neither abort the commit (mislabelling a landed
 * song as failed) nor be hidden (masking a stale manifest as success).
 */
export function refreshManifest(): boolean {
  try {
    rescanManifest()
    return true
  } catch {
    return false
  }
}
