// ============================================================
// added-at.mjs — when a song entered the library.
//
// New imports stamp meta.addedAt (ISO) at creation; that is the
// truth, and it survives copying the library to another machine.
// Songs from before the field fall back to their directory's
// creation time — a rename keeps it, which is what we want — and
// to mtime on a filesystem without birthtime. 0 sorts last.
// ============================================================

export function resolveAddedAt(meta, stat) {
  const stamped = typeof meta?.addedAt === 'string' ? Date.parse(meta.addedAt) : NaN
  if (Number.isFinite(stamped)) return stamped
  if (!stat) return 0
  const born = Math.trunc(stat.birthtimeMs || 0)
  return born > 0 ? born : Math.trunc(stat.mtimeMs || 0)
}
