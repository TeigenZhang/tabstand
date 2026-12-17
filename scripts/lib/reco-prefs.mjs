// ============================================================
// reco-prefs.mjs — what the user STATES about 找新歌, as opposed to
// what tabstand infers.
//
// data/reco-prefs.json:
//   { "owners": { "小红": { "languages": ["zh","en"], "at": 1755… } } }
//
// Everything else in the recommender is inference: your library says
// which artists you carry, your listening says what you want now, the
// classifier says what kind of song it is. Inference is right often
// enough to be useful and wrong often enough to need an override.
//
// "我不会日语" is not an inference. It is a fact about a person, it is
// not going to be discovered from a play count, and the moment the user
// says it out loud it must win over anything computed. That is the only
// thing this file holds: the sentences the user said outright.
//
// Absent file, absent 角色, or `languages: null` all mean the same
// thing — "I haven't said" — and the caller falls back to what the
// library implies. Partitioned per 角色 for the same reason feedback
// is: the languages one person sings say nothing about another's.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { normalizeLanguages } from './lang.mjs'

const PREFS_FILE = path.join(process.cwd(), 'data', 'reco-prefs.json')

export function readPrefs() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf-8'))
    const owners = parsed?.owners
    return { owners: typeof owners === 'object' && owners !== null ? owners : {} }
  } catch {
    return { owners: {} } // never set anything — the common case
  }
}

// The languages this 角色 declared, or null if they never said.
// Re-validated on read: the file is hand-editable, and a typo'd
// language must not silently gate away a third of the list.
export function languagesFor(prefs, owner) {
  if (!owner) return null
  const raw = prefs?.owners?.[owner]?.languages
  if (!Array.isArray(raw)) return null
  const clean = normalizeLanguages(raw)
  // An explicitly empty list would gate away every vocal song and leave
  // a panel of nothing but 指弹 — never what "I sing nothing" means to
  // someone clicking chips off one at a time. Treated as "unset".
  return clean && clean.length > 0 ? clean : null
}

// Atomic: a half-written prefs file would be unreadable JSON, and the
// reader's catch would silently drop a preference the user just set.
let writeSeq = 0
export function writePrefs(prefs) {
  fs.mkdirSync(path.dirname(PREFS_FILE), { recursive: true })
  const tmp = `${PREFS_FILE}.${process.pid}.${writeSeq++}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(prefs, null, 2))
  fs.renameSync(tmp, PREFS_FILE)
}

// Set (or clear, with null) one 角色's languages. Returns the new prefs
// object rather than mutating — the caller owns the write.
export function setLanguages(prefs, owner, languages) {
  const clean = languages === null ? null : normalizeLanguages(languages)
  const bucket = clean === null ? {} : { languages: clean, at: Date.now() }
  return {
    ...prefs,
    owners: { ...prefs.owners, [owner]: bucket },
  }
}
