import fs from 'node:fs'
import path from 'node:path'

// ============================================================
// yopu-auth.mjs — the logged-in 有谱么 session.
//
// The site now answers anonymous API calls with 401, so every request
// carries the cookie of a real account. That cookie IS the account:
// it lives in data/yopu.json (0600, gitignored) and never goes into
// logs, responses or error messages.
// ============================================================

const AUTH_FILE = path.join(process.cwd(), 'data', 'yopu.json')

// The command must work from wherever the terminal happens to be: a
// bare `npm run` from ~ fails with ENOENT on package.json. The services
// run with the repo as their working directory (launchd plist).
export const YOPU_LOGIN_COMMAND = `cd ${process.cwd()} && npm run yopu:login`
export const YOPU_LOGIN_HINT = `有谱么登录已失效：请在运行服务的机器上执行 ${YOPU_LOGIN_COMMAND}`
export const YOPU_GUEST_REFUSAL = '访客实例不能访问有谱么'

/** The Cookie header for yopu requests. Read per call, so a re-login needs no restart. */
export function readYopuCookie(file = AUTH_FILE) {
  // Read-only is a property of the process, not of the request: even if
  // a route on the public instance is reached, it holds no account.
  if (process.env.TABSTAND_GUEST === '1') throw new Error(YOPU_GUEST_REFUSAL)
  const cookie = readAuth(file)?.cookie
  if (typeof cookie !== 'string' || !cookie.includes('connect.sid=')) {
    throw new Error(YOPU_LOGIN_HINT)
  }
  return cookie
}

function readAuth(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

export function writeYopuAuth(auth, file = AUTH_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
  fs.chmodSync(file, 0o600)
}

// ------------------------------------------------------------
// Rolling session
//
// The site runs a rolling session: every response re-issues
// connect.sid with a fresh 30-day expiry. Dropping those headers left
// us holding the cookie the login wrote, which then lapsed a month
// after login however often it was used — the "登录又失效了" cycle.
// Keeping what the server sends makes the login last as long as the
// tool keeps being used.
// ------------------------------------------------------------

const SESSION_COOKIE = 'connect.sid'
const DAY_SECONDS = 24 * 60 * 60

const parseCookieHeader = (header) =>
  String(header ?? '')
    .split(/;\s*/)
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf('=')
      return at < 0 ? null : [pair.slice(0, at), pair.slice(at + 1)]
    })
    .filter(Boolean)

/** One Set-Cookie line → { name, value, expires (unix seconds) | null, deleted }. */
export function parseSetCookie(line) {
  const [pair, ...attrs] = String(line ?? '').split(/;\s*/)
  const at = pair.indexOf('=')
  if (at <= 0) return null
  const out = { name: pair.slice(0, at).trim(), value: pair.slice(at + 1).trim(), expires: null }
  for (const attr of attrs) {
    const [key, ...rest] = attr.split('=')
    const value = rest.join('=')
    if (/^expires$/i.test(key)) {
      const ms = Date.parse(value)
      if (Number.isFinite(ms)) out.expires = Math.floor(ms / 1000)
    } else if (/^max-age$/i.test(key) && /^-?\d+$/.test(value)) {
      out.expires = Math.floor(Date.now() / 1000) + Number(value)
    }
  }
  out.deleted = out.value === '' || (out.expires !== null && out.expires * 1000 <= Date.now())
  return out
}

/**
 * The stored auth after a response's Set-Cookie lines, or null if
 * nothing worth persisting changed. Pure: no file access.
 *
 * Only cookies we already hold are updated — a response can't plant
 * new names in the account file. A deletion of the session cookie is
 * ignored too: a logout elsewhere is reported by the next request's
 * 401, not by quietly wiping the file here.
 */
export function mergeSessionCookies(auth, setCookieLines) {
  if (!auth || typeof auth.cookie !== 'string') return null
  const jar = new Map(parseCookieHeader(auth.cookie))
  let expires = auth.expires ?? null
  let changed = false
  for (const parsed of (setCookieLines ?? []).map(parseSetCookie)) {
    if (!parsed || parsed.deleted || !jar.has(parsed.name)) continue
    if (jar.get(parsed.name) !== parsed.value) {
      jar.set(parsed.name, parsed.value)
      changed = true
    }
    // Rolling renewals move the expiry on every response; a write per
    // request is noise, a write per day keeps the record honest.
    if (parsed.name === SESSION_COOKIE && parsed.expires !== null) {
      if (!(expires >= parsed.expires - DAY_SECONDS)) changed = true
      if (!(expires >= parsed.expires)) expires = parsed.expires
    }
  }
  if (!changed) return null
  return {
    ...auth,
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
    expires,
    renewedAt: Date.now(),
  }
}

/** Persist whatever a response renewed. Never throws: renewal is best-effort. */
export function renewYopuSession(setCookieLines, file = AUTH_FILE) {
  if (process.env.TABSTAND_GUEST === '1' || !setCookieLines?.length) return false
  try {
    const next = mergeSessionCookies(readAuth(file), setCookieLines)
    if (!next) return false
    writeYopuAuth(next, file)
    return true
  } catch {
    return false
  }
}

/** When the stored session lapses (unix seconds), or null if unknown. */
export function yopuSessionExpiry(file = AUTH_FILE) {
  const expires = readAuth(file)?.expires
  return Number.isFinite(expires) ? expires : null
}
