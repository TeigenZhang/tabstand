import fs from 'node:fs'
import path from 'node:path'
import { readManifest } from '@/lib/manifest'
import {
  buildFeedbackIndex,
  buildLibraryIndex,
  categoryMix,
  rankCandidates,
} from '../../scripts/lib/recommend.mjs'
import { defaultOwner } from '../../scripts/lib/config.mjs'
import { languagesFor, readPrefs } from '../../scripts/lib/reco-prefs.mjs'
import { isRunning, readStatus } from '../../scripts/lib/reco-status.mjs'
import { readSeen, seenKeysFor } from '../../scripts/lib/reco-seen.mjs'

// ============================================================
// 找新歌 — server-side read.
//
// data/recommendations.json is the cache of NETWORK results (listening
// history, genre classification). The ranking itself is re-run here
// on every request against the CURRENT library and the CURRENT
// feedback, which is what makes 「唱不上去」 take effect immediately
// instead of at the next `npm run recommend`.
//
// It's pure CPU over a few hundred candidates — cheaper than the disk
// read that precedes it.
//
// Everything here is scoped to one 角色. In a shared library, one
// person's listening history, verdicts and taste must never surface
// under another's name — that is the entire point of roles.
// ============================================================

const DATA_DIR = path.join(process.cwd(), 'data')
const RECOMMENDATIONS_FILE = path.join(DATA_DIR, 'recommendations.json')
const FEEDBACK_FILE = path.join(DATA_DIR, 'reco-feedback.json')

// Four ways to say no, because 「唱不上去」 used to mean four different
// things and only one of them justified what it did (bury the song,
// dent the artist). Each one now generalizes somewhere it belongs —
// see the comment above buildFeedbackIndex in scripts/lib/recommend.mjs.
//
// 'cantSing' is the pre-split name for 'tooHigh'. Still accepted on
// read so verdicts recorded before the split keep applying; no longer
// written.
//
// No 'imported': accepting a suggestion only opens the import flow, and
// a verdict written at click time would bury a song the user never
// actually imported. The library index answers that from disk instead.
export type Verdict = 'tooHigh' | 'wrongLang' | 'notMyTaste' | 'notGuitar' | 'later'
export type StoredVerdict = Verdict | 'cantSing'

export interface FeedbackEntry {
  verdict: StoredVerdict
  at: number
  title?: string
  artist?: string
}

interface OwnerFeedback {
  entries: Record<string, FeedbackEntry>
}

// Partitioned by 角色: A pressing 「唱不上去」 must not silence the same
// song for B, nor damp that artist in B's ranking.
export interface Feedback {
  owners: Record<string, OwnerFeedback>
}

export interface Recommendation {
  key: string
  id: number | null
  title: string
  artist: string
  picUrl: string | null
  weekPlays: number
  allPlays: number
  recentPlays: number
  lastPlayedAt: number | null
  liked: boolean
  score: number
  note?: string
  why: {
    ownedByArtist: number
    artistHit: 'library' | 'similar' | 'none'
    recentArtist: number
    kind: 'sing' | 'inst' | null
    lang: string | null
    intent: boolean
    damped: boolean
  }
}

interface OwnerCache {
  uid: string
  nickname: string
  fetchedAt: number
  simiArtists?: string[]
  intentKeys?: string[]
  // What the refresh saw. Kept for diagnostics only — ranking recomputes
  // the mix from the live manifest so an import shifts it immediately.
  mix?: { sing: number; inst: number }
  // The library's own language profile, as of the last refresh. Not
  // recomputed per request the way `mix` is: it takes a classifier pass
  // over every sheet, which is a network call, not arithmetic.
  libraryLangs?: Record<string, number>
  inferredLanguages?: string[] | null
  meta?: Record<string, { kind: string; note?: string; lang?: string | null }>
  candidates?: unknown[]
}

// The ranker is plain JS shared with the CLI scripts; this is the one
// place its contract is pinned down for the TypeScript side.
const rank = rankCandidates as (opts: {
  candidates: unknown[]
  libraryIndex: unknown
  feedbackIndex: unknown
  simiArtists: Set<string>
  intentKeys: Set<string>
  singableLanguages: Set<string> | null
  mix: { sing: number; inst: number }
  meta: Record<string, unknown>
  limit: number
  requireKind: boolean
}) => Recommendation[]

const indexLibrary = buildLibraryIndex as (
  songs: unknown[],
  opts?: { affinityOwner: string | null }
) => unknown

const mixOf = categoryMix as (songs: unknown[]) => { sing: number; inst: number }

const statedLanguages = languagesFor as (prefs: unknown, owner: string | null) => string[] | null
const prefs = readPrefs as () => unknown

interface RawStatus {
  running: {
    pid: number
    at: number
    owners?: string[]
    trigger?: string
  } | null
  lastRun: RunRecord | null
}
const status = readStatus as () => RawStatus
const running = isRunning as (status: RawStatus, now?: number) => boolean

const seenStore = readSeen as () => unknown
const seenKeys = seenKeysFor as (seen: unknown, owner: string | null) => Set<string>

// Classification is best-effort by design — a failed OpenRouter call
// must not empty the panel. Below this many strictly-filtered results,
// fall back to the unfiltered ranking: an unclassified suggestion is
// worse than a clean one, but far better than a blank list.
const MIN_STRICT_ITEMS = 8

const readJson = <T,>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T
  } catch {
    return fallback // absent before the first refresh — not an error
  }
}

const isEntryMap = (v: unknown): v is Record<string, FeedbackEntry> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

// Feedback was originally stored as a flat { entries } with no 角色.
// Any such file predates partitioning and belongs to the primary user —
// the only person who could have produced it on a single-role install.
export function readFeedback(): Feedback {
  const raw = readJson<Record<string, unknown>>(FEEDBACK_FILE, {})
  const owners: Feedback['owners'] = {}
  if (isEntryMap(raw.owners)) {
    for (const [name, bucket] of Object.entries(raw.owners as Record<string, unknown>)) {
      const entries = (bucket as OwnerFeedback | undefined)?.entries
      if (isEntryMap(entries)) owners[name] = { entries }
    }
  }
  if (isEntryMap(raw.entries) && Object.keys(raw.entries).length > 0) {
    const primary = defaultOwner() as string
    owners[primary] = { entries: { ...raw.entries, ...(owners[primary]?.entries ?? {}) } }
  }
  return { owners }
}

export const feedbackFor = (feedback: Feedback, owner: string | null): OwnerFeedback =>
  (owner ? feedback.owners[owner] : undefined) ?? { entries: {} }

// Atomic: the API writes this on every button press while a page load
// may be reading it. The temp name carries a per-write counter, not
// just the pid — two in-flight writes from the same process would
// otherwise share a path and one `renameSync` would hit ENOENT.
let writeSeq = 0
export function writeFeedback(feedback: Feedback): void {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const tmp = `${FEEDBACK_FILE}.${process.pid}.${writeSeq++}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(feedback, null, 2))
  fs.renameSync(tmp, FEEDBACK_FILE)
}

// Read-modify-write on a single JSON file is not safe to interleave:
// tapping 「以后再说」 on two cards in quick succession lets both
// handlers read the same snapshot and the second write drops the
// first verdict. `await req.json()` alone is enough of a yield point
// for that to happen. Every mutation goes through this queue, so the
// sequence is serialized within the process (which is the whole
// server — a single Next.js node instance owns this file).
let feedbackQueue: Promise<unknown> = Promise.resolve()
export function withFeedbackLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = feedbackQueue.then(fn, fn)
  // Swallow rejections in the chain itself so one failed write doesn't
  // poison every later one; the caller still sees its own error.
  feedbackQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

// Same reasoning as withFeedbackLock: clicking three language chips in
// a row is three read-modify-writes on one small JSON file, and an
// interleaved pair loses a click. Separate queue from feedback — they
// touch different files and shouldn't wait on each other.
let prefsQueue: Promise<unknown> = Promise.resolve()
export function withPrefsLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = prefsQueue.then(fn, fn)
  prefsQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

// Marking cards as seen is a read-modify-write too, and the panel
// fires it right after a load — concurrently with whatever else the
// user is clicking.
let seenQueue: Promise<unknown> = Promise.resolve()
export function withSeenLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = seenQueue.then(fn, fn)
  seenQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

// The genre/language cache is written by the classifier on every
// refresh and, now, by 「这歌不适合吉他」 from the panel. Same guard.
let metaQueue: Promise<unknown> = Promise.resolve()
export function withMetaLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = metaQueue.then(fn, fn)
  metaQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

// Why there is nothing to show — the UI says something useful instead
// of rendering an empty list that looks broken.
export type NotReadyReason =
  | 'unbound' // this 角色 has no 网易云 account bound / no refresh yet
  | 'pickRole' // 全部 view, several 角色 have data — whose would we show?

// The language gate in force, and where it came from. Shipped with
// every response because a filter the user can't SEE is indistinguishable
// from a bug: songs are missing and nothing says why.
export interface LanguageState {
  active: string[] | null // null = gating nothing
  source: 'user' | 'library' | 'none'
  inferred: string[] | null
  counts: Record<string, number> // this 角色's 弹唱 sheets per language
}

export interface RunRecord {
  at: number
  ok: boolean
  owners?: string[]
  error?: string | null
  errorKind?: 'auth' | 'other' | null
  durationMs?: number
  trigger?: string
  warnings?: string[]
}

// Whether the refresh is alive, and how the last one ended. Once a
// scheduled job owns the refresh, "when did this data last update" is
// no longer the same question as "is this data still being updated".
export interface RunStatus {
  running: boolean
  lastRun: RunRecord | null
}

export interface RecommendResult {
  ready: boolean
  reason?: NotReadyReason
  owner: string | null
  owners: string[] // 角色 that have recommendation data
  fetchedAt: number
  items: Recommendation[]
  languages: LanguageState
  status: RunStatus
  // How many of `items` this 角色 has never been shown. Drives the
  // badge on the closed panel — the whole reason 找新歌 can now say
  // something without being clicked first.
  newCount: number
}

// Which languages are gating, and why. Precedence is the whole point:
// what the user SAID beats what the library implies, and the library
// only speaks when it has enough sheets to be worth listening to
// (see inferSingableLanguages). 'none' means nothing is being filtered
// — a fresh install, an unclassified library, or a deliberate 全选.
function languageState(entry: OwnerCache | undefined, target: string | null): LanguageState {
  const inferred = entry?.inferredLanguages ?? null
  const stated = statedLanguages(prefs(), target)
  return {
    active: stated ?? inferred,
    source: stated ? 'user' : inferred ? 'library' : 'none',
    inferred,
    counts: entry?.libraryLangs ?? {},
  }
}

// The language gate currently in force for one 角色, for callers that
// need to EDIT it — 「这语言我不会」 turns one card into a standing rule,
// and to subtract a language you first have to know what the set is.
// Returns null when nothing is gating; the caller decides what
// "everything minus one" means in that case.
export function activeLanguages(owner: string | null): string[] | null {
  const cache = readJson<{ owners?: Record<string, OwnerCache> }>(RECOMMENDATIONS_FILE, {})
  const entry = owner ? cache.owners?.[owner] : undefined
  return languageState(entry, owner).active
}

function runStatus(): RunStatus {
  const raw = status()
  return { running: running(raw), lastRun: raw.lastRun ?? null }
}

export function readRecommendations(owner?: string, limit = 30): RecommendResult {
  const cache = readJson<{ owners?: Record<string, OwnerCache> }>(RECOMMENDATIONS_FILE, {})
  const owners = Object.keys(cache.owners ?? {})

  // A named 角色 resolves to that 角色 or to NOTHING — never to someone
  // else's data. The unnamed (全部) view may only auto-resolve when
  // there is exactly one 角色 with data; with several, showing one
  // person's listening history under a whole-house heading would be a
  // silent leak, so ask which.
  let target: string | null = null
  let reason: NotReadyReason | undefined
  if (owner) {
    if (owners.includes(owner)) target = owner
    else reason = 'unbound'
  } else if (owners.length === 1) {
    target = owners[0]
  } else {
    reason = owners.length === 0 ? 'unbound' : 'pickRole'
  }

  const entry = target ? cache.owners?.[target] : undefined
  if (!entry?.candidates) {
    return {
      ready: false,
      reason: reason ?? 'unbound',
      // Echo the 角色 that was asked for even when it has no data, so
      // the UI can name it and print the right --owner flag
      owner: target ?? owner ?? null,
      owners,
      fetchedAt: 0,
      items: [],
      // Especially here: "nothing to show" and "the Monday refresh died
      // on an expired cookie" look identical without it.
      languages: languageState(entry, target),
      status: runStatus(),
      newCount: 0,
    }
  }

  const manifest = readManifest()
  const meta = entry.meta ?? {}
  const common = {
    candidates: entry.candidates,
    // Dedupe against the whole house, score affinity against this 角色
    libraryIndex: indexLibrary(manifest.songs, { affinityOwner: target }),
    feedbackIndex: buildFeedbackIndex(feedbackFor(readFeedback(), target), Date.now()),
    simiArtists: new Set(entry.simiArtists ?? []),
    intentKeys: new Set(entry.intentKeys ?? []),
    // Read fresh on every request, like feedback: toggling 日语 in the
    // panel must re-rank on the next load, not at the next refresh.
    singableLanguages: (() => {
      const active = languageState(entry, target).active
      return active ? new Set(active) : null
    })(),
    // Recomputed from the CURRENT manifest, not the value the last
    // refresh cached: importing a run of fingerstyle tabs should shift
    // the balance on the next page load, exactly like libraryIndex does.
    mix: mixOf(manifest.songs.filter((s) => !target || s.owner === target)),
    meta,
    limit,
  }

  // Only classified songs are shown, so a never-checked 纯钢琴 track
  // can't float into the slots freed by the ones we threw out. An
  // install with no OpenRouter key has no classes at all, and a run
  // where classification partly failed may not have enough — in both
  // cases the unfiltered list is better than nothing.
  const strict = Object.keys(meta).length > 0 ? rank({ ...common, requireKind: true }) : []
  const items =
    strict.length >= Math.min(limit, MIN_STRICT_ITEMS)
      ? strict
      : rank({ ...common, requireKind: false })

  // "New" means never shown to THIS 角色 before, not "arrived in the
  // last refresh": a song that was ranked 40th last week and 5th today
  // is genuinely new to the person looking at the list.
  const seen = seenKeys(seenStore(), target)
  return {
    ready: true,
    owner: target,
    owners,
    fetchedAt: entry.fetchedAt ?? 0,
    items,
    languages: languageState(entry, target),
    status: runStatus(),
    newCount: items.filter((i) => !seen.has(i.key)).length,
  }
}
