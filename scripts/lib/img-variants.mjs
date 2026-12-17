import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import sharp from 'sharp'

// ============================================================
// Image variants — the bytes a weak network actually has to move.
//
// A scan averages ~275 KB and the home grid shows dozens of them as
// 200-px covers; the sheet viewer rarely needs more than ~1600 px of
// width. So every library page has two derived forms:
//
//   thumb  480 px WebP, whole page (CSS crops it)   ≈ 30 KB
//   view   ≤1600 px WebP                            ≈ 130 KB
//
// Generated on first request, then served from a disk cache keyed by
// the source's path + mtime + size. An edit touches mtime (see
// libraryFs), so a stale variant can't outlive the page it came from;
// the superseded entry is deleted on the next write for that page.
//
// Shared by the /api/img route and scripts/warm-images.mjs.
// ============================================================

export const VARIANTS = Object.freeze({
  thumb: Object.freeze({ width: 480, quality: 70 }),
  view: Object.freeze({ width: 1600, quality: 80 }),
})

// Bump when the encoder settings above change: old entries stop
// matching and get replaced page by page
const PIPELINE = 1

export const DEFAULT_CACHE_DIR = path.join(process.cwd(), '.cache', 'img-variants')

// Hard ceiling on cache entries — deleted songs leave orphans behind,
// so once in a while the oldest go (approximate LRU by mtime)
const MAX_ENTRIES = 4000
const LOW_WATER = 3200

const WEBP = 'image/webp'

/** In-flight encodes, so a burst of identical requests encodes once */
const inflight = new Map()

export function isVariant(name) {
  return typeof name === 'string' && Object.hasOwn(VARIANTS, name)
}

/**
 * Bytes for `variant` of the image at `absPath`.
 * contentType === null means "serve the original bytes with the
 * original's MIME": re-encoding didn't make it smaller.
 * Throws when the source can't be read (caller → 404).
 */
export async function getVariant(absPath, variant, { cacheDir = DEFAULT_CACHE_DIR } = {}) {
  if (!isVariant(variant)) throw new Error(`unknown variant: ${variant}`)
  const stat = await fs.promises.stat(absPath)
  const prefix = entryPrefix(absPath, variant)
  const key = `${prefix}${PIPELINE}-${Math.trunc(stat.mtimeMs)}-${stat.size}`

  const hit = await readCached(cacheDir, key, absPath)
  if (hit) return hit

  const pending = inflight.get(key)
  if (pending) return pending
  const job = encodeAndStore(absPath, variant, cacheDir, prefix, key).finally(() =>
    inflight.delete(key)
  )
  inflight.set(key, job)
  return job
}

/**
 * Display size of a page (EXIF rotation applied), or null if unreadable.
 * Reads only the header — cheap enough to call per page per render.
 */
export async function readPageSize(absPath) {
  try {
    const { width, height, orientation } = await sharp(absPath).metadata()
    if (!width || !height) return null
    // Orientations 5–8 are rotated a quarter turn: width/height swap
    return orientation && orientation >= 5 ? { width: height, height: width } : { width, height }
  } catch {
    return null
  }
}

// ------------------------------------------------------------
// internals
// ------------------------------------------------------------

function entryPrefix(absPath, variant) {
  const h = crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 24)
  return `${h}-${variant}-`
}

async function readCached(cacheDir, key, absPath) {
  try {
    return { data: await fs.promises.readFile(path.join(cacheDir, `${key}.webp`)), contentType: WEBP }
  } catch {
    // not a WebP hit — maybe a "keep the original" marker
  }
  try {
    await fs.promises.access(path.join(cacheDir, `${key}.orig`))
    return { data: await fs.promises.readFile(absPath), contentType: null }
  } catch {
    return null
  }
}

async function encodeAndStore(absPath, variant, cacheDir, prefix, key) {
  const source = await fs.promises.readFile(absPath)
  const { width, quality } = VARIANTS[variant]
  const encoded = await sharp(source)
    .rotate() // bake EXIF orientation in — WebP output drops the tag
    .resize({ width, withoutEnlargement: true })
    .webp({ quality })
    .toBuffer()

  const keepOriginal = encoded.length >= source.length
  const result = keepOriginal
    ? { data: source, contentType: null }
    : { data: encoded, contentType: WEBP }
  storeEntry(cacheDir, prefix, keepOriginal ? `${key}.orig` : `${key}.webp`, keepOriginal ? Buffer.alloc(0) : encoded)
  return result
}

// Best-effort: a failed write only means the next request encodes again
function storeEntry(cacheDir, prefix, fileName, bytes) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    const final = path.join(cacheDir, fileName)
    // tmp + rename: the guest instance shares this dir, and a reader
    // must never see a half-written file
    const tmp = `${final}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, bytes)
    fs.renameSync(tmp, final)
    dropSuperseded(cacheDir, prefix, fileName)
  } catch {
    // ignore — see above
  }
}

function dropSuperseded(cacheDir, prefix, keep) {
  const names = fs.readdirSync(cacheDir)
  for (const name of names) {
    if (name !== keep && name.startsWith(prefix) && !name.endsWith('.tmp')) {
      fs.rmSync(path.join(cacheDir, name), { force: true })
    }
  }
  if (names.length > MAX_ENTRIES) pruneOldest(cacheDir)
}

function pruneOldest(cacheDir) {
  const entries = fs
    .readdirSync(cacheDir)
    .map((name) => {
      try {
        return { name, mtime: fs.statSync(path.join(cacheDir, name)).mtimeMs }
      } catch {
        return { name, mtime: 0 }
      }
    })
    .sort((a, b) => a.mtime - b.mtime)
  for (const { name } of entries.slice(0, entries.length - LOW_WATER)) {
    fs.rmSync(path.join(cacheDir, name), { force: true })
  }
}
