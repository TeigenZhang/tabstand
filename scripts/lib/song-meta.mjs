// ============================================================
// song-meta.mjs — what KIND of song is this, and what does it sound
// like. One batched OpenRouter call per refresh, cached forever
// (a song's genre doesn't change).
//
// STRICTLY OPTIONAL. No OPENROUTER_API_KEY → no classification and no
// blurbs; 找新歌 falls back to listening + artist signals only. The tool
// is open source and self-hosted; nobody should need an LLM account.
//
// WHAT IT IS ASKED, AND WHY THAT EXACT QUESTION
//
// Two bake-offs decided this, both on real library data:
//
//   · "how hard is this to SING" (vocal range) — unreliable. Five
//     models (qwen3-235b · deepseek-v4 · glm-4.7 · gemini-2.5-flash ·
//     gpt-5.6) scored 4–6 out of 8, and every one of them rated a
//     well-known ballad easy ("音域适中，旋律平稳") when its chorus is
//     a wall of falsetto. 10× the price changed nothing. NOT asked here.
//
//   · "what KIND of song is this" (genre + instrumentation) — 18/18
//     on both gemini-2.5-flash and deepseek-v4. Telling 岸部眞明's
//     instrumental fingerstyle from 莫文蔚's vocal ballad from a
//     Chopin nocturne is knowledge about well-known works, not an
//     acoustic measurement. That IS what it's asked.
//
//   · "what LANGUAGE is this sung in" — asked for the same reason
//     genre is: it is a fact about a well-known recording, not a
//     judgement about the listener. It is what stops a Japanese hit
//     from topping the list of someone who has never sung a word of
//     Japanese. Cheap, too: it rides along in the call that was
//     already being made.
//
// It is also never asked WHY a song suits the listener: given the
// library as context it confabulated membership ("你弹过某某的歌"
// — no such song), and a false claim about the user's own library is
// worse than no blurb. The reason is computed from facts we hold.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { env } from './env.mjs'
import { isLang } from './lang.mjs'
import { titleKey } from './text.mjs'

const CACHE_FILE = path.join(process.cwd(), 'data', 'song-meta-cache.json')

// OPENROUTER_BASE_URL points this at any OpenAI-compatible gateway (e.g. a local
// proxy). Unset → straight to OpenRouter.
const endpoint = () =>
  `${env('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/+$/, '')}/chat/completions`

// A CHAIN, not a model. OpenRouter retires models without notice —
// gemini-2.5-flash vanished in late 2026 and every refresh after that
// classified nothing while still reporting success, so newly heard
// songs never reached the panel. When the head of the chain is gone the
// next one takes over for the rest of the run.
//
// Re-baked 2026-12 on 30 songs already labelled in the cache:
// gemini-3.5-flash-lite 29/30 on kind, deepseek-v4-flash 27/30.
// Overridable via OPENROUTER_MODEL (comma-separated for a custom chain).
export const DEFAULT_MODELS = ['google/gemini-3.5-flash-lite', 'deepseek/deepseek-v4-flash']

export function modelChain(override) {
  const listed = String(override ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)
  return listed.length > 0 ? listed : DEFAULT_MODELS
}

// "This model no longer exists" is a different failure from "this call
// went wrong": retrying it can never succeed, but the next model in the
// chain can. Anything else (timeout, 5xx, rate limit) stays a per-batch
// warning.
const MODEL_GONE = /no longer available|not a valid model|no endpoints found|model.*not found/i
export const isModelGone = (status, message) =>
  status === 404 || MODEL_GONE.test(String(message ?? ''))

const TIMEOUT_MS = 90_000

// One call per batch, not per song. Batching is what keeps a refresh
// at a fraction of a cent.
const BATCH_SIZE = 30

// 弹唱 / 指弹 / 不适合吉他
export const KINDS = ['sing', 'inst', 'skip']

const SYSTEM = `你给吉他谱库做曲目分类和速写。对每首歌输出三个字段：

k = 分类，三选一：
  "sing" 有人声演唱、适合抱着吉他自弹自唱（民谣/流行/摇滚/城市民谣/日系流行等）
  "inst" 纯器乐吉他曲，没有人声，属于指弹作品
  "skip" 其他不适合吉他弹唱的：纯钢琴/古典/电子/DJ/纯音乐 BGM/白噪音/以说唱为主

l = 演唱语言，看这首录音**唱的是什么语言**（不是歌手哪国人），七选一：
  "zh" 普通话/国语   "yue" 粤语（和普通话分开算，别混）
  "en" 英语   "ja" 日语   "ko" 韩语
  "other" 以上都不是（法语/西语/闽南语/意大利语…）
  "none" 没有歌词的纯器乐

n = 一句不超过 18 字的中文速写，描述这首歌本身：曲风、速度、编配质感、情绪。
    例如「日系指弹，慢速，泛音多」「民谣男声，扫弦为主，副歌上扬」。
    不要提「你弹过」「你的曲库」之类关于听者的话——你不知道他弹过什么；
    不要评价音域高低或演唱难度——你判断不准。

只输出 JSON 数组，每项 {"i":序号,"t":"歌名原样抄回","k":"...","l":"...","n":"..."}，不要任何其他文字。`

export const metaEnabled = () => Boolean(env('OPENROUTER_API_KEY'))

// ------------------------------------------------------------
// Cache — keyed by candidateKey, no TTL. Genre and language are
// permanent facts about a recording.
//
// An entry written before the language field existed has no `lang`
// key at all, which is how it gets re-asked exactly once (see
// `needsMeta` below). `lang: null` — the model answered but gave
// nothing usable — is a settled answer and is NOT re-asked; otherwise
// every refresh would pay for the same unanswerable song forever.
// ------------------------------------------------------------

export function readMetaCache() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

export function writeMetaCache(cache) {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true })
  const tmp = `${CACHE_FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2))
  fs.renameSync(tmp, CACHE_FILE)
}

// ------------------------------------------------------------
// Parsing (pure — unit-tested)
// ------------------------------------------------------------

// The model echoes each title back, and a row whose title doesn't match
// the candidate at that index is dropped. Without this, one skipped row
// silently shifts every later answer onto the wrong song — which is
// exactly what an early run did.
const rowMatchesCandidate = (row, candidate) => {
  if (!candidate) return false
  const echoed = typeof row?.t === 'string' ? row.t.trim() : ''
  if (!echoed) return true // model omitted the echo — trust the index
  const want = titleKey(candidate.title)
  if (!want) return true
  // Models routinely echo the whole "歌名 - 歌手" line rather than the
  // title alone, so the trailing artist has to be tolerated. Splitting
  // at the FIRST dash breaks titles that contain one ("温柔 - Blue20th"
  // echoed with an artist would truncate to "温柔"), so every prefix
  // boundary is tried instead. A drifted row names a different song
  // entirely and matches none of them.
  const cuts = [...echoed.matchAll(/\s+[-–—]\s+/g)].map((m) => m.index)
  return [echoed, ...cuts.map((i) => echoed.slice(0, i))].some((form) => titleKey(form) === want)
}

// Guard against the model sneaking a claim about the listener back in
// despite the system prompt.
const CLAIMS_LISTENER = /你(弹过|唱过|听过|的(曲库|谱库|库里|收藏))|曲库里|库里(有|的)/

// Turn the model's raw reply into { index → { kind, note } }, verified
// against `batch`. Survives code fences and trailing chatter, the usual
// failure modes.
export function parseMeta(text, batch = []) {
  const raw = String(text ?? '')
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return {}
  let rows
  try {
    rows = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return {}
  }
  if (!Array.isArray(rows)) return {}
  const out = {}
  for (const row of rows) {
    const i = Number(row?.i)
    if (!Number.isInteger(i) || i < 0) continue
    if (batch.length > 0 && !rowMatchesCandidate(row, batch[i])) continue
    const kind = KINDS.includes(row?.k) ? row.k : null
    if (!kind) continue // an unclassifiable row is worse than no row
    let note = typeof row?.n === 'string' ? row.n.trim().slice(0, 40) : ''
    if (CLAIMS_LISTENER.test(note)) note = ''
    // Unlike kind, a missing/bogus language does not void the row: the
    // genre verdict is still worth caching, and an unknown language is
    // simply never gated on. Stored as an explicit null so it reads as
    // "asked, no answer" rather than "never asked".
    out[i] = { kind, note, lang: isLang(row?.l) ? row.l : null }
  }
  return out
}

// ------------------------------------------------------------
// Runner
// ------------------------------------------------------------

async function requestBatch(batch, { apiKey, model, signal }) {
  const res = await fetch(endpoint(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      // OpenRouter attribution — identifies the caller, carries no PII
      'HTTP-Referer': 'https://github.com/TeigenZhang/tabstand',
      'X-Title': 'tabstand',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: batch.map((c, i) => `${i}. ${c.title} - ${c.artist || '未知'}`).join('\n'),
        },
      ],
      temperature: 0.1,
      // Generous: some models burn the budget on a reasoning trace
      // before emitting content, and a truncated reply parses to {}.
      max_tokens: 8000,
    }),
    signal,
  })
  const data = await res.json()
  if (!res.ok || data.error) {
    const error = new Error(data.error?.message ?? `OpenRouter ${res.status}`)
    error.modelGone = isModelGone(data.error?.code ?? res.status, error.message)
    throw error
  }
  return {
    meta: parseMeta(data.choices?.[0]?.message?.content, batch),
    usage: data.usage ?? {},
  }
}

// A cached entry is complete when it carries every field we ask for.
// An entry from before the language field existed is missing `lang`
// entirely and gets re-asked once; one that was asked and came back
// blank holds `lang: null` and is left alone.
//
// Exported because the refresh script does its own "what still needs
// asking" pass to decide how deep to classify. That pass used to test
// `!meta[key]`, which quietly disagreed with this one the moment a new
// field was added: every old entry looked done to the caller and
// incomplete here, so the backfill never ran. One definition, two
// callers.
// `by: 'user'` marks a label a human corrected by hand ("这歌根本不适合
// 吉他"). A person who has listened to the song outranks a model that
// has only read its title, so their verdict is never re-asked and never
// overwritten — the classifier simply stops having an opinion here.
export const needsMeta = (entry) =>
  !entry || (entry.by !== 'user' && entry.lang === undefined)

// Classify + describe `candidates`, reusing the cache. Returns the
// merged map { <candidateKey>: { kind, note, lang } } for everything
// asked about. Any failure — no key, network down, model babbling —
// leaves those songs unclassified and is reported via onWarn; it must
// never break a refresh.
export async function describeSongs(candidates, opts = {}) {
  const { keyOf, onWarn = () => {}, onUsage = () => {} } = opts
  const cache = readMetaCache()

  const pending = candidates.filter((c) => needsMeta(cache[keyOf(c)]))
  const apiKey = env('OPENROUTER_API_KEY')

  if (apiKey && pending.length > 0) {
    const models = modelChain(env('OPENROUTER_MODEL'))
    let m = 0
    for (let i = 0; i < pending.length && m < models.length; ) {
      const batch = pending.slice(i, i + BATCH_SIZE)
      try {
        const { meta, usage } = await requestBatch(batch, {
          apiKey,
          model: models[m],
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        for (const [index, value] of Object.entries(meta)) {
          const candidate = batch[Number(index)]
          if (candidate) cache[keyOf(candidate)] = value
        }
        onUsage(usage, models[m], batch.length)
        i += BATCH_SIZE
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (error?.modelGone) {
          // Same batch, next model. Only when the whole chain is gone
          // does the run give up — and says so, so it isn't mistaken
          // for a refresh that simply found nothing new.
          m += 1
          onWarn(
            m < models.length
              ? `${models[m - 1]} 已下线，改用 ${models[m]}`
              : `分类模型全部不可用（${models.join('、')}）：${message}`
          )
        } else {
          onWarn(message)
          i += BATCH_SIZE
        }
      }
    }
    writeMetaCache(cache)
  }

  const out = {}
  for (const c of candidates) {
    const key = keyOf(c)
    if (cache[key]) out[key] = cache[key]
  }
  return out
}
