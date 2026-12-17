// ============================================================
// Library path segments from a catch-all route — validated BEFORE
// they're joined into a filesystem path.
//
// Next decodes each segment, so `%2F` arrives as a literal "/" inside
// one segment: `[cat, song, "../../other/song/1.jpg"]`. Any check that
// reads the raw segments (the 访客 scope check reads the first two)
// then disagrees with the path the filesystem actually opens. So a
// segment may never be able to move the path: no separators, no dot
// segments, no NUL. What passes is already canonical.
// ============================================================

const FORBIDDEN = /[\\/\0]/

/** The segments if every one is a plain name, otherwise null */
export function safeLibrarySegments(segments: readonly string[]): string[] | null {
  if (segments.length === 0) return null
  for (const s of segments) {
    if (!s || s === '.' || s === '..' || FORBIDDEN.test(s)) return null
  }
  return [...segments]
}
