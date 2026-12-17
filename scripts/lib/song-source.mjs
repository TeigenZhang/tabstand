// ============================================================
// song-source.mjs — where an imported sheet came from.
//
// A song's meta.json may record the page it was imported from, so the
// viewer can offer the way back. That value ends up in an href, which
// is why it is validated in ONE place shared by the writer (import
// commit) and the reader (scan → manifest): a rule enforced on the way
// in but not on the way out is not a rule, and meta.json is a plain
// file anyone can hand-edit.
// ============================================================

/**
 * @param {unknown} raw
 * @returns {{ site: string, url: string } | null}
 */
export function normalizeSongSource(raw) {
  if (typeof raw !== 'object' || raw === null) return null
  const { site, url } = /** @type {{ site?: unknown, url?: unknown }} */ (raw)
  if (typeof url !== 'string') return null
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  // http(s) only — a javascript: or data: URL in an href is a script
  // injection, not a link.
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const label = typeof site === 'string' && site.trim() ? site.trim() : parsed.hostname
  return { site: label, url: parsed.href }
}
