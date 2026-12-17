import type { Song } from '@/lib/manifest'

// ============================================================
// Song media helpers — derive cover image URL and page count
// from a manifest entry. Shared by the song grid and the
// "随便弹" mood picker so both render covers identically.
// ============================================================

const enc = (s: string) => encodeURIComponent(s)

/** Server-side resized forms of a page — see scripts/lib/img-variants */
export type ImgVariant = 'thumb' | 'view'

/**
 * /api/img URL for a library file. `version` names the revision (mtime
 * or song rev) — it's what lets the route cache the image for good.
 */
export function libraryImgUrl(
  segments: string[],
  version: number,
  variant?: ImgVariant
): string {
  const s = variant ? `&s=${variant}` : ''
  return `/api/img/${segments.map(enc).join('/')}?v=${version}${s}`
}

// Cover = first page of the main arrangement, or the first
// version's first page for version-only songs.
export function coverSegments(song: Song): string[] | null {
  if (song.pages.length > 0) return [song.category, song.name, song.pages[0]]
  const ver = song.versions[0]
  if (ver?.pages.length) {
    return [song.category, song.name, 'versions', ver.name, ver.pages[0]]
  }
  return null
}

// Covers are ~200 px cards: the thumb is a tenth of the scan's bytes.
// ?v=rev busts the cache when an edit rewrites pages behind stable names.
export function coverUrl(song: Song, variant: ImgVariant = 'thumb'): string | null {
  const segments = coverSegments(song)
  return segments ? libraryImgUrl(segments, song.rev ?? 0, variant) : null
}

export function pageCount(song: Song): number {
  return song.pages.length || song.versions[0]?.pages.length || 0
}
