'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useOwner } from '@/lib/ownerContext'
import { requestImport } from '@/lib/importBus'
import { LANG_LABELS, SINGABLE_LANGS } from '../../scripts/lib/lang.mjs'

// ============================================================
// 找新歌 — restock the library from what you actually listen to.
//
// 随便弹 solves "too many choices"; this solves the opposite problem —
// the library ran dry. Candidates come from 网易云 listening history,
// filtered by things a generic music recommender can't do:
//   · drop everything already in the library (that's the point)
//   · drop what isn't guitar music at all — play count can't tell a
//     coding-background 纯音乐 from a song you'd sing, genre can
//   · drop what you can't SING — a Japanese hit ranked third on a
//     library with 89 弹唱 sheets and not one word of Japanese in it
//   · match the KIND of playing your library actually is (弹唱 vs 指弹)
//   · rank by artist affinity, graded by how many of theirs you own
//   · at most two per artist, so the list is a menu and not a wall
//
// Every card explains itself with facts, not vibes: how often you play
// it, how many of that artist you already own. The one-line 画像
// (optional, LLM-written) describes the SONG; it never claims anything
// about your library.
//
// Two things are visible on purpose rather than hidden as "smart":
//   · the language gate — a filter you can't see is indistinguishable
//     from a bug, so the active languages are printed and editable
//     right where their effect lands;
//   · the refresh — whether it is running, when it last succeeded, and
//     what it said when it failed. Data this old with no explanation is
//     worse than an error message.
//
// Saying no takes a reason, because the reasons generalize to
// different places: 音太高 dents the artist, 不会这语言 retires the
// language outright, 不是我的菜 barely touches anything, 不适合吉他
// corrects the classifier for good. One button that meant all four
// taught the system the wrong lesson three times out of four.
//
// And the button itself carries a count of what you haven't seen, so
// the feature can finally say something before being clicked.
// ============================================================

interface Why {
  ownedByArtist: number
  artistHit: 'library' | 'similar' | 'none'
  // 0..1 — how much you've been playing this artist lately, across songs
  recentArtist?: number
  kind: 'sing' | 'inst' | null
  lang: string | null
  intent: boolean
  damped: boolean
}

interface Recommendation {
  key: string
  // The RECORDING, when 网易云 gave us one. 「这歌不适合吉他」 corrects
  // the label of this exact track, not of every song sharing its name.
  id: number | null
  title: string
  artist: string
  picUrl: string | null
  weekPlays: number
  allPlays: number
  // Estimated plays over the last ~4 months (undecayed), and when the
  // latest one was. Absent on a cache from before the heat signal.
  recentPlays?: number
  lastPlayedAt?: number | null
  liked: boolean
  note?: string
  why: Why
}

interface Languages {
  active: string[] | null
  source: 'user' | 'library' | 'none'
  inferred: string[] | null
  counts: Record<string, number>
}

interface RunRecord {
  at: number
  ok: boolean
  error?: string | null
  errorKind?: 'auth' | 'other' | null
  trigger?: string
  warnings?: string[]
}

interface Payload {
  ready: boolean
  reason?: 'unbound' | 'pickRole'
  owner: string | null
  owners: string[]
  fetchedAt: number
  items: Recommendation[]
  languages: Languages
  status: { running: boolean; lastRun: RunRecord | null }
  newCount: number
}

type Verdict = 'tooHigh' | 'wrongLang' | 'notMyTaste' | 'notGuitar' | 'later'

interface Effect {
  kind: 'languageRemoved' | 'languageKept' | 'classifierCorrected'
  lang?: string
}

const PAGE_SIZE = 30

// Artist heat (0..1) at which the card says 「最近常听这位歌手」 —
// roughly three different songs heard in the last month or so.
const RECENT_ARTIST_CHIP = 0.6

const DAY_MS = 24 * 60 * 60 * 1000

// When you last played it, at the grain that matters for "lately"
function agoText(at: number): string {
  const days = Math.floor((Date.now() - at) / DAY_MS)
  if (days < 1) return '今天'
  if (days < 7) return `${days} 天前`
  if (days < 30) return `${Math.floor(days / 7)} 周前`
  return `${Math.floor(days / 30)} 个月前`
}

// While a refresh is running the panel polls instead of sitting on a
// stale list. Slow on purpose: the run takes tens of seconds (网易云 is
// paced at one call per 350ms) and nothing about it is worth a tighter
// loop.
const POLL_MS = 3000

const LANGS = SINGABLE_LANGS as string[]
const LABELS = LANG_LABELS as Record<string, string>

// 网易云 covers come off their CDN; route them through the same
// caching/allowlisted proxy the tab-site thumbnails use, so the
// browser never talks to music.126.net directly.
const proxied = (url: string) => `/api/import/thumb?u=${encodeURIComponent(url)}`

// A square cover at a sane size — the raw URL serves the full-size art
const sized = (url: string) => `${url}${url.includes('?') ? '&' : '?'}param=200y200`

function daysAgo(ts: number): string {
  if (!ts) return ''
  const days = Math.floor((Date.now() - ts) / 86_400_000)
  if (days <= 0) return '今天更新'
  if (days === 1) return '昨天更新'
  return `${days} 天前更新`
}

// The language most of the 弹唱 library is in, when there is a clear
// one. Used only to hide a reason chip that couldn't be true — half the
// library is a high enough bar that no honest 「我不会这个语言」 survives
// it.
function majorityLanguage(counts?: Record<string, number>): string | null {
  const entries = Object.entries(counts ?? {})
  if (entries.length === 0) return null
  const total = entries.reduce((sum, [, n]) => sum + n, 0)
  const [top, n] = entries.reduce((a, b) => (b[1] > a[1] ? b : a))
  return total > 0 && n / total >= 0.5 ? top : null
}

export default function DiscoverPanel() {
  const { owner, owners, setOwner } = useOwner()
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // Separate from `error` on purpose. `error` means "the list could not
  // be loaded" and takes the list's place; a notice is something that
  // happened to an action — 「正在刷新，稍等一下」 — and must NOT blank
  // out a perfectly good list to say so.
  const [notice, setNotice] = useState('')
  const [editLang, setEditLang] = useState(false)
  // Cards leave the list the moment you judge them — the list is a
  // queue to work through, not a leaderboard to admire.
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())

  // Sequence guard, same shape as ImportPanel's: close the panel, switch
  // 角色, reopen — the first request is still in flight, and if it lands
  // second it would paint one role's recommendations under another's
  // name. A superseded response writes nothing.
  const reqRef = useRef(0)

  // `quiet` is for the polling reload: flashing 「正在读取推荐…」 over a
  // perfectly good list every 3 seconds is worse than showing nothing
  // new for 3 seconds.
  const load = useCallback(
    async ({ quiet = false } = {}) => {
      const myReq = ++reqRef.current
      if (!quiet) setLoading(true)
      setError('')
      try {
        const params = new URLSearchParams({ limit: String(PAGE_SIZE) })
        if (owner) params.set('owner', owner)
        const res = await fetch(`/api/recommend?${params}`)
        const payload = await res.json()
        if (myReq !== reqRef.current) return
        if (!res.ok) throw new Error(payload.error ?? '读取推荐失败')
        setData(payload)
        if (!quiet) setDismissed(new Set())
      } catch (e) {
        if (myReq !== reqRef.current) return
        setError(e instanceof Error ? e.message : '读取推荐失败')
      } finally {
        if (myReq === reqRef.current && !quiet) setLoading(false)
      }
    },
    [owner]
  )

  // Loads even while CLOSED — that read is what the badge is made of.
  // Quietly, though: a spinner belongs to a panel someone is looking at.
  useEffect(() => {
    load({ quiet: !open })
  }, [open, load])

  // Everything currently on screen counts as seen. Keyed on the exact
  // list so a repaint doesn't re-post, and so a refresh that brings new
  // songs marks those too. Optimistic locally: the badge should go dark
  // the moment you look, not one round-trip later.
  const markedRef = useRef('')
  useEffect(() => {
    if (!open || !data?.ready || !data.owner) return
    const signature = data.items.map((i) => i.key).join('|')
    if (!signature || signature === markedRef.current) return
    markedRef.current = signature
    fetch('/api/recommend/seen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: data.owner, keys: data.items.map((i) => i.key) }),
      // A failed write only means the badge counts them again next time
    }).catch(() => {})
    setData((prev) => (prev && prev.newCount ? { ...prev, newCount: 0 } : prev))
  }, [open, data])

  // Poll only while a refresh is actually in flight — the last tick
  // lands after it finishes, repaints with the new list, and the chain
  // stops on its own.
  const isRunning = Boolean(data?.status?.running)
  useEffect(() => {
    if (!open || !isRunning) return
    const timer = setTimeout(() => load({ quiet: true }), POLL_MS)
    return () => clearTimeout(timer)
  }, [open, isRunning, data, load])

  async function judge(item: Recommendation, verdict: Verdict) {
    // Optimistic: the card goes away now, the write follows. A failed
    // write only means it comes back on the next refresh.
    setDismissed((prev) => new Set(prev).add(item.key))
    try {
      const res = await fetch('/api/recommend/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Whose verdict this is. `data.owner` is the 角色 the list was
          // actually served for — in a single-role library the picker
          // may read 全部 (null) while the data belongs to that one role.
          owner: data?.owner ?? owner,
          key: item.key,
          verdict,
          title: item.title,
          artist: item.artist,
          // Only 'notGuitar' needs the recording id (it corrects that
          // exact track's label) and only 'wrongLang' needs the
          // language, but sending both keeps the call shape flat.
          id: item.id ?? undefined,
          lang: item.why.lang ?? undefined,
        }),
      })
      const payload = await res.json()
      if (res.ok && payload.effect) await announce(payload.effect as Effect)
    } catch {
      // Non-fatal — the verdict just isn't persisted
    }
  }

  // Two of the verdicts write a STANDING rule, not just a row. Saying so
  // is not politeness: a list that silently stops showing an entire
  // language is the kind of invisible cleverness that gets mistaken for
  // a bug six weeks later.
  async function announce(effect: Effect) {
    if (effect.kind === 'languageRemoved') {
      setNotice(
        `以后不再推${LABELS[effect.lang ?? ''] ?? '这个语言'}的歌了——想改回来点上面的「改」`
      )
      await load({ quiet: true })
    } else if (effect.kind === 'languageKept') {
      setNotice('这是你目前唯一会唱的语言，没关掉它——只把这首去掉了')
    } else if (effect.kind === 'classifierCorrected') {
      setNotice('记下了：这首不算能弹的吉他曲，以后不会再出现')
      await load({ quiet: true })
    }
  }

  function grab(item: Recommendation) {
    // No persisted verdict here. The import may be abandoned — no source
    // picked, a failed scrape, a closed panel — and a permanent
    // "imported" mark would bury the song forever. Once it IS in the
    // library the house-wide dedupe hides it on its own, which is the
    // honest source of truth. Dismiss is local to this session only.
    setDismissed((prev) => new Set(prev).add(item.key))
    setOpen(false)
    requestImport({
      query: [item.title, item.artist.split('/')[0]].filter(Boolean).join(' '),
      // The 角色 the list was actually served for. Context `owner` is
      // null on the 全部 view even when the data belongs to one role —
      // using it would file the sheet under the wrong person.
      owner: data?.owner ?? owner ?? undefined,
    })
  }

  async function refresh() {
    try {
      const res = await fetch('/api/recommend/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: data?.owner ?? owner ?? undefined }),
      })
      const payload = await res.json()
      if (!res.ok) throw new Error(payload.error ?? '启动刷新失败')
      setNotice('')
      // Re-read immediately so the button flips to 「正在刷新」 and the
      // poll takes over from there.
      await load({ quiet: true })
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '启动刷新失败')
    }
  }

  // Writing null clears the statement and hands the question back to
  // the library. Anything else is the user speaking, and the user wins.
  async function setLanguages(next: string[] | null) {
    const target = data?.owner ?? owner
    if (!target) return
    try {
      const res = await fetch('/api/recommend/prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: target, languages: next }),
      })
      const payload = await res.json()
      if (!res.ok) throw new Error(payload.error ?? '保存失败')
      setNotice('')
      // The gate is applied server-side at rank time, so the list has to
      // come back from the server — there is nothing to re-filter here.
      await load({ quiet: true })
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '保存失败')
    }
  }

  if (!open) {
    // The badge counts suggestions this 角色 has never been shown. It is
    // the whole of the "proactive" story here on purpose: it appears
    // where you already are, it never interrupts, and it goes dark the
    // moment you look. A notification would have to be earned by
    // something more urgent than a folk song.
    const badge = data?.newCount ?? 0
    return (
      <button
        onClick={() => setOpen(true)}
        className="flex items-center justify-center gap-1.5 rounded-full border border-stone-700 bg-stone-900/70 px-4 py-2 text-sm font-semibold text-stone-200 transition-colors hover:border-amber-500/50 hover:text-amber-300"
      >
        <span className="text-base leading-none">🔭</span> 找新歌
        {badge > 0 && (
          <span
            className="ml-0.5 rounded-full bg-amber-500 px-1.5 py-px text-[11px] font-bold leading-tight text-stone-950"
            aria-label={`${badge} 首没看过的新推荐`}
          >
            {badge > 9 ? '9+' : badge}
          </span>
        )}
      </button>
    )
  }

  const items = (data?.items ?? []).filter((i) => !dismissed.has(i.key))
  const dominantLang = majorityLanguage(data?.languages?.counts)

  return (
    <div className="modal-overlay" onClick={() => setOpen(false)}>
      <div
        className="modal-card max-w-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="找新歌"
      >
        <div className="mb-1 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">
            🔭 找新歌
            {/* Whose listening history this is — never leave that implicit
                in a shared library */}
            {data?.owner && owners.length > 1 && (
              <span className="ml-2 align-middle text-xs font-medium text-amber-400/90">
                {data.owner}
              </span>
            )}
          </h2>
          <div className="flex items-center gap-2">
            <RefreshButton running={isRunning} onRefresh={refresh} />
            <button
              onClick={() => setOpen(false)}
              className="text-stone-400 transition-colors hover:text-stone-100"
              aria-label="关闭"
            >
              ✕
            </button>
          </div>
        </div>
        <p className="text-xs text-stone-500">
          从你的网易云听歌记录里挑，已入库的、唱不了的都已剔除
          {data?.fetchedAt ? ` · ${daysAgo(data.fetchedAt)}` : ''}
        </p>

        {notice && (
          <p className="mt-2 rounded-lg border border-stone-700 bg-stone-800/40 px-3 py-1.5 text-xs text-stone-300">
            {notice}
          </p>
        )}

        {data && <RunBanner status={data.status} owner={data.owner} />}

        {data?.languages && (
          <LanguageBar
            languages={data.languages}
            editing={editLang}
            onToggleEdit={() => setEditLang((v) => !v)}
            onChange={setLanguages}
          />
        )}

        {loading && <p className="py-12 text-center text-sm text-stone-500">正在读取推荐…</p>}

        {!loading && error && <p className="py-12 text-center text-sm text-red-400">{error}</p>}

        {!loading && !error && data && !data.ready && (
          <NotReady payload={data} onPick={setOwner} onRefresh={refresh} running={isRunning} />
        )}

        {!loading && !error && data?.ready && items.length === 0 && (
          <div className="py-12 text-center">
            <p className="text-sm text-stone-500">这一轮都看完了～</p>
            <button
              onClick={refresh}
              disabled={isRunning}
              className="mt-3 rounded-full border border-stone-700 px-4 py-1.5 text-xs text-stone-300 transition-colors hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-50"
            >
              {isRunning ? '正在刷新…' : '重新拉一遍听歌记录'}
            </button>
          </div>
        )}

        {!loading && !error && items.length > 0 && (
          <ul className="mt-3 space-y-3">
            {items.map((item) => (
              <Card
                key={item.key}
                item={item}
                dominantLang={dominantLang}
                onGrab={grab}
                onJudge={judge}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function RefreshButton({ running, onRefresh }: { running: boolean; onRefresh: () => void }) {
  return (
    <button
      onClick={onRefresh}
      disabled={running}
      className="rounded-full border border-stone-700 px-3 py-1 text-xs text-stone-400 transition-colors hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-60"
      title="重新拉一遍网易云听歌记录"
    >
      {running ? '刷新中…' : '🔄 刷新'}
    </button>
  )
}

// A failed refresh has to say so. The whole point of putting the run on
// a schedule is that nobody watches it — so the one place the user DOES
// look has to carry the bad news, and name the fix when it knows one.
function RunBanner({ status, owner }: { status: Payload['status']; owner: string | null }) {
  if (status.running) {
    return (
      <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-300/90">
        正在重新拉听歌记录…（要几十秒，可以关掉面板，跑完自己会更新）
      </p>
    )
  }
  const last = status.lastRun
  if (!last) return null
  if (last.ok) {
    // Finished but degraded. Without this the panel just looks
    // "unchanged" — exactly how a dead classifier went unnoticed.
    if (!last.warnings?.length) return null
    return (
      <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-300/90">
        <p>上次刷新跑完了，但有问题，新听的歌可能没进推荐：</p>
        {last.warnings.map((w) => (
          <p key={w} className="mt-1 text-amber-300/70">
            · {w}
          </p>
        ))}
      </div>
    )
  }

  const scope = owner ? ` -- --owner ${owner}` : ''
  return (
    <div className="mt-2 rounded-lg border border-red-900/60 bg-red-950/20 px-3 py-2 text-xs text-red-300/90">
      <p>上次刷新失败：{last.error || '未知错误'}</p>
      {last.errorKind === 'auth' && (
        <p className="mt-1 text-red-300/70">
          网易云登录过期了，跑一次{' '}
          <code className="text-amber-400/90">npm run netease:login{scope}</code> 重新扫码
        </p>
      )}
      <p className="mt-1 text-stone-500">下面显示的是上一次成功刷新的结果</p>
    </div>
  )
}

// The language gate, printed where its effect lands.
//
// Inference is only ever a DEFAULT here. The library is good evidence —
// it knew this user sings 国语, 粤语 and 英文 without being asked — but
// "我不会日语" is a fact about a person, and a person has to be able to
// say it outright and be believed. Hence: the inferred answer is shown,
// labelled as inferred, and one click away from being overridden.
function LanguageBar({
  languages,
  editing,
  onToggleEdit,
  onChange,
}: {
  languages: Languages
  editing: boolean
  onToggleEdit: () => void
  onChange: (next: string[] | null) => void
}) {
  const active = languages.active
  const summary =
    active === null ? '语言不限' : `只看${active.map((l) => LABELS[l] ?? l).join('、')}`
  const source =
    languages.source === 'user' ? '你设置的' : languages.source === 'library' ? '按谱库推断' : ''

  const toggle = (lang: string) => {
    const current = active ?? LANGS
    const next = current.includes(lang)
      ? current.filter((l) => l !== lang)
      : LANGS.filter((l) => current.includes(l) || l === lang)
    // Unchecking the last one would mean "I sing nothing", which is
    // never what someone clicking chips off one at a time means — and
    // the server reads an empty list as "unset" anyway.
    if (next.length === 0) return
    onChange(next)
  }

  return (
    <div className="mt-2 text-[11px] text-stone-500">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-stone-400">{summary}</span>
        {source && <span className="text-stone-600">（{source}）</span>}
        <button
          onClick={onToggleEdit}
          className="text-amber-400/80 transition-colors hover:text-amber-300"
        >
          {editing ? '收起' : '改'}
        </button>
      </div>

      {editing && (
        <div className="mt-2 rounded-lg border border-stone-800 bg-stone-900/40 p-2.5">
          <p className="mb-2 text-stone-500">你能唱的语言——指弹不受影响，纯器乐没有歌词</p>
          <div className="flex flex-wrap gap-1.5">
            {LANGS.map((lang) => {
              const on = active === null || active.includes(lang)
              const owned = languages.counts[lang] ?? 0
              return (
                <button
                  key={lang}
                  onClick={() => toggle(lang)}
                  className={`rounded-full border px-2.5 py-1 transition-colors ${
                    on
                      ? 'border-amber-500/50 bg-amber-500/10 text-amber-300'
                      : 'border-stone-700 text-stone-500 hover:border-stone-600'
                  }`}
                >
                  {LABELS[lang] ?? lang}
                  {/* The evidence, not just the verdict — 「库里 2 首」 is
                      why 粤语 defaulted on, and lets the user disagree
                      with a reason in hand. */}
                  {owned > 0 && <span className="ml-1 text-[10px] opacity-60">库里 {owned}</span>}
                </button>
              )
            })}
          </div>
          {languages.source === 'user' && (
            <button
              onClick={() => onChange(null)}
              className="mt-2 text-stone-500 underline-offset-2 transition-colors hover:text-stone-300 hover:underline"
            >
              恢复成按谱库推断
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// Two ways to have nothing to show, and they need different answers.
//
// pickRole — you're on 全部 and several 角色 have data. Recommendations
// are one person's listening history; there is no honest "everyone"
// view, so pick whose.
//
// unbound — this 角色 has no 网易云 account bound (or no refresh yet).
// Binding genuinely needs a terminal (it's a QR scan), but generating
// the list does not, so that step is a button.
function NotReady({
  payload,
  onPick,
  onRefresh,
  running,
}: {
  payload: Payload
  onPick: (owner: string) => void
  onRefresh: () => void
  running: boolean
}) {
  if (payload.reason === 'pickRole') {
    return (
      <div className="py-10 text-center">
        <p className="text-sm text-stone-400">推荐是按角色来的——先选看谁的</p>
        <p className="mt-1 text-xs text-stone-500">每个角色绑自己的网易云账号，听歌记录互不混用</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {payload.owners.map((name) => (
            <button
              key={name}
              onClick={() => onPick(name)}
              className="rounded-full border border-stone-700 px-4 py-1.5 text-sm text-stone-200 transition-colors hover:border-amber-500/50 hover:text-amber-300"
            >
              {name}
            </button>
          ))}
        </div>
      </div>
    )
  }

  const scope = payload.owner ? ` -- --owner ${payload.owner}` : ''
  return (
    <div className="py-10 text-center">
      <p className="text-sm text-stone-400">
        {payload.owner ? `「${payload.owner}」还没有推荐数据` : '还没有推荐数据'}
      </p>
      <ol className="mx-auto mt-4 w-fit space-y-2 text-left text-xs text-stone-500">
        <li>
          1. 绑定网易云（要扫码，得在终端里跑一次）：
          <br />
          <code className="text-amber-400/90">npm run netease:login{scope}</code>
        </li>
        <li className="flex items-center gap-2">
          <span>2. 生成推荐：</span>
          <button
            onClick={onRefresh}
            disabled={running}
            className="rounded-full border border-stone-700 px-3 py-1 text-stone-300 transition-colors hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-50"
          >
            {running ? '正在生成…' : '现在就拉一遍'}
          </button>
        </li>
      </ol>
    </div>
  )
}

// Saying no, with a reason attached.
//
// Four buttons instead of one because the four answers teach four
// different things, and the old single 「唱不上去」 taught the wrong one
// three times out of four. Each label spells out its own consequence in
// the tooltip — nobody should have to discover that a click retired an
// entire language.
//
// 「不会 X」 is hidden for the language most of your 弹唱 library is
// already in: 64 国语 sheets on disk make "I don't sing Mandarin" the
// one reason it cannot be, and offering it would be inviting a
// mis-click that guts the list.
function Reasons({
  item,
  dominantLang,
  onPick,
  onCancel,
}: {
  item: Recommendation
  dominantLang: string | null
  onPick: (item: Recommendation, verdict: Verdict) => void
  onCancel: () => void
}) {
  const lang = item.why.lang
  const canRetireLang =
    item.why.kind !== 'inst' && !!lang && lang !== 'none' && lang !== dominantLang

  const chip =
    'rounded-lg border border-stone-700 px-2.5 py-1.5 text-xs text-stone-300 transition-colors hover:border-amber-500/50 hover:text-amber-300'

  return (
    <div className="animate-fade-up mt-2.5">
      <p className="mb-1.5 text-[11px] text-stone-500">为什么不要？说清楚一点，下次能少推一批</p>
      <div className="flex flex-wrap gap-1.5">
        <button
          onClick={() => onPick(item, 'tooHigh')}
          className={chip}
          title="这首永久剔除，这位歌手整体降权"
        >
          音太高
        </button>
        {canRetireLang && (
          <button
            onClick={() => onPick(item, 'wrongLang')}
            className={chip}
            title={`以后不再推${LABELS[lang] ?? lang}演唱的歌`}
          >
            不会{LABELS[lang] ?? lang}
          </button>
        )}
        <button
          onClick={() => onPick(item, 'notMyTaste')}
          className={chip}
          title="只剔除这一首，这位歌手轻微降权"
        >
          不是我的菜
        </button>
        <button
          onClick={() => onPick(item, 'notGuitar')}
          className={chip}
          title="修正曲风判断——这首以后不再作为吉他曲出现"
        >
          不适合吉他
        </button>
        <button
          onClick={onCancel}
          className="px-2 py-1.5 text-xs text-stone-600 transition-colors hover:text-stone-400"
        >
          取消
        </button>
      </div>
    </div>
  )
}

function Card({
  item,
  dominantLang,
  onGrab,
  onJudge,
}: {
  item: Recommendation
  dominantLang: string | null
  onGrab: (item: Recommendation) => void
  onJudge: (item: Recommendation, verdict: Verdict) => void
}) {
  const [coverFailed, setCoverFailed] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const cover = item.picUrl && !coverFailed ? proxied(sized(item.picUrl)) : null

  return (
    <li className="animate-fade-up flex gap-3 rounded-xl border border-stone-800 bg-stone-900/40 p-3">
      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-stone-800">
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={cover}
            alt={item.title}
            className="h-full w-full object-cover"
            onError={() => setCoverFailed(true)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-2xl text-stone-600">🎵</div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-stone-100">
          {item.title}
          {item.liked && <span className="ml-1.5 text-xs text-rose-400/90">♥</span>}
        </p>
        <p className="truncate text-xs text-stone-500">{item.artist || '未知歌手'}</p>

        {item.note && <p className="mt-1 truncate text-xs text-stone-400/90">{item.note}</p>}

        {/* Facts only — this is what makes the suggestion trustworthy */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-stone-500">
          {(item.recentPlays ?? item.weekPlays) > 0 && (
            <span className="text-amber-400/80">
              近期听了 {item.recentPlays ?? item.weekPlays} 次
              {item.lastPlayedAt ? ` · ${agoText(item.lastPlayedAt)}` : ''}
            </span>
          )}
          {(item.recentPlays ?? item.weekPlays) === 0 && item.allPlays > 0 && (
            <span>累计听了 {item.allPlays} 次</span>
          )}
          {(item.why.recentArtist ?? 0) >= RECENT_ARTIST_CHIP && (
            <span className="text-amber-400/70">最近常听这位歌手</span>
          )}
          {item.why.ownedByArtist > 0 && (
            <span className="text-emerald-400/80">库里有他 {item.why.ownedByArtist} 首</span>
          )}
          {item.why.artistHit === 'similar' && <span>相似歌手</span>}
          {item.why.kind === 'inst' && <span className="text-sky-400/80">指弹</span>}
          {/* Only the ones that are a choice: 国语 on a Mandarin library
              is noise, 粤语 on the same one is the thing worth seeing
              before you commit to learning it. */}
          {item.why.kind !== 'inst' &&
            item.why.lang &&
            item.why.lang !== 'zh' &&
            item.why.lang !== 'none' && (
              <span className="text-violet-400/80">{LABELS[item.why.lang] ?? item.why.lang}</span>
            )}
          {item.why.intent && <span className="text-amber-400">想弹的歌单</span>}
        </div>

        {rejecting ? (
          <Reasons
            item={item}
            dominantLang={dominantLang}
            onPick={onJudge}
            onCancel={() => setRejecting(false)}
          />
        ) : (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <button
              onClick={() => onGrab(item)}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-stone-950 transition-colors hover:bg-amber-400"
            >
              扒谱入库
            </button>
            <button
              onClick={() => onJudge(item, 'later')}
              className="rounded-lg border border-stone-700 px-3 py-1.5 text-xs text-stone-300 transition-colors hover:border-stone-500 hover:bg-stone-800/60"
            >
              以后再说
            </button>
            <button
              onClick={() => setRejecting(true)}
              className="rounded-lg border border-stone-800 px-3 py-1.5 text-xs text-stone-500 transition-colors hover:border-red-800 hover:text-red-400"
              title="说一句为什么，下次就能少推一批"
            >
              不要
            </button>
          </div>
        )}
      </div>
    </li>
  )
}
