import { NextRequest, NextResponse } from 'next/server'
import { checkSameOrigin } from '@/lib/sameOrigin'
import {
  activeLanguages,
  readFeedback,
  withFeedbackLock,
  withMetaLock,
  withPrefsLock,
  writeFeedback,
  type Verdict,
} from '@/lib/recommendServer'
import { SINGABLE_LANGS } from '../../../../../scripts/lib/lang.mjs'
import { readPrefs, setLanguages, writePrefs } from '../../../../../scripts/lib/reco-prefs.mjs'
import { readMetaCache, writeMetaCache } from '../../../../../scripts/lib/song-meta.mjs'
import { trackKey } from '../../../../../scripts/lib/recommend.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const VERDICTS: Verdict[] = ['tooHigh', 'wrongLang', 'notMyTaste', 'notGuitar', 'later']

const MAX_KEY_LEN = 200
const MAX_NAME_LEN = 120

const LANGS = SINGABLE_LANGS as string[]
const readLangPrefs = readPrefs as () => { owners: Record<string, unknown> }
const setLangs = setLanguages as (
  prefs: unknown,
  owner: string,
  languages: string[] | null
) => { owners: Record<string, unknown> }
const writeLangPrefs = writePrefs as (prefs: unknown) => void

interface MetaEntry {
  kind: string
  note?: string
  lang?: string | null
  by?: string
}
const readMeta = readMetaCache as () => Record<string, MetaEntry>
const writeMeta = writeMetaCache as (cache: Record<string, MetaEntry>) => void
const keyOfTrack = trackKey as (track: { id?: unknown; title?: string; artist?: string }) => string

// What a verdict did BEYOND removing the card, so the panel can say it.
// A rule that quietly starts filtering a whole language is exactly the
// kind of invisible cleverness this feature is trying not to be.
type Effect =
  | { kind: 'languageRemoved'; lang: string }
  | { kind: 'languageKept'; lang: string } // refused: it was the last one
  | { kind: 'classifierCorrected' }
  | null

// POST { owner, key, verdict, title?, artist?, id?, lang? }
//
// Records one judgement on a suggestion — and, for two of the verdicts,
// turns it into a rule that outlives the song.
//
// There used to be one way to say no, 「唱不上去」, and it meant four
// different things: the key is too high, I don't speak that language, I
// don't like it, and this isn't guitar music. All four buried the song
// and demoted the artist, which is right for exactly one of them —
// pressing it on a Japanese pop song taught the system to demote its
// artist, whose other song may well be a fingerstyle sheet in the library.
//
// A rejection is only worth collecting if it GENERALIZES, so each
// verdict now generalizes where it belongs:
//
//   tooHigh    → the song, plus evidence about the artist's range
//   wrongLang  → the LANGUAGE GATE. One click retires a whole language
//                instead of one song at a time.
//   notMyTaste → the song, plus a light dent on the artist
//   notGuitar  → the CLASSIFIER'S LABEL. A human who has heard the song
//                outranks a model that has only read its title, so the
//                correction is permanent and never re-asked.
//   later      → nothing lasting; back next season
//
// Verdicts are stored per 角色: what one person can't sing says nothing
// about anyone else, and a shared library must not let A's rejections
// silence B's suggestions.
//
// Passing verdict: null removes the entry (undo). Undo deliberately
// does NOT unwind a language veto or a classifier correction: those are
// standing statements about you and about the song, and they are edited
// where they live (the language chips; another 「不适合吉他」 would be a
// no-op anyway).
export async function POST(req: NextRequest) {
  const crossOrigin = checkSameOrigin(req)
  if (crossOrigin) return crossOrigin

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }

  const { owner, key, verdict, title, artist, id, lang } = (body ?? {}) as Record<string, unknown>

  if (typeof key !== 'string' || !key.trim() || key.length > MAX_KEY_LEN) {
    return NextResponse.json({ error: '缺少歌曲标识' }, { status: 400 })
  }
  if (verdict !== null && !VERDICTS.includes(verdict as Verdict)) {
    return NextResponse.json({ error: `未知反馈：${String(verdict)}` }, { status: 400 })
  }
  // Which 角色 is judging. Required: an unattributed verdict would have
  // to be applied to everyone, which is the cross-talk we're avoiding.
  if (typeof owner !== 'string' || !owner.trim() || owner.length > MAX_NAME_LEN) {
    return NextResponse.json({ error: '缺少角色' }, { status: 400 })
  }
  const who = owner.trim()

  // Read and write inside the lock: judging two cards in quick
  // succession must not let the second request overwrite the first
  // one's verdict with a stale snapshot.
  await withFeedbackLock(() => {
    const feedback = readFeedback()
    const entries = { ...(feedback.owners[who]?.entries ?? {}) }

    if (verdict === null) {
      delete entries[key]
    } else {
      entries[key] = {
        verdict: verdict as Verdict,
        at: Date.now(),
        // The artist is what the 歌手降权 rule reads later, so it has to
        // be stored with the verdict — the candidate list it came from
        // may not survive the next refresh.
        title: typeof title === 'string' ? title.slice(0, MAX_NAME_LEN) : undefined,
        artist: typeof artist === 'string' ? artist.slice(0, MAX_NAME_LEN) : undefined,
      }
    }

    writeFeedback({ ...feedback, owners: { ...feedback.owners, [who]: { entries } } })
  })

  let effect: Effect = null
  if (verdict === 'wrongLang') effect = await retireLanguage(who, lang)
  if (verdict === 'notGuitar') effect = await correctClassifier({ id, title, artist })

  return NextResponse.json({ ok: true, effect })
}

// 「这语言我不会」 — the point of the whole verdict. Subtracts one
// language from what this 角色 sings, so every future suggestion in it
// is gone rather than needing the same click again.
//
// Starting from `活跃集 ?? 全部` matters: when nothing is gating yet,
// "I don't sing Japanese" means "everything except Japanese", which is
// the first real statement the user has made and should be recorded as
// such.
async function retireLanguage(owner: string, lang: unknown): Promise<Effect> {
  if (typeof lang !== 'string' || !LANGS.includes(lang)) return null

  const current = activeLanguages(owner) ?? LANGS
  const next = current.filter((l) => l !== lang)
  // Removing the last one would mean "I sing nothing" and leave a panel
  // of pure 指弹. Block the song, keep the language, and say so.
  if (next.length === 0) return { kind: 'languageKept', lang }

  await withPrefsLock(() => {
    writeLangPrefs(setLangs(readLangPrefs(), owner, next))
  })
  return { kind: 'languageRemoved', lang }
}

// 「这歌不适合吉他」 — a correction of the classifier's label, not a
// judgement about the user. Written into the same cache the model
// writes to, marked `by: 'user'` so no later refresh re-asks or
// overwrites it (see needsMeta in song-meta.mjs).
//
// Keyed on the RECORDING (track id when there is one), exactly like the
// classifier: 「晴天 - 伴奏」 being unsuitable says nothing about 「晴天」.
async function correctClassifier(track: {
  id?: unknown
  title?: unknown
  artist?: unknown
}): Promise<Effect> {
  const key = keyOfTrack({
    id: track.id ?? undefined,
    title: typeof track.title === 'string' ? track.title : '',
    artist: typeof track.artist === 'string' ? track.artist : '',
  })
  if (!key) return null

  await withMetaLock(() => {
    const cache = readMeta()
    const previous = cache[key]
    writeMeta({
      ...cache,
      [key]: {
        kind: 'skip',
        // Keep whatever the model got right; only the verdict is wrong.
        note: previous?.note ?? '',
        lang: previous?.lang ?? null,
        by: 'user',
      },
    })
  })
  return { kind: 'classifierCorrected' }
}
