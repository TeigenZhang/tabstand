'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MAX_SPEED, MIN_SPEED, useAutoScroll } from '@/lib/useAutoScroll'
import { useWakeLock } from '@/lib/useWakeLock'
import SheetPage, { type SheetPageData } from './SheetPage'

// ============================================================
// Sheet viewer — every page is scaled to FIT THE VIEWPORT HEIGHT
// so it shows top-to-bottom with no clipping, N pages side by
// side. Pages chunk into rows of N; each row is exactly one
// screen tall (flex-1 gives the scroll area a definite height,
// rows take h-full of it), so it resizes with the window / full
// screen automatically and a "page turn" scrolls one screen.
//
//   Columns: auto (fit as many as the width allows) / 1 / 2 / 3.
//   Phones force a single column.
//
// Keyboard doubles as Bluetooth pedal:
//   ↓ / → / PageDown → next screen   ↑ / ← / PageUp → previous
//   Space → toggle auto-scroll   + / - → speed
//
// Touch (phones / tablets on a stand — no pedal, no keyboard):
//   tap the lower ~¾ → next screen     tap the top ¼ → previous
//   tap while auto-scrolling → pause (never a jump: you tapped to
//     stop reading-by-itself, not to lose your place)
//   swiping still free-scrolls; the next tap re-aligns to a row
//
// Loading (slow networks): pages on screen load at once; everything
// after them loads one page at a time in reading order, so the page
// you'll turn to next is never fighting the last page for bandwidth.
// ============================================================

const COLUMN_MODES = ['auto', '1', '2', '3'] as const
type ColumnMode = (typeof COLUMN_MODES)[number]
const MODE_LABELS: Record<ColumnMode, string> = {
  auto: '自适应',
  '1': '1',
  '2': '2',
  '3': '3',
}

// Anti-glare levels for night practice — white scans against a dark
// room are harsh; "soft" keeps daylight reading, "dim" is stage-side.
// Global preference (not per song): the room, not the song, decides.
const LIGHT_MODES = ['normal', 'soft', 'dim'] as const
type LightMode = (typeof LIGHT_MODES)[number]
const LIGHT_LABELS: Record<LightMode, string> = {
  normal: '亮',
  soft: '柔',
  dim: '暗',
}
const LIGHT_FILTERS: Record<LightMode, string> = {
  normal: 'none',
  soft: 'brightness(0.86) contrast(0.97) sepia(0.07)',
  dim: 'brightness(0.68) contrast(0.95) sepia(0.1)',
}

// Speed slider semantics — players think in tempo words, not px/s
function speedLabel(speed: number): string {
  if (speed <= 60) return '慢'
  if (speed <= 120) return '中'
  return '快'
}
const GAP = 8 // px, matches the grid gap
const ROW_PAD = 16 // px, the row's p-2 left+right padding
// Tap-to-turn geometry: the top slice goes back, everything below goes
// forward. Forward is ~95% of turns, so it gets the reachable majority.
const PREV_ZONE = 0.25
// Absorbs the fractional pixel a smooth scroll can settle on, so a turn
// from an exact boundary doesn't resolve back to the screen you're on.
const ALIGN_EPS = 2 // px
const TAP_HINT_KEY = 'tabstand:tap-hint'
const TAP_HINT_MS = 4200
const DEFAULT_ASPECT = 0.72 // typical tab page (width / height)
const MAX_COLS = 3
const MIN_READABLE_W = 300 // a page narrower than this is too small to read

// Ideal columns for an even, no-orphan layout:
//   1–3 pages → that many (3 → 3 across)
//   divisible by 3 → 3 (6 → 3+3)
//   divisible by 2 → 2 (4 → 2+2, not 3+1)
//   otherwise (5, 7… primes) → 2 (5 → 2+2+1)
function idealColumns(n: number): number {
  if (n <= MAX_COLS) return Math.max(1, n)
  if (n % 3 === 0) return 3
  if (n % 2 === 0) return 2
  return 2
}

// Auto columns — the balanced ideal above, stepped down only when a
// page scaled to fit its grid cell would get too small to read (narrow
// windows). Pages fit the cell (top-to-bottom complete); they don't
// need to fill the full height.
function pickAutoColumns(w: number, h: number, pageCount: number, aspect: number): number {
  const ideal = idealColumns(pageCount || 1)
  if (!w || !h) return ideal
  for (let cols = ideal; cols >= 1; cols--) {
    const cellW = (w - ROW_PAD - GAP * (cols - 1)) / cols
    const pageW = Math.min(cellW, h * aspect) // page fits the cell (contain)
    if (pageW >= MIN_READABLE_W || cols === 1) return cols
  }
  return 1
}

interface Props {
  title: string
  pages: SheetPageData[]
  /** Back link — leftmost slot in the top bar */
  leading?: React.ReactNode
  /** Version switcher tabs — rendered after the title */
  tabs?: React.ReactNode
  /** Edit button etc. — rightmost tool cluster */
  actions?: React.ReactNode
}

export default function SheetViewer({
  title,
  pages,
  leading,
  tabs,
  actions,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const autoScroll = useAutoScroll(scrollRef, title)
  useWakeLock()

  const [columns, setColumns] = useState<ColumnMode>('auto')
  const [isNarrow, setIsNarrow] = useState(false)
  const [showControls, setShowControls] = useState(false)
  const [size, setSize] = useState({ w: 0, h: 0 })
  // Auto columns go by the first page's shape — known up front when the
  // server could read the file's size, otherwise measured on load
  const firstAspect =
    pages[0]?.width && pages[0]?.height ? pages[0].width / pages[0].height : null
  const [aspect, setAspect] = useState(firstAspect ?? DEFAULT_ASPECT)
  const [light, setLight] = useState<LightMode>('normal')
  const [screen, setScreen] = useState(1)

  // Remembered column choice per song
  useEffect(() => {
    const saved = localStorage.getItem(`columns:${title}`)
    if (saved && COLUMN_MODES.includes(saved as ColumnMode)) {
      setColumns(saved as ColumnMode)
    }
  }, [title])

  const pickColumns = (mode: ColumnMode) => {
    setColumns(mode)
    localStorage.setItem(`columns:${title}`, mode)
  }

  // Anti-glare preference — global, survives across songs
  useEffect(() => {
    const saved = localStorage.getItem('sheet-light')
    if (saved && LIGHT_MODES.includes(saved as LightMode)) {
      setLight(saved as LightMode)
    }
  }, [])

  const cycleLight = () => {
    const next =
      LIGHT_MODES[(LIGHT_MODES.indexOf(light) + 1) % LIGHT_MODES.length]
    setLight(next)
    localStorage.setItem('sheet-light', next)
  }

  // Reading position — current screen number for the top-bar counter.
  // rAF-throttled: scroll fires far faster than we need to paint.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let rafId = 0
    const update = () => {
      rafId = 0
      setScreen(
        Math.min(
          Math.round(el.scrollTop / Math.max(el.clientHeight, 1)) + 1,
          Math.max(Math.round(el.scrollHeight / Math.max(el.clientHeight, 1)), 1)
        )
      )
    }
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(update)
    }
    update()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [pages.length])

  // Phones → always 1 column
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)')
    const update = () => setIsNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // Declared after the phone check on purpose: effects run in order, so
  // this flips in the same commit that learns isNarrow — see loadUpTo
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  // Track the scroll area's size so auto mode can recompute columns
  // on window resize / full-screen
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() =>
      setSize({ w: el.clientWidth, h: el.clientHeight })
    )
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const autoCols = useMemo(
    () => pickAutoColumns(size.w, size.h, pages.length, aspect),
    [size, aspect, pages.length]
  )

  const cols = isNarrow
    ? 1
    : Math.min(
        columns === 'auto' ? autoCols : Number(columns),
        pages.length || 1
      )

  const rowCount = Math.max(Math.ceil(pages.length / cols), 1)

  // Load frontier — pages [0, frontier) may download. It covers every
  // row up to the one on screen, plus the first page whose fate is
  // still unknown (so the queue drains in order, one page at a time).
  // Sticky: scrolling back never cancels a download already under way.
  const [settledPages, setSettledPages] = useState<ReadonlySet<number>>(() => new Set())
  const onPageSettled = useCallback((i: number) => {
    setSettledPages((prev) => (prev.has(i) ? prev : new Set(prev).add(i)))
  }, [])
  const settled = useMemo(() => {
    let prefix = 0
    while (settledPages.has(prefix)) prefix++
    return prefix
  }, [settledPages])
  //
  // Until the real column count is known (first render, SSR) only page 1
  // may start: the server's guess is "as many columns as pages", which on
  // a phone would fire every request at once — the exact thing this
  // ordering is here to prevent.
  const layoutKnown = mounted && (isNarrow || size.w > 0)
  const wanted = layoutKnown
    ? Math.max(Math.min(screen, rowCount) * cols, settled + 1)
    : 1
  const [frontier, setFrontier] = useState(1)
  useEffect(() => setFrontier((f) => Math.max(f, wanted)), [wanted])
  const loadUpTo = Math.max(frontier, wanted)

  // Page turn = land on a row boundary, NOT "wherever I am + one screen".
  // A finger-swipe leaves you mid-row; scrolling by a full screen from
  // there would keep every later turn cutting a page in half. Turning
  // forward goes to the next boundary at or after here, backward to the
  // previous one — so a single tap also repairs a sloppy swipe.
  const turnPage = useCallback(
    (direction: 1 | -1) => {
      autoScroll.stop()
      const el = scrollRef.current
      if (!el) return
      const h = Math.max(el.clientHeight, 1)
      const index =
        direction === 1
          ? Math.floor((el.scrollTop + ALIGN_EPS) / h) + 1
          : Math.ceil((el.scrollTop - ALIGN_EPS) / h) - 1
      const target = Math.min(Math.max(index, 0), Math.max(rowCount - 1, 0))
      el.scrollTo({ top: target * h, behavior: 'smooth' })
    },
    [autoScroll, rowCount]
  )

  // Tap-to-turn — touch only. On a mouse, clicking the sheet to turn is a
  // surprise (and the pedal/keyboard already covers desktop); a coarse
  // pointer means fingers, which have no other way to turn a page.
  const [isTouch, setIsTouch] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)')
    const update = () => setIsTouch(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // The zones are invisible, so say so once — placement teaches the
  // geometry better than words. Shown on the first touch visit ever.
  const [hint, setHint] = useState(false)
  const dismissHint = useCallback(() => {
    setHint(false)
    try {
      localStorage.setItem(TAP_HINT_KEY, '1')
    } catch {
      // Private mode / quota — the hint just shows again next time
    }
  }, [])

  useEffect(() => {
    // A one-screen song has nothing to turn to — teaching the zones there
    // would burn the one showing we get on a song that can't demonstrate it
    if (!isTouch || rowCount < 2) return
    try {
      if (localStorage.getItem(TAP_HINT_KEY)) return
    } catch {
      return
    }
    setHint(true)
    const timer = setTimeout(dismissHint, TAP_HINT_MS)
    return () => clearTimeout(timer)
  }, [isTouch, rowCount, dismissHint])

  const onSheetClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTouch) return
    if (hint) dismissHint()
    // Auto-scroll running → the tap means "hold on", not "skip ahead"
    if (autoScroll.running) {
      autoScroll.stop()
      return
    }
    const el = scrollRef.current
    if (!el) return
    const { top, height } = el.getBoundingClientRect()
    turnPage((e.clientY - top) / Math.max(height, 1) < PREV_ZONE ? -1 : 1)
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      // An overlay (edit modal / lightbox) is up — don't turn pages
      // or toggle auto-scroll underneath it
      if (document.querySelector('[data-overlay]')) return
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight':
        case 'PageDown':
          e.preventDefault()
          turnPage(1)
          break
        case 'ArrowUp':
        case 'ArrowLeft':
        case 'PageUp':
          e.preventDefault()
          turnPage(-1)
          break
        case ' ':
          e.preventDefault()
          if (!autoScroll.running) setShowControls(true)
          autoScroll.toggle()
          break
        case '+':
        case '=':
          autoScroll.adjustSpeed(10)
          break
        case '-':
          autoScroll.adjustSpeed(-10)
          break
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [turnPage, autoScroll])


  return (
    <div data-sheet-viewer className="flex h-dvh flex-col bg-stone-950">
      {/* Top bar — identity left (back · title · version), tools right.
          The sheet below is object-contain against the leftover height,
          so every pixel this bar takes shrinks the paper. Under a coarse
          pointer its controls grow 28px→40px for thumbs (SongNav), and
          the padding gives back exactly those 12px so the bar height —
          and the sheet — stay where they were. The controls' hit areas
          reach into what padding is left, not past it: a hit box poking
          below the border would eat taps meant for the 上一屏 zone. */}
      <header className="relative flex items-center gap-2 border-b border-stone-800/80 bg-stone-950/95 px-3 py-2 backdrop-blur coarse:py-1">
        {leading}

        <h1 className="font-display min-w-0 shrink truncate text-sm font-medium tracking-wide text-stone-200">
          {title}
        </h1>

        {tabs}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {/* Screen counter — "where am I" recovery while playing */}
          {rowCount > 1 && (
            <span className="font-tuner text-xs text-stone-500">
              <span className="text-amber-400/90">{Math.min(screen, rowCount)}</span>
              /{rowCount}屏
            </span>
          )}

          {/* Anti-glare cycle: 亮 → 柔 → 暗 */}
          <button
            onClick={cycleLight}
            title={`亮度：${LIGHT_LABELS[light]}（点击切换）`}
            aria-label="切换谱面亮度"
            className={`tap-pad flex h-7 w-7 touch-manipulation items-center justify-center rounded-md text-xs font-medium transition-colors coarse:h-10 coarse:w-10 coarse:text-sm ${
              light === 'normal'
                ? 'bg-stone-900 text-stone-400 hover:bg-stone-800 hover:text-stone-100'
                : 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/40'
            }`}
          >
            {LIGHT_LABELS[light]}
          </button>

          {/* Column switch (hidden on phones — always 1 col there) */}
          <div className="hidden items-center gap-1 rounded-lg bg-stone-900 p-1 md:flex coarse:py-0">
            <span className="px-1.5 text-xs text-stone-500">列</span>
            {COLUMN_MODES.map((mode) => (
              <button
                key={mode}
                onClick={() => pickColumns(mode)}
                className={`tap-pad min-w-7 touch-manipulation rounded-md px-2 py-1 text-xs font-medium transition-colors coarse:min-w-10 coarse:px-3 coarse:py-2.5 coarse:text-sm ${
                  columns === mode
                    ? 'bg-amber-500 text-stone-950'
                    : 'text-stone-400 hover:bg-stone-800 hover:text-stone-100'
                }`}
              >
                {MODE_LABELS[mode]}
              </button>
            ))}
          </div>

          {actions}
        </div>
      </header>

      {/* Scrollable sheet area — each row is one screen tall.
          ONE flat grid, not a div per row: a page's place in the React
          tree must not depend on the column count, or switching 列 /
          rotating the phone would remount every page that changed rows
          — and a remount cancels its half-finished download.
          Row height = the scroller's height (measured; 100cqh until then).
          Row gap is 0 and each cell pads itself (SheetPage py-2), so row
          boundaries stay exact multiples of the screen for turnPage.
          The tap zones are computed from the click's Y inside this box
          rather than laid out as overlay elements: an overlay above the
          scroller would swallow touch panning, and one inside it would
          scroll away with the sheet. */}
      <div
        ref={scrollRef}
        onClick={onSheetClick}
        className="flex-1 select-none overflow-y-auto [container-type:size]"
      >
        <div
          className="grid px-2"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gridAutoRows: size.h ? `${size.h}px` : '100cqh',
            columnGap: GAP,
          }}
        >
          {pages.map((page, i) => (
            <SheetPage
              key={page.url}
              page={page}
              index={i}
              title={title}
              active={i < loadUpTo}
              filter={LIGHT_FILTERS[light]}
              onSettled={onPageSettled}
              onMeasured={i === 0 && firstAspect === null ? setAspect : undefined}
            />
          ))}
        </div>
      </div>

      {/* First-visit tap hint. Each pill sits INSIDE the zone it names, so
          position does the explaining; pointer-events-none means the tap
          that dismisses it still turns the page it was aimed at. */}
      {hint && (
        <>
          {/* Opaque, not tinted: these float over white paper as often as
              over the dark gutter, and a translucent pill vanishes on it */}
          <p className="animate-hint pointer-events-none fixed left-1/2 top-16 z-40 -translate-x-1/2 rounded-full border border-stone-700 bg-stone-950/95 px-3.5 py-1.5 text-xs text-stone-300 shadow-lg shadow-black/60">
            ↑ 轻点上方 · 上一屏
          </p>
          <p className="animate-hint pointer-events-none fixed bottom-28 left-1/2 z-40 -translate-x-1/2 rounded-full border border-amber-500/60 bg-stone-950/95 px-3.5 py-1.5 text-xs font-medium text-amber-300 shadow-lg shadow-black/60">
            轻点下方 · 下一屏 ↓
          </p>
        </>
      )}

      {/* Floating auto-scroll control (collapsed by default) */}
      <div className="pointer-events-none absolute right-5 flex flex-col items-end gap-3 bottom-[max(1.25rem,env(safe-area-inset-bottom))]">
        {showControls && (
          <div className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-stone-700 bg-stone-900/95 px-4 py-2.5 shadow-xl shadow-black/50 backdrop-blur">
            <button
              onClick={autoScroll.toggle}
              aria-label={autoScroll.running ? '暂停' : '播放'}
              className={`flex h-9 w-9 items-center justify-center rounded-full text-base transition-colors ${
                autoScroll.running
                  ? 'bg-amber-500 text-stone-950'
                  : 'bg-stone-800 text-stone-100 hover:bg-stone-700'
              }`}
            >
              {autoScroll.running ? '❚❚' : '▶'}
            </button>
            <input
              type="range"
              min={MIN_SPEED}
              max={MAX_SPEED}
              step={5}
              value={autoScroll.speed}
              onChange={(e) => autoScroll.setSpeed(Number(e.target.value))}
              aria-label="滚动速度"
              className="w-28 accent-amber-500"
            />
            <span className="w-14 text-right text-xs text-stone-400">
              {speedLabel(autoScroll.speed)}
              <span className="font-tuner ml-1 text-stone-500">
                {autoScroll.speed}
              </span>
            </span>
          </div>
        )}

        {/* Toggle button — always visible */}
        <button
          onClick={() => setShowControls((s) => !s)}
          aria-label="自动滚动"
          className={`pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full border shadow-xl shadow-black/50 transition-colors ${
            autoScroll.running
              ? 'animate-glow-pulse border-amber-400 bg-amber-500 text-stone-950'
              : 'border-stone-700 bg-stone-900/95 text-stone-200 hover:bg-stone-800'
          }`}
          title="自动滚动"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="m6 9 6 6 6-6" />
            <path strokeLinecap="round" strokeLinejoin="round" d="m6 4 6 6 6-6" opacity={0.5} />
          </svg>
        </button>
      </div>
    </div>
  )
}
