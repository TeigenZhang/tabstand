// ============================================================
// recommend.mjs — scoring for 找新歌. Pure functions only: no fs, no
// network, no clock of its own (`now` is passed in). Everything that
// decides WHICH song gets suggested lives here so it can be unit-tested
// and tuned without running a single network call.
//
// The model in one line:
//
//   你的谱库就是标注数据集。
//
// The songs you chose to learn and play are the positive samples: they
// tell us which artists you can carry AND what you actually do with a
// guitar (67 弹唱 vs 9 指弹 is a different person from the reverse).
// Every「唱不上去」narrows it further. No ML, no embeddings, no
// vocal-range guesswork 网易云 can't actually answer.
//
// The one thing listening data is BAD at: play count measures time in
// your ears, not desire to perform. Hours of coding-background 纯音乐
// out-counts the song you'd actually pick up a guitar for. That's why
// raw plays are only one signal among four, and why an optional
// genre classification (see song-meta.mjs) can veto whole categories
// — 纯钢琴, 古典, DJ — that no play count would ever disqualify.
//
// LANGUAGE works the same way, and is read out of the same dataset.
// Whether you can sing a song is not a matter of degree — you either
// have the language or you don't — so it is a GATE, not a weight. The
// library answers it without being asked: 89 弹唱 sheets, zero words
// of Japanese, three in English. What the gate must never do is guess
// on thin evidence, so `inferSingableLanguages` refuses to speak below
// MIN_LANG_SAMPLE, and whatever the user states outright overrides it.
// ============================================================
import { SINGABLE_LANGS } from './lang.mjs'
import { artistHeat } from './listen-heat.mjs'
import { artistKey, artistKeys, titleKey } from './text.mjs'

// Contribution of each signal to the final score. Tunable per install
// via data/recommend-weights.json; these are the defaults.
export const DEFAULT_WEIGHTS = {
  // How much you actually play it (recency-weighted). Raised from 0.28
  // when the signal changed from "this week" to "the last ~4 months":
  // tuned on real data so a song played 11 times last month outranks a
  // 红心 by a familiar artist that hasn't been played at all.
  listen: 0.45,
  liked: 0.1, // 红心
  // You've been playing this ARTIST lately, across several songs — the
  // signal that lifts a band you just discovered before any one of
  // their songs has piled up plays.
  recentArtist: 0.1,
  artist: 0.3, // artist affinity — the "can I carry it" proxy
  category: 0.32, // does this kind of song match what your library IS
  saturation: -0.15, // you already own ≥ SATURATION_AT songs by them
  artistRejectedOnce: -0.15, // one「音太高」against this artist
  artistRejectedTwice: -0.35, // two or more — likely out of your range
  // 「不是我的菜」 is a weaker claim than 「唱不上去」 and generalizes
  // less: taste varies song to song within one artist's catalogue,
  // range does not. Same shape, a third of the bite.
  artistDislikedOnce: -0.05,
  artistDislikedTwice: -0.12,
}

// Owning this many by one artist starts damping further suggestions,
// so 找新歌 doesn't degenerate into "ten more 赵雷".
export const SATURATION_AT = 3

// 「以后再说」is a snooze, not a veto — it comes back next season.
export const LATER_COOLDOWN_MS = 90 * 24 * 60 * 60 * 1000

// Recent heat (decayed plays, see listen-heat.mjs) and all-time plays
// live on different scales, so each is normalized against its OWN top
// song first, then blended. Recent = "what I want to sing now",
// all-time = "what stuck". Tilted toward recent: that is the question
// 找新歌 answers.
const RECENT_SHARE = 0.7

// A candidate cached before heat existed falls back to its week plays,
// so an old recommendations.json still ranks sensibly until refreshed.
const heatOf = (c) => (Number.isFinite(c.heat) ? c.heat : Number(c.weekPlays) || 0)

// Owning ONE song by an artist used to score the same as owning five,
// which is how a single 指弹 track by one fingerstyle player gave
// their whole discography top marks. Graded instead: a floor high enough that any
// owned artist beats a stranger, rising to full marks around
// ARTIST_FULL_AT songs.
const ARTIST_FLOOR = 0.6
const ARTIST_FULL_AT = 4
// One hop out (网易云 相似歌手) — real signal, but weaker than
// evidence you already play them.
const ARTIST_SIMILAR = 0.35

// How much library a language verdict costs. Below this many 弹唱
// sheets with a known language, the library simply hasn't said enough
// to be allowed to veto anything — a fresh install must not open to an
// empty panel because its first four songs happened to be Mandarin.
export const MIN_LANG_SAMPLE = 8

// And how many sheets it takes for ONE language to count as yours. Two,
// not one: a single sheet is as easily a misclassification or a
// one-off as it is a language you sing.
export const MIN_LANG_SONGS = 2

// At most this many songs by one artist in a returned list. Without it
// the top of the list is three tracks by whoever you happened to heart
// most — technically well-scored, useless as a menu. Songs you put in
// your 想弹的歌 playlist are exempt: if you queued three by one artist,
// you meant all three.
export const MAX_PER_ARTIST = 2

// SONG identity: title+artist with version suffixes collapsed, so
// 「晴天」 and 「晴天 (Live)」 are one song. That is what feedback and
// library dedupe want — 「唱不上去」 applies to every pressing, and
// owning one version means owning the song.
export const candidateKey = (title, artist) => `${titleKey(title)}|${artistKey(artist)}`

// RECORDING identity: the exact track. Collapsing versions is wrong for
// anything that describes a specific recording —
//   · genre — 「晴天 - 伴奏」 is an instrumental, the original is not,
//     and letting one inherit the other's class either hides a good
//     song or lets a backing track through the 'skip' gate;
//   · intent — you added a particular track to the playlist, and
//     pinning some remix you never chose is not what you asked for.
// Falls back to the song key when a source carries no id.
export const trackKey = (track) =>
  track?.id !== undefined && track?.id !== null && track?.id !== ''
    ? `id:${track.id}`
    : `k:${candidateKey(track?.title, track?.artist)}`

// ------------------------------------------------------------
// Library index — what you already own
// ------------------------------------------------------------

// `affinityOwner` scopes the TASTE signal to one 角色 while dedupe stays
// house-wide. The split is deliberate:
//   · dedupe — a sheet on disk is a sheet on disk. tabstand shows every
//     song to everyone (the 角色 filter is a view, not a wall), so
//     re-scraping one your bandmate already imported just creates a
//     duplicate directory. Whole library.
//   · affinity / saturation — "can I sing this" is answered by MY
//     repertoire, not my bandmate's. Their 周杰伦 collection says
//     nothing about my range. Current 角色 only.
// Passing null (a single-role library, or an explicit whole-house view)
// uses everything for both.
export function buildLibraryIndex(songs, { affinityOwner = null } = {}) {
  const byTitle = new Map() // titleKey → Set<artistKey>
  const artistCounts = new Map() // artistKey → songs owned by affinityOwner
  for (const s of songs ?? []) {
    const t = titleKey(s.title ?? s.name)
    const keys = artistKeys(s.artist)
    if (t) {
      if (!byTitle.has(t)) byTitle.set(t, new Set())
      // A song credited to several artists is owned under every one
      const bucket = byTitle.get(t)
      if (keys.length === 0) bucket.add('')
      for (const k of keys) bucket.add(k)
    }
    if (affinityOwner !== null && s.owner !== affinityOwner) continue
    // Saturation counts the primary artist only — a guest feature
    // shouldn't make it look like you own three of their songs
    const primary = keys[0]
    if (primary) artistCounts.set(primary, (artistCounts.get(primary) ?? 0) + 1)
  }
  return { byTitle, artistCounts }
}

// Same title, and an artist that doesn't contradict. EVERY credited
// artist on both sides is compared: 「白羊 - 徐秉龙/沈以诚」 must match
// the library's 「白羊 - 沈以诚」. A blank artist on either side counts
// as a match — a same-titled song you already own is worth skipping
// even if one side never recorded who sang it.
export function inLibrary(index, title, artist) {
  const owners = index.byTitle.get(titleKey(title))
  if (!owners) return false
  const keys = artistKeys(artist)
  if (keys.length === 0) return true // unknown artist → assume it's the one we own
  for (const owned of owners) {
    if (!owned) return true
    for (const a of keys) {
      if (owned === a || owned.startsWith(a) || a.startsWith(owned)) return true
    }
  }
  return false
}

// ------------------------------------------------------------
// Feedback index — what you've already judged
// ------------------------------------------------------------

// feedback: { entries: { <candidateKey>: { verdict, at, artist } } }
// verdict ∈ 'cantSing' | 'later'
//
// There is deliberately no "imported" verdict. Accepting a suggestion
// only OPENS the import flow — the user may never finish it — and a
// verdict written on the click would bury a song that never landed.
// The library index answers "do I have this" from what's on disk,
// which is the only honest source.
//
// WHY THERE ARE FOUR WAYS TO SAY NO
//
// There used to be one button, 「唱不上去」, and it meant four different
// things: the key is too high, I don't speak that language, I just
// don't like it, and this isn't guitar music at all. All four did the
// same thing — bury the song, dent the artist — and only the first one
// deserved it. Pressing it on a Japanese pop song taught the system to
// demote its artist — whose other song may well sit in the library as
// a fingerstyle sheet.
//
// A rejection is only worth collecting if it GENERALIZES, and each of
// these generalizes somewhere different:
//
//   tooHigh    → this song, and evidence about this artist's range
//   wrongLang  → the language gate (handled by the API, not here: it
//                edits what you can sing, which outlives this song)
//   notMyTaste → this song, and a light hint about the artist
//   notGuitar  → the classifier's label (also the API's job — a user
//                correction of a machine label, permanent)
//   later      → nothing; come back next season
//
// So the ones with a lasting effect elsewhere leave only a block here.
// Applying an artist penalty on top would charge the artist twice for
// a verdict that was never about them.

// Every verdict that permanently removes a song from the pool.
// 'cantSing' is the pre-split name for 'tooHigh' and is still honoured:
// verdicts persist for years, and a stored judgement must not silently
// stop applying because the vocabulary grew.
export const BLOCKING_VERDICTS = ['tooHigh', 'wrongLang', 'notMyTaste', 'notGuitar', 'cantSing']

// The ones that say something about the ARTIST, not just the song.
const RANGE_VERDICTS = new Set(['tooHigh', 'cantSing'])
const TASTE_VERDICTS = new Set(['notMyTaste'])

export function buildFeedbackIndex(feedback, now) {
  const blocked = new Set()
  const artistRejections = new Map()
  const artistDislikes = new Map()
  const entries = feedback?.entries ?? {}
  const bump = (map, artist) => {
    const a = artistKey(artist)
    if (a) map.set(a, (map.get(a) ?? 0) + 1)
  }
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== 'object') continue
    // Verdicts persist for years; the key scheme may not. Each entry
    // stores the title and artist it was made about, so the key is
    // re-derived on read and BOTH forms are blocked — an old file keeps
    // working after a normalization change (e.g. 「押尾コータロー」 used
    // to lose its kana) without a migration step, and a change we make
    // next year is free too.
    const keys = entry.title ? [key, candidateKey(entry.title, entry.artist)] : [key]
    if (BLOCKING_VERDICTS.includes(entry.verdict)) {
      for (const k of keys) blocked.add(k)
      if (RANGE_VERDICTS.has(entry.verdict)) bump(artistRejections, entry.artist)
      else if (TASTE_VERDICTS.has(entry.verdict)) bump(artistDislikes, entry.artist)
    } else if (entry.verdict === 'later') {
      if (now - (Number(entry.at) || 0) < LATER_COOLDOWN_MS) {
        for (const k of keys) blocked.add(k)
      }
    }
  }
  return { blocked, artistRejections, artistDislikes }
}

// ------------------------------------------------------------
// Ranking
// ------------------------------------------------------------

// Share of your library that is 弹唱 vs 指弹, from the manifest. A
// candidate's kind is scored against it, so the mix tunes itself: a
// 67-弹唱 / 9-指弹 library rates a vocal song 0.88 and an instrumental
// 0.12, and a fingerstyle player's library flips that automatically.
// Empty library → neutral 0.5 either way rather than a fake verdict.
export function categoryMix(songs) {
  let sing = 0
  let inst = 0
  for (const s of songs ?? []) {
    if (s.category === 'fingerstyle') inst++
    else sing++
  }
  const total = sing + inst
  if (total === 0) return { sing: 0.5, inst: 0.5 }
  return { sing: sing / total, inst: inst / total }
}

// ------------------------------------------------------------
// Language — what you can actually open your mouth and sing
// ------------------------------------------------------------

// Count the owner's 弹唱 sheets by sung language. 指弹 is skipped
// outright: an instrumental has no words, so an arrangement of a
// Japanese song is evidence about your FINGERS, not your Japanese —
// and counting it would hand a language to someone who has never sung
// a syllable of it.
//
// `langOf(song)` is supplied by the caller because the manifest itself
// carries no language: it comes from the same classifier cache the
// candidates use, which keeps both sides of the comparison labelled by
// one and the same judge.
export function countLibraryLanguages(songs, langOf) {
  const counts = {}
  for (const s of songs ?? []) {
    if (s.category === 'fingerstyle') continue
    const lang = langOf(s)
    if (!lang || lang === 'none' || !SINGABLE_LANGS.includes(lang)) continue
    counts[lang] = (counts[lang] ?? 0) + 1
  }
  return counts
}

// The DEFAULT answer to "which languages do you sing", read off the
// library. Returns null — meaning "no opinion, gate nothing" — rather
// than a guess whenever the evidence is thin:
//   · fewer than MIN_LANG_SAMPLE labelled 弹唱 sheets: a new library,
//     or one nobody has classified yet. Silence beats a veto.
//   · no language clearing MIN_LANG_SONGS: nothing here is a pattern.
// Never returns an empty list; an empty gate would show nothing at all,
// which is the one outcome worse than showing something unsingable.
export function inferSingableLanguages(counts) {
  const total = Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0)
  if (total < MIN_LANG_SAMPLE) return null
  const langs = SINGABLE_LANGS.filter((l) => (counts[l] ?? 0) >= MIN_LANG_SONGS)
  return langs.length > 0 ? langs : null
}

// candidates: [{ id, title, artist, artistIds, picUrl, weekPlays, allPlays, liked,
//               heat, recentPlays, lastPlayedAt }]
//              heat = decayed recent plays (listen-heat.mjs); absent on
//              caches from before it existed
// simiArtists: Set<artistKey> — one hop out from the library's artists
// meta:        { <candidateKey>: { kind: 'sing'|'inst'|'skip', note } }
//              genre classification; a key absent from the map is
//              simply unclassified
// intentKeys:  Set<candidateKey> — songs you put in your 想弹的歌
//              playlist. The only signal that is actual stated intent
//              rather than inference, so it outweighs everything else.
// singableLanguages:
//              Set<lang> | null — languages you can sing. null gates
//              nothing. A GATE and not a weight: no amount of play
//              count makes a language you don't speak singable.
export function rankCandidates({
  candidates = [],
  libraryIndex,
  feedbackIndex,
  simiArtists = new Set(),
  meta = {},
  intentKeys = new Set(),
  singableLanguages = null,
  mix = { sing: 0.5, inst: 0.5 },
  weights = DEFAULT_WEIGHTS,
  limit = Infinity,
  maxPerArtist = MAX_PER_ARTIST,
  // Show only candidates whose genre is actually known. Classification
  // covers the head of the list; without this a never-classified song
  // from further down floats into the slots freed by the ones we threw
  // out, and a 纯钢琴 track lands on a guitar recommendation card.
  requireKind = false,
}) {
  const w = { ...DEFAULT_WEIGHTS, ...weights }

  // Pass 1: drop everything you own, have vetoed, or have snoozed
  const live = candidates.filter((c) => {
    if (!c?.title) return false
    if (inLibrary(libraryIndex, c.title, c.artist)) return false
    if (feedbackIndex.blocked.has(candidateKey(c.title, c.artist))) return false
    return true
  })

  // Listen score is relative to this run's top listener — absolute play
  // counts mean nothing across accounts (300 plays is a lot for some
  // people, a slow week for others).
  const recent = (c) => Math.log1p(heatOf(c))
  const all = (c) => Math.log1p(Number(c.allPlays) || 0)
  const maxRecent = live.reduce((m, c) => Math.max(m, recent(c)), 0) || 1
  const maxAll = live.reduce((m, c) => Math.max(m, all(c)), 0) || 1
  const listenScore = (c) =>
    RECENT_SHARE * (recent(c) / maxRecent) + (1 - RECENT_SHARE) * (all(c) / maxAll)

  // From EVERY candidate, owned ones included: replaying songs you've
  // already learned is still evidence you're into that artist now.
  const recentArtists = artistHeat(candidates.map((c) => ({ ...c, heat: heatOf(c) })))

  const scored = []
  for (const c of live) {
    const key = candidateKey(c.title, c.artist) // the song
    const tkey = trackKey(c) // this particular recording
    const a = artistKey(c.artist)

    // Stated intent overrides every inference below it, including the
    // genre gate: if you deliberately queued a song to learn, a
    // classifier calling it 'skip' is the thing that's wrong, not you.
    const intent = intentKeys.has(tkey)

    // Genre. 'skip' is a hard drop — no play count should be able to
    // put a Chopin nocturne on a guitar card. Unclassified is dropped
    // too when the caller demands a verdict.
    const kind = meta[tkey]?.kind ?? null
    const lang = meta[tkey]?.lang ?? null
    if (!intent) {
      if (kind === 'skip') continue
      if (!kind && requireKind) continue
      // Language gate. Applies to anything with a voice on it — 'inst'
      // is exempt because nobody sings a fingerstyle arrangement, and
      // an unlabelled language is never gated (we drop what we KNOW is
      // unsingable, never what we merely failed to check). Stated
      // intent skips it entirely: if you queued a Japanese song
      // yourself, you have answered the question.
      if (singableLanguages && kind !== 'inst' && lang && lang !== 'none') {
        if (!singableLanguages.has(lang)) continue
      }
    }
    // How well this KIND of song matches what your library actually is
    const category = kind === 'inst' ? mix.inst : kind === 'sing' ? mix.sing : 0.5

    // Affinity looks at every credited artist: a duet with someone you
    // already sing is still a strong signal, whichever slot they're in.
    // Graded by how many you own — one track is a hint, five is proof.
    const keys = artistKeys(c.artist)
    const owned = keys.reduce((m, k) => Math.max(m, libraryIndex.artistCounts.get(k) ?? 0), 0)
    const artistHit =
      owned > 0
        ? ARTIST_FLOOR +
          (1 - ARTIST_FLOOR) * Math.min(1, Math.log1p(owned - 1) / Math.log1p(ARTIST_FULL_AT - 1))
        : keys.some((k) => simiArtists.has(k))
          ? ARTIST_SIMILAR
          : 0
    const listen = listenScore(c)
    const liked = c.liked ? 1 : 0
    const recentArtist = keys.reduce((m, k) => Math.max(m, recentArtists.get(k) ?? 0), 0)

    const rejections = keys.reduce(
      (m, k) => Math.max(m, feedbackIndex.artistRejections.get(k) ?? 0),
      0
    )
    const dislikes = keys.reduce(
      (m, k) => Math.max(m, feedbackIndex.artistDislikes?.get(k) ?? 0),
      0
    )
    const rejectionPenalty =
      (rejections >= 2 ? w.artistRejectedTwice : rejections === 1 ? w.artistRejectedOnce : 0) +
      (dislikes >= 2 ? w.artistDislikedTwice : dislikes === 1 ? w.artistDislikedOnce : 0)
    const saturationPenalty = owned >= SATURATION_AT ? w.saturation : 0

    const score =
      w.listen * listen +
      w.liked * liked +
      w.artist * artistHit +
      w.recentArtist * recentArtist +
      w.category * category +
      saturationPenalty +
      rejectionPenalty

    scored.push({
      key,
      intent,
      id: c.id ?? null,
      title: c.title,
      artist: c.artist ?? '',
      picUrl: c.picUrl ?? null,
      weekPlays: Number(c.weekPlays) || 0,
      allPlays: Number(c.allPlays) || 0,
      // Estimated plays in the recent window (undecayed) — what the card
      // says. The ranking itself uses the decayed heat.
      recentPlays: Number(c.recentPlays) || Number(c.weekPlays) || 0,
      lastPlayedAt: Number(c.lastPlayedAt) || null,
      liked: Boolean(c.liked),
      score,
      // Why this song, in the shape the card renders. Explaining the
      // suggestion is what makes it trustworthy enough to act on.
      note: meta[tkey]?.note || undefined,
      // Why this song, in the shape the card renders. Explaining the
      // suggestion is what makes it trustworthy enough to act on.
      why: {
        ownedByArtist: owned,
        artistHit: owned > 0 ? 'library' : artistHit > 0 ? 'similar' : 'none',
        recentArtist: Math.round(recentArtist * 100) / 100,
        kind,
        lang,
        intent,
        damped: saturationPenalty < 0 || rejectionPenalty < 0,
      },
    })
  }

  // 想弹的歌单 is a hard tier, not a bonus. Every other signal is
  // INFERRED from listening; this one you stated. A weight big enough to
  // beat the sum of all the others would be a lie dressed as a number —
  // and it still wouldn't guarantee the ordering the feature promises.
  //
  // Within each tier: score desc, then plays, then title — a re-run with
  // unchanged inputs must produce an unchanged list.
  scored.sort(
    (x, y) =>
      Number(y.intent) - Number(x.intent) ||
      y.score - x.score ||
      y.recentPlays + y.allPlays - (x.recentPlays + x.allPlays) ||
      x.title.localeCompare(y.title, 'zh-CN')
  )
  // One card per SONG, BEFORE the artist cap. The pool routinely holds
  // several recordings of one song (「离人」 and 「离人(Live)」, a demo
  // and the release), and merging is keyed on track id so they all
  // reach here. Capping first would let two recordings of one song eat
  // both of an artist's slots, and the dedupe would then delete one —
  // costing that artist a genuinely different song AND shortening the
  // list. Whichever ranked highest represents the song; the intent tier
  // sorts first, so an explicitly queued recording always wins.
  const deduped = dedupeBySong(scored)
  const wanted = deduped.filter((s) => s.intent)
  const rest = capPerArtist(
    deduped.filter((s) => !s.intent),
    maxPerArtist
  )
  return [...wanted, ...rest].slice(0, limit)
}

// Collapse multiple recordings of one song, keeping the highest-ranked.
// Expects an already-sorted list.
export function dedupeBySong(sorted) {
  const seen = new Set()
  const out = []
  for (const item of sorted) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    out.push(item)
  }
  return out
}

// Greedy diversity pass. A ranked list is not the same thing as a good
// menu: three tracks by one artist can all score legitimately well and
// still make the panel useless. Taking at most N per artist hands the
// freed slots to the next-best DIFFERENT artist, which is what someone
// deciding "what should I learn next" actually needs to see.
//
// Deliberately simpler than MMR: artist identity is the only similarity
// axis that matters here, and a hard cap is predictable enough to
// reason about — unlike a tuned λ nobody can explain later.
export function capPerArtist(sorted, maxPerArtist = MAX_PER_ARTIST) {
  if (!Number.isFinite(maxPerArtist) || maxPerArtist <= 0) return sorted
  const seen = new Map()
  const kept = []
  for (const item of sorted) {
    const a = artistKey(item.artist)
    // A blank artist can't be clustered — never cap those away
    if (!a) {
      kept.push(item)
      continue
    }
    const n = seen.get(a) ?? 0
    if (n >= maxPerArtist) continue
    seen.set(a, n + 1)
    kept.push(item)
  }
  return kept
}

// Fold extra tracks (the 想弹的歌 playlist) into an existing candidate
// list. Songs already present keep their play counts untouched —
// merging through mergeCharts would zero them, since a playlist entry
// carries no playCount. Songs not present are added with zero plays;
// the intent bonus is what carries them, and it has to, because a song
// you deliberately queued up may well be one you have never streamed.
export function mergeExtraTracks(candidates = [], tracks = [], likedIds = new Set()) {
  // Keyed on the RECORDING, not the song: if history holds 「晴天 - 伴奏」
  // and you queued 「晴天」, the song key would call them the same and
  // drop the one you actually asked for, leaving the backing track
  // pinned in its place. Duplicate recordings of one song collapse
  // later, at display time, keeping whichever ranked highest.
  const seen = new Set(candidates.map((c) => trackKey(c)))
  const out = [...candidates]
  for (const t of tracks) {
    if (!t?.title) continue
    const key = trackKey(t)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: t.id,
      title: t.title,
      artist: t.artist,
      artistIds: t.artistIds ?? [],
      picUrl: t.picUrl ?? null,
      weekPlays: 0,
      allPlays: 0,
      liked: likedIds.has(Number(t.id)),
    })
  }
  return out
}

// Merge the week chart and the all-time chart into one candidate list.
// A song on both keeps both counts — the ranker weighs them differently.
export function mergeCharts(weekTracks = [], allTracks = [], likedIds = new Set()) {
  const byId = new Map()
  const put = (track, field) => {
    const prev = byId.get(track.id)
    if (prev) {
      prev[field] = track.playCount
      // Prefer whichever row carried cover art
      prev.picUrl = prev.picUrl ?? track.picUrl
      return
    }
    byId.set(track.id, {
      id: track.id,
      title: track.title,
      artist: track.artist,
      artistIds: track.artistIds ?? [],
      picUrl: track.picUrl,
      weekPlays: 0,
      allPlays: 0,
      [field]: track.playCount,
      liked: likedIds.has(Number(track.id)),
    })
  }
  for (const t of weekTracks) put(t, 'weekPlays')
  for (const t of allTracks) put(t, 'allPlays')
  return Array.from(byId.values())
}
