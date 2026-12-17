// ============================================================
// reco-seen.mjs — which suggestions you have already laid eyes on.
//
// data/reco-seen.json:
//   { "owners": { "小红": { "keys": { "<candidateKey>": <at> } } } }
//
// WHY THIS EXISTS
//
// 找新歌 was entirely passive: it never spoke unless clicked, so a
// refresh that surfaced four songs worth learning looked exactly like
// one that surfaced nothing. The fix is a badge on the button — but a
// badge needs an answer to "new SINCE WHAT", and until now nothing on
// disk remembered that anything had ever been shown.
//
// Deliberately NOT the same thing as feedback. A verdict is a judgement
// you made; this is only the fact that a card crossed your eyes. They
// have to stay separate, or "I saw it and moved on" would start
// silencing songs the way 「以后再说」 does — and the panel would train
// you to avoid opening it.
//
// Per 角色, like everything else here: what one 角色 has seen says
// nothing about what another has.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'

const SEEN_FILE = path.join(process.cwd(), 'data', 'reco-seen.json')

// Bounded so the file can't grow forever. Comfortably larger than the
// whole candidate pool (~740 for a heavy 网易云 account), so in practice
// nothing is ever evicted; if it is, the oldest entries go first and
// the worst outcome is a song counting as new twice.
export const MAX_SEEN_KEYS = 2000

export function readSeen() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf-8'))
    const owners = parsed?.owners
    return { owners: typeof owners === 'object' && owners !== null ? owners : {} }
  } catch {
    return { owners: {} } // nobody has opened the panel yet
  }
}

let writeSeq = 0
export function writeSeen(seen) {
  fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true })
  const tmp = `${SEEN_FILE}.${process.pid}.${writeSeq++}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(seen, null, 2))
  fs.renameSync(tmp, SEEN_FILE)
}

export function seenKeysFor(seen, owner) {
  const keys = owner ? seen?.owners?.[owner]?.keys : null
  return new Set(keys && typeof keys === 'object' ? Object.keys(keys) : [])
}

// Record a batch of keys as seen. Re-seeing a key refreshes its
// timestamp, so the eviction order is genuinely least-recently-shown
// rather than first-ever-shown.
export function markSeen(seen, owner, keys, now) {
  const existing = seen?.owners?.[owner]?.keys ?? {}
  const merged = { ...existing }
  for (const key of keys ?? []) {
    if (typeof key === 'string' && key) merged[key] = now
  }
  const entries = Object.entries(merged)
  const kept =
    entries.length <= MAX_SEEN_KEYS
      ? merged
      : Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN_KEYS))
  return { ...seen, owners: { ...seen.owners, [owner]: { keys: kept } } }
}
