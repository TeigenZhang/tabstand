'use client'

import { useCallback, useEffect, useMemo, useRef } from 'react'
import Link from 'next/link'
import { announceNavigation } from './NavProgress'
import { useRouter } from 'next/navigation'
import { useOwner } from '@/lib/ownerContext'
import { bagFor, loadBags, saveBags, songKeyOf, type Bags } from '@/lib/shuffleBags'
import { drawFromBag, poolKey } from '../../scripts/lib/shuffle-bag.mjs'
import { isRandomHotkey, navPool, stepInPool } from '../../scripts/lib/song-nav.mjs'

// ============================================================
// 下一首 / 随机 — song hopping from inside the sheet viewer.
//
// Practising is a stream, not a single lookup: you finish a song and
// want another one, and going back to the grid to pick breaks that
// stream (and re-imposes the choice the grid can't make for you).
// So the two moves that need no decision live in the top bar:
//
//   ›   顺序下一首 — the neighbour in the browsing order (wraps around)
//   🎲  随机下一首 — a shuffle-bag draw from the same pool
//
// Pool = current category × selected 角色 (see song-nav.mjs). The role
// comes from the shared OwnerProvider — the same value 首页 filters and
// 随便弹 draws by, restored from localStorage — so both moves stay inside
// whoever's library you were just browsing. 全部 is the only way out.
//
// Keyboard: Enter rolls 🎲. Nothing else is bound — ↑↓←→ and Space are
// the Bluetooth pedal's page turns, and a stray pedal press must never
// change the song. Enter is outside the pedal's vocabulary, so it is
// safe; the remaining guards live in isRandomHotkey (song-nav.mjs).
//
// Sizing: the die is a naked glyph with no label to widen it, so at
// desktop size it is the smallest target in the whole app — fine under
// a mouse, a coin toss under a thumb on an iPad held at arm's length
// with a guitar in the way. Under a coarse pointer (the coarse: variant,
// see tailwind.config.ts) both controls grow to a 40px box and the die
// widens past square; .tap-pad then takes the hit area to 48px without
// costing a pixel of sheet.
// ============================================================

export interface NavSong {
  category: string
  name: string
  title: string
  owner: string
}

const enc = (s: string) => encodeURIComponent(s)
const href = (s: NavSong) => `/song/${s.category}/${enc(s.name)}`

interface Props {
  /** All songs in manifest (display) order */
  songs: NavSong[]
  /** The song being viewed — the anchor of the sequence */
  current: { category: string; name: string }
}

export default function SongNav({ songs, current }: Props) {
  const router = useRouter()
  const { owner, owners } = useOwner()

  // Bags are seeded lazily on the first random draw: loading them is
  // pointless for the (common) case where the user only reads a sheet.
  const bagsRef = useRef<Bags>(new Map())
  const seededRef = useRef(false)

  const pool = useMemo(
    () => navPool(songs, current, owner) as NavSong[],
    [songs, current, owner]
  )
  const next = useMemo(
    () => stepInPool(pool, current, 1) as NavSong | null,
    [pool, current]
  )

  const rollRandom = useCallback(() => {
    if (!seededRef.current) {
      loadBags().forEach((set, k) => bagsRef.current.set(k, set))
      seededRef.current = true
    }
    const bags = bagsRef.current
    const bag = bagFor(bags, poolKey(owner, current.category))
    const pick = drawFromBag(bag, pool, songKeyOf(current), songKeyOf) as NavSong | null
    if (!pick) return
    saveBags(bags)
    announceNavigation()
    router.push(href(pick))
  }, [owner, current, pool, router])

  // Enter → 随机下一首. Registered even when the controls are hidden
  // (hooks can't follow the early return), so the pool check repeats
  // the render guard: a pool of one has nowhere to roll to.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const hit = isRandomHotkey({
        key: e.key,
        repeat: e.repeat,
        isComposing: e.isComposing,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        targetTag: t?.tagName ?? '',
        targetEditable: t?.isContentEditable ?? false,
        overlayOpen: document.querySelector('[data-overlay]') !== null,
      })
      if (!hit || pool.length < 2) return
      e.preventDefault()
      rollRandom()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [rollRandom, pool.length])

  // A pool of one is just this song — nowhere to go, so stay quiet
  // rather than offer two controls that lead back here.
  if (pool.length < 2 || !next) return null

  const cls =
    'tap-pad flex h-7 shrink-0 touch-manipulation items-center justify-center rounded-lg bg-stone-900 text-sm text-stone-400 transition-colors hover:bg-stone-800 hover:text-stone-100 coarse:h-10'

  // Name the scope on the die: which 角色 it draws from is invisible
  // otherwise, and a draw that lands on an unexpected name reads as a bug
  // rather than as the role filter doing its job. Only worth saying when
  // more than one 角色 exists.
  const scope = owners.length > 1 ? `（${owner ?? '全部'}）` : ''

  return (
    // Widen the gap too: two 40px targets 4px apart trade one mis-tap
    // for another — hitting 下一首 when you meant 随机 is just as wrong.
    <div className="flex shrink-0 items-center gap-1 coarse:gap-2">
      <Link
        href={href(next)}
        title={`下一首：${next.title}`}
        aria-label={`下一首：${next.title}`}
        className={`${cls} gap-1 px-2 coarse:px-3`}
      >
        {/* Skip-track glyph carries the meaning alone; the label is the
            first thing to go when version tabs crowd a phone header */}
        <span className="hidden sm:inline">下一首</span>
        <svg className="h-3.5 w-3.5 coarse:h-4 coarse:w-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M5 5.5v13a1 1 0 0 0 1.55.83l9-6.5a1 1 0 0 0 0-1.66l-9-6.5A1 1 0 0 0 5 5.5Z" />
          <path d="M17.5 5h1.7a.8.8 0 0 1 .8.8v12.4a.8.8 0 0 1-.8.8h-1.7a.8.8 0 0 1-.8-.8V5.8a.8.8 0 0 1 .8-.8Z" />
        </svg>
      </Link>
      <button
        onClick={rollRandom}
        title={`随机下一首${scope}（Enter）`}
        aria-label={`随机下一首${scope}`}
        className={`${cls} w-7 text-xs coarse:w-14 coarse:text-xl`}
      >
        🎲
      </button>
    </div>
  )
}
