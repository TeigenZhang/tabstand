// ============================================================
// yopu-bundle.mjs — read the site's rotating constants from the site.
//
// The sheet API wants two values the viewer bundle carries as
// literals: the key the page token is encoded with, and the API
// version `v`. Both rotate with site releases, and a stale key does
// not fail loudly — the server just answers with the trailer, which
// looks exactly like a lapsed login. Hardcoding them meant every
// release broke imports until someone re-read the bundle by hand.
//
// Every view page names its bundle (content-hashed, so the URL IS the
// version), and we already fetch that page for its token. So: read the
// bundle URL off the page, pull the two literals out of it once per
// URL, and fall back to the last values known to work if the bundle
// can't be fetched or its shape has drifted past the patterns below.
// ============================================================

// Last values verified against the live site (2026-12-07, view.es.1e95fb66.js).
export const FALLBACK_CONSTANTS = Object.freeze({
  tokenKey: 'W0IS9_FtQWdHhaLYkDjkxP',
  apiVersion: '4',
})

const BUNDLE_RE = /https:\/\/cdn\.yopu\.co\/js\/view(?:\.es)?\.[0-9a-f]{6,}\.js/

/** The viewer bundle a /view/ page loads, or null. */
export function findViewBundleUrl(html) {
  return BUNDLE_RE.exec(String(html ?? ''))?.[0] ?? null
}

// The page model's token goes through the URL encoder with the key as a
// string literal — minified, e.g. `(u=e.st,u?Un(u,"W0IS…"):u)`.
const TOKEN_KEY_RE = /=\s*\w+\.st\s*,\s*(\w+)\s*\?\s*[\w$]+\(\s*\1\s*,\s*"([^"\\]{8,64})"\s*\)/

// The sheet call's `v:` is either inline (`v:"4"`) or a hoisted const
// (`v:po` … `const po="4"`).
const VERSION_INLINE_RE = /[{,]v:"(\d{1,3})"[,}]/
const VERSION_REF_RE = /[{,]v:([\w$]{1,4})[,}]/g

function extractApiVersion(js) {
  const inline = VERSION_INLINE_RE.exec(js)?.[1]
  if (inline) return inline
  for (const [, name] of js.matchAll(VERSION_REF_RE)) {
    const escaped = name.replace(/\$/g, '\\$')
    const value = new RegExp(`(?:^|[^\\w$])${escaped}="(\\d{1,3})"`).exec(js)?.[1]
    if (value) return value
  }
  return null
}

/** { tokenKey, apiVersion } out of bundle source; a field is null if not found. */
export function extractBundleConstants(js) {
  const source = String(js ?? '')
  return {
    tokenKey: TOKEN_KEY_RE.exec(source)?.[2] ?? null,
    apiVersion: extractApiVersion(source),
  }
}

// ------------------------------------------------------------
// Cache: bundle URL → constants. Content-hashed URLs never change
// meaning, so an entry never needs invalidating; a failed lookup is
// NOT cached, so the next request tries again.
// ------------------------------------------------------------

const MAX_ENTRIES = 8
const cache = new Map()
// The newest constants seen, for calls that have no page to read
// (search) — they share the version with the sheet API.
let latest = FALLBACK_CONSTANTS

export function latestConstants() {
  return latest
}

/**
 * Constants for the bundle a page loads.
 *
 * `fetchText(url)` fetches the bundle source; it's injected so this
 * module stays free of network and cookie concerns.
 */
export async function resolveConstants(html, fetchText) {
  const bundleUrl = findViewBundleUrl(html)
  if (!bundleUrl) return { ...latest, source: 'fallback' }
  const hit = cache.get(bundleUrl)
  if (hit) return { ...hit, source: 'bundle' }

  let found
  try {
    found = extractBundleConstants(await fetchText(bundleUrl))
  } catch {
    return { ...latest, source: 'fallback' }
  }
  if (!found.tokenKey || !found.apiVersion) {
    return {
      tokenKey: found.tokenKey ?? latest.tokenKey,
      apiVersion: found.apiVersion ?? latest.apiVersion,
      source: 'partial',
    }
  }

  const constants = Object.freeze({ tokenKey: found.tokenKey, apiVersion: found.apiVersion })
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value)
  cache.set(bundleUrl, constants)
  latest = constants
  return { ...constants, source: 'bundle' }
}

// The explore page's bundle carries `v` too (its search call), but no
// token key — so it can refresh the version and nothing else.
const EXPLORE_BUNDLE_RE = /https:\/\/cdn\.yopu\.co\/js\/dt-explore(?:\.es)?\.[0-9a-f]{6,}\.js/

/**
 * Re-read `v` from whichever known bundle a page loads, for calls that
 * were answered 426. Returns the new version, or null if none found.
 */
export async function refreshApiVersion(html, fetchText) {
  const page = String(html ?? '')
  const bundleUrl = findViewBundleUrl(page) ?? EXPLORE_BUNDLE_RE.exec(page)?.[0]
  if (!bundleUrl) return null
  let version
  try {
    version = extractApiVersion(await fetchText(bundleUrl))
  } catch {
    return null
  }
  if (!version) return null
  latest = Object.freeze({ ...latest, apiVersion: version })
  return version
}

/** Test hook. */
export function resetBundleCache() {
  cache.clear()
  latest = FALLBACK_CONSTANTS
}
