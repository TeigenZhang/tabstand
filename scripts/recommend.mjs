// ============================================================
// recommend.mjs — 找新歌 refresh.
// Usage: npm run recommend [-- --owner 我] [--classify-top 150]
//                          [--trigger cli|launchd|web]
//
// Pulls listening history from 网易云, classifies the most promising
// candidates by genre, and writes data/recommendations.json.
//
// It deliberately does NOT hit the tab sites. An earlier version
// searched all six for every candidate to prove a sheet existed; that
// was ~40 songs × 6 sites of scraping per refresh (a good way to get
// the IP blocked) to answer a question that is almost always "yes" for
// the kind of song worth suggesting.
//
// What lands on disk is the CACHE OF NETWORK RESULTS, not the final
// ranking — scoring is re-run at request time so pressing 「唱不上去」
// re-ranks instantly instead of waiting for the next refresh.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { describeSongs, metaEnabled, needsMeta } from './lib/song-meta.mjs'
import {
  accountFor,
  boundOwners,
  readAuth,
  intentPlaylistTracks,
  likedIds,
  monthReport,
  playRecord,
  recentSongs,
  similarArtists,
  songDetail,
} from './lib/netease.mjs'
import {
  buildFeedbackIndex,
  buildLibraryIndex,
  categoryMix,
  countLibraryLanguages,
  inferSingableLanguages,
  mergeCharts,
  mergeExtraTracks,
  trackKey,
  rankCandidates,
} from './lib/recommend.mjs'
import { LANG_LABELS } from './lib/lang.mjs'
import { languagesFor, readPrefs } from './lib/reco-prefs.mjs'
import { beginRun, endRun } from './lib/reco-status.mjs'
import { artistKey } from './lib/text.mjs'
import { defaultOwner } from './lib/config.mjs'
import {
  ledgerTracks,
  monthEndTime,
  monthKey,
  parseMonthReport,
  pruneLedger,
  recordMonth,
  recordRecent,
  songHeat,
} from './lib/listen-heat.mjs'
import { readLedger, writeLedger } from './lib/listen-history.mjs'

const OUTPUT_FILE = path.join(process.cwd(), 'data', 'recommendations.json')
const MANIFEST_FILE = path.join(process.cwd(), 'data', 'manifest.json')
const FEEDBACK_FILE = path.join(process.cwd(), 'data', 'reco-feedback.json')

// How many of your library's artists get a 相似歌手 lookup. One call
// each, and the tail artists (1 song, played once) carry little signal.
const SIMI_ARTIST_LIMIT = 10

// How deep to classify. Classification throws out whole categories
// (纯音乐, 古典, DJ) and caps each artist at two, so the head has to be
// several times the ~30 the panel shows for those slots to refill with
// something good. Cached forever per song, so a second refresh
// classifies only what is new.
const DEFAULT_CLASSIFY_TOP = 150

// Finished months of 月度听歌报告 to keep in the ledger. Matches the
// heat window (~120 days); older months have decayed to near nothing.
const MONTHS_BACK = 3

function parseArgs(argv) {
  const flag = (name) => argv.indexOf(name)
  const value = (name, fallback) => {
    const i = flag(name)
    if (i < 0) return fallback
    const raw = argv[i + 1]
    return raw && !raw.startsWith('--') ? raw : fallback
  }
  return {
    owner: value('--owner', ''),
    // Who asked for this run — 'cli', 'launchd', or 'web'. Recorded in
    // data/reco-status.json so a failure can be read as "the Monday job
    // died" rather than an anonymous error.
    trigger: value('--trigger', 'cli'),
    // `--classify-top 0` disables classification outright, so a missing
    // or unparseable value must be the only thing that falls back to the
    // default — `0 || DEFAULT` would silently spend tokens anyway.
    classifyTop: (() => {
      const raw = value('--classify-top', null)
      if (raw === null) return DEFAULT_CLASSIFY_TOP
      const n = Number(raw)
      return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : DEFAULT_CLASSIFY_TOP
    })(),
  }
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return fallback
  }
}

function writeOutput(payload) {
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true })
  const tmp = `${OUTPUT_FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2))
  fs.renameSync(tmp, OUTPUT_FILE)
}

// ------------------------------------------------------------
// Candidate pool for one 角色
// ------------------------------------------------------------

// Fold this refresh's view of 最近播放 and the finished-month reports
// into the 角色's ledger. Either source failing degrades the heat, not
// the refresh — except an expired login, which fails everything anyway.
async function updateLedger(owner, account, now, warn) {
  let ledger = readLedger(owner)
  try {
    ledger = recordRecent(ledger, await recentSongs(account), now)
  } catch (error) {
    if (error?.needsLogin) throw error
    warn(`最近播放：${error.message}`)
  }
  for (let back = 1; back <= MONTHS_BACK; back++) {
    const endTime = monthEndTime(now, back)
    // A finished month never changes; fetch each one once
    if (ledger.months[monthKey(endTime)]) continue
    try {
      ledger = recordMonth(ledger, parseMonthReport(await monthReport(account, endTime)))
    } catch (error) {
      if (error?.needsLogin) throw error
      warn(`${monthKey(endTime)} 月度报告：${error.message}`)
    }
  }
  ledger = pruneLedger(ledger, now)
  writeLedger(owner, ledger)
  return ledger
}

async function collectCandidates(owner, account, warn) {
  const [week, all] = [await playRecord(account, 1), await playRecord(account, 0)]
  const liked = await likedIds(account)

  const now = Date.now()
  const ledger = await updateLedger(owner, account, now, warn)
  const heat = songHeat(ledger, week, now)

  // A song you played a dozen times last month can be in neither the
  // week nor the all-time top 100 — the ledger brings it in.
  const chartIds = new Set([...week, ...all].map((t) => Number(t.id)))
  const heardOnly = ledgerTracks(ledger, heat).filter((t) => !chartIds.has(t.id))
  const known = new Set([...chartIds, ...heardOnly.map((t) => t.id)])

  // 红心 is a genuine "I love this" signal but arrives as bare ids, and
  // it's an order of magnitude bigger than the charts. Hydrating it
  // widens recall a lot; the ranker keeps these below replayed songs
  // because their listen score is 0.
  const likedOnly = Array.from(liked).filter((id) => !known.has(id))
  const likedTracks = likedOnly.length > 0 ? await songDetail(account, likedOnly) : []

  const candidates = mergeCharts(week, [...all, ...heardOnly, ...likedTracks], liked).map((c) => {
    const h = heat.get(Number(c.id))
    return h
      ? { ...c, heat: h.heat, recentPlays: h.plays, lastPlayedAt: h.lastPlayedAt }
      : { ...c, heat: 0 }
  })

  return {
    candidates,
    liked,
    stats: {
      week: week.length,
      all: all.length,
      liked: liked.size,
      recent: heat.size,
      months: Object.keys(ledger.months).sort(),
    },
  }
}

// One hop out from the artists you already play. Their ids come free
// from the candidate tracks — no extra search calls just to resolve a
// name, and an artist absent from your history simply gets no hop.
async function collectSimilarArtists(account, libraryIndex, candidates) {
  const idByArtist = new Map()
  for (const c of candidates) {
    const a = artistKey(c.artist)
    if (a && !idByArtist.has(a) && c.artistIds?.length) idByArtist.set(a, c.artistIds[0])
  }

  const seeds = Array.from(libraryIndex.artistCounts.entries())
    .filter(([a]) => idByArtist.has(a))
    .sort((x, y) => y[1] - x[1])
    .slice(0, SIMI_ARTIST_LIMIT)

  const names = new Set()
  for (const [a] of seeds) {
    try {
      for (const name of await similarArtists(account, idByArtist.get(a))) {
        const key = artistKey(name)
        // Only the ones you DON'T already own are useful as a hop —
        // owned artists already score higher on their own.
        if (key && !libraryIndex.artistCounts.has(key)) names.add(key)
      }
    } catch {
      // One artist's lookup failing shouldn't sink the refresh
    }
  }
  return Array.from(names)
}

// ------------------------------------------------------------
// Main
// ------------------------------------------------------------

// Feedback is stored per 角色 (see src/lib/recommendServer.ts). A file
// written before partitioning is flat { entries } and belongs to the
// primary user — nobody else could have produced it.
function feedbackFor(owner) {
  const raw = readJson(FEEDBACK_FILE, {})
  const partitioned = raw?.owners?.[owner]?.entries
  if (partitioned) return { entries: partitioned }
  if (raw?.entries && owner === defaultOwner()) return { entries: raw.entries }
  return { entries: {} }
}

// Opt-in intent channel. Add `"intentPlaylists": ["想弹的歌"]` to
// data/netease.json (per account or at top level) and every song you
// drop into that 网易云 playlist jumps the queue.
function intentPlaylists(account) {
  const raw = account.intentPlaylists ?? readAuth().intentPlaylists ?? []
  return Array.isArray(raw) ? raw.map((n) => String(n).trim()).filter(Boolean) : []
}

// ------------------------------------------------------------
// Language — label the library, then read the answer off it
// ------------------------------------------------------------

// The manifest records a title, an artist and 弹唱/指弹 — never a
// language. So the library gets run through the SAME classifier the
// candidates go through, and the counts come back labelled by one and
// the same judge. Anything else would compare a heuristic on one side
// with a model on the other and call the difference a preference.
//
// One-time cost: a hundred sheets is four batched calls, cached
// forever after. Without an OpenRouter key there are no labels at all,
// no counts, and therefore no language gate — same graceful nothing
// the genre filter degrades to.
async function classifyLibraryLanguages(owner, songs, args, warn) {
  const mine = songs.filter((s) => s.owner === owner && s.category !== 'fingerstyle')
  if (mine.length === 0) return {}
  if (!metaEnabled() || args.classifyTop === 0) return {}

  const meta = await describeSongs(mine, {
    keyOf: (s) => trackKey(s),
    onWarn: (message) => {
      console.warn(`   ⚠️  谱库语言标注失败：${message}`)
      warn(`谱库语言标注：${message}`)
    },
  })
  return countLibraryLanguages(mine, (s) => meta[trackKey(s)]?.lang ?? null)
}

const describeLanguages = (langs) =>
  langs === null ? '不限（证据不足或未分类）' : langs.map((l) => LANG_LABELS[l] ?? l).join('、')

async function refreshOwner(owner, args, songs, previousMeta, warn) {
  const account = accountFor(owner)
  if (!account) throw new Error(`角色「${owner}」还没绑定网易云，先跑 npm run netease:login -- --owner ${owner}`)

  console.log(`\n── ${owner}（${account.nickname || account.uid}）`)

  // Dedupe house-wide, score taste against THIS 角色 only — the API
  // re-ranks with the identical split.
  const libraryIndex = buildLibraryIndex(songs, { affinityOwner: owner })
  const mix = categoryMix(songs.filter((s) => s.owner === owner))
  console.log(
    `   你的库：弹唱 ${(mix.sing * 100).toFixed(0)}% · 指弹 ${(mix.inst * 100).toFixed(0)}%`
  )

  // Which languages this 角色 can sing. Stated beats inferred, always:
  // the library is evidence, but 「我不会日语」 is a fact only a person
  // can supply.
  const libraryLangs = await classifyLibraryLanguages(owner, songs, args, warn)
  const inferredLanguages = inferSingableLanguages(libraryLangs)
  const statedLanguages = languagesFor(readPrefs(), owner)
  const singableLanguages = statedLanguages ?? inferredLanguages
  console.log(
    `   能唱的语言：${describeLanguages(singableLanguages)}` +
      `（${statedLanguages ? '你设置的' : '按谱库推断'}` +
      `${Object.keys(libraryLangs).length > 0 ? ' · 谱库 ' + Object.entries(libraryLangs).map(([l, n]) => `${LANG_LABELS[l] ?? l} ${n}`).join('/') : ''}）`
  )

  const { candidates: heard, stats, liked } = await collectCandidates(owner, account, warn)
  console.log(
    `   听歌记录：周榜 ${stats.week} · 总榜 ${stats.all} · 红心 ${stats.liked}` +
      ` · 近 4 个月听过 ${stats.recent}（月报 ${stats.months.join('、') || '无'}）→ 候选 ${heard.length} 首`
  )

  // Stated intent beats every inferred signal. These tracks are FOLDED
  // INTO the candidate pool, not just tagged: a song you queued up to
  // learn may be one you have never actually streamed, and tagging a
  // key that no candidate carries would silently do nothing.
  const intentNames = intentPlaylists(account)
  let intentKeys = []
  let candidates = heard
  if (intentNames.length > 0) {
    const tracks = await intentPlaylistTracks(account, intentNames)
    intentKeys = tracks.map((t) => trackKey(t))
    candidates = mergeExtraTracks(heard, tracks, liked)
    console.log(
      `   想弹的歌单「${intentNames.join('、')}」：${tracks.length} 首（新增 ${candidates.length - heard.length} 首候选）`
    )
  }

  const simiArtists = await collectSimilarArtists(account, libraryIndex, candidates)
  console.log(`   相似歌手：${simiArtists.length} 位`)

  const feedbackIndex = buildFeedbackIndex(feedbackFor(owner), Date.now())
  const rank = (meta, limit) =>
    rankCandidates({
      candidates,
      libraryIndex,
      feedbackIndex,
      simiArtists: new Set(simiArtists),
      intentKeys: new Set(intentKeys),
      // Same gate the API applies, so tokens aren't spent classifying
      // songs the panel would then refuse to show.
      singableLanguages: singableLanguages ? new Set(singableLanguages) : null,
      mix,
      meta,
      limit,
    })

  // Rank once with NO genre data to decide WHAT to spend tokens on, then
  // classify that head. The API re-ranks with the classes folded in.
  //
  // "No genre data" has to be literal. Ranking with the cached labels
  // here scores a known 弹唱 song at mix.sing (~0.9) and an unlabelled one
  // at 0.5, so last run's labelled songs keep the head to themselves and
  // a song first heard this week can never get in: never classified →
  // never shown, forever. Every candidate competes on listening and
  // artist signals alone; already-cached songs cost nothing to re-pick.
  //
  // Everything you've listened to recently rides along regardless of
  // rank. It is the freshest read on "what do I want to sing now", yet a
  // song heard once by an artist you don't own yet scores below a
  // hundred 红心 by artists you do — so the head alone would starve it.
  // It is a few hundred songs at most, classified once and cached
  // forever.
  const meta = { ...previousMeta }
  if (metaEnabled() && args.classifyTop > 0) {
    const all = rank({}, candidates.length)
    const head = [
      ...all.slice(0, args.classifyTop),
      ...all.slice(args.classifyTop).filter((c) => c.recentPlays > 0),
    ]
    // Same completeness test the classifier uses — see needsMeta.
    const fresh = head.filter((c) => needsMeta(meta[trackKey(c)]))
    if (fresh.length > 0) {
      console.log(`   曲风分类：${fresh.length} 首待分类/补标（永久缓存）`)
      const got = await describeSongs(fresh, {
        keyOf: (c) => trackKey(c),
        onWarn: (message) => {
          console.warn(`   ⚠️  分类失败：${message}`)
          warn(`曲风分类：${message}`)
        },
        onUsage: (usage, model, n) =>
          console.log(
            `     ${model} · ${n} 首 · in ${usage.prompt_tokens ?? '?'} / out ${usage.completion_tokens ?? '?'} tokens`
          ),
      })
      Object.assign(meta, got)
    }
    const kinds = Object.values(meta).reduce((m, v) => ({ ...m, [v.kind]: (m[v.kind] ?? 0) + 1 }), {})
    console.log(
      `   曲风分类：弹唱 ${kinds.sing ?? 0} · 指弹 ${kinds.inst ?? 0} · 不适合 ${kinds.skip ?? 0}（已剔除）`
    )
  } else if (!metaEnabled()) {
    console.log('   曲风分类：未配置 OPENROUTER_API_KEY，跳过（纯音乐/古典不会被剔除）')
  }

  return {
    uid: account.uid,
    nickname: account.nickname ?? '',
    fetchedAt: Date.now(),
    stats,
    mix,
    // What the library says about language. The API prefers a stated
    // preference and falls back to this, so the panel can show the
    // default without re-classifying a hundred sheets on every page
    // load. Refreshed here, which is also when an import would have
    // shifted it.
    libraryLangs,
    inferredLanguages,
    simiArtists,
    intentKeys,
    meta,
    candidates,
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  // Everything from here on is recorded, success or failure. A refresh
  // that launchd runs on a Monday morning has no user watching its
  // stderr; data/reco-status.json is how the panel finds out it died
  // instead of quietly serving a month-old cache.
  let targets = args.owner ? [args.owner] : []
  const startedAt = beginRun(targets, args.trigger)
  try {
    const bound = boundOwners()
    if (bound.length === 0) {
      throw new Error('还没有角色绑定网易云账号，先跑 npm run netease:login')
    }
    targets = args.owner ? [args.owner] : bound
    for (const owner of targets) {
      if (!bound.includes(owner)) throw new Error(`角色「${owner}」还没绑定网易云`)
    }

    const manifest = readJson(MANIFEST_FILE, { songs: [] })
    const songs = Array.isArray(manifest.songs) ? manifest.songs : []
    if (songs.length === 0) {
      console.warn('⚠️  manifest 为空，先跑 npm run scan —— 否则无法剔除已入库的歌')
    }
    const previous = readJson(OUTPUT_FILE, { owners: {} })
    const owners = { ...(previous.owners ?? {}) }
    // A run can finish and still be degraded — the classifier being
    // down means this week's songs can't be shown. Recorded alongside
    // ok:true so the panel says so instead of looking merely unchanged.
    const warnings = []
    const warn = (message) => {
      if (!warnings.includes(message)) warnings.push(message)
    }

    for (const owner of targets) {
      try {
        owners[owner] = await refreshOwner(owner, args, songs, owners[owner]?.meta ?? {}, warn)
      } catch (error) {
        // Name the 角色 whose credential died — with several bound
        // accounts, "登录失效" alone doesn't say whose QR to re-scan.
        if (error?.needsLogin) {
          const named = new Error(
            `角色「${owner}」的网易云登录已失效，重新跑 npm run netease:login -- --owner ${owner}`
          )
          named.needsLogin = true
          throw named
        }
        throw error
      }
    }

    writeOutput({ generatedAt: Date.now(), owners })
    endRun({ ok: true, owners: targets, startedAt, trigger: args.trigger, warnings })
    console.log(`\n✅ 已写入 data/recommendations.json（${targets.join('、')}）`)
    console.log('   打开首页 → 「🔭 找新歌」')
  } catch (error) {
    endRun({
      ok: false,
      owners: targets,
      error: error instanceof Error ? error.message : String(error),
      // 'auth' is the one failure the panel offers a fix for; anything
      // else is reported as-is rather than guessed at.
      errorKind: error?.needsLogin ? 'auth' : 'other',
      startedAt,
      trigger: args.trigger,
    })
    throw error
  }
}

main().catch((error) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
})
