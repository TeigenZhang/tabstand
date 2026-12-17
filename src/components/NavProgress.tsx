'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'

// ============================================================
// Navigation progress bar — the "I heard your tap" signal.
//
// Song pages render on the server, so on a slow network a tap used to
// look ignored until the whole RSC payload arrived. (A loading.tsx
// would give an instant shell, but it streams the route — the 200
// goes out before notFound() runs, and the guest instance's 404 for
// other people's songs would turn into a soft 200.)
//
// So instead: any same-origin link click, or a programmatic push that
// announces itself with NAV_START_EVENT, starts a thin bar at the top;
// the pathname changing ends it.
// ============================================================

export const NAV_START_EVENT = 'tabstand:navstart'

// Fast networks finish before this — no flash on every tap
const SHOW_DELAY_MS = 120
// Something went wrong (offline, aborted) — don't spin forever
const GIVE_UP_MS = 20_000

/** Call right before router.push() so the bar shows for it too */
export function announceNavigation(): void {
  window.dispatchEvent(new Event(NAV_START_EVENT))
}

function isInAppNavigation(e: MouseEvent): boolean {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false
  const a = (e.target as Element | null)?.closest?.('a')
  if (!a || a.target || a.hasAttribute('download')) return false
  const url = new URL(a.href, location.href)
  return url.origin === location.origin && url.pathname !== location.pathname
}

export default function NavProgress() {
  const pathname = usePathname()
  const [pending, setPending] = useState(false)
  const [visible, setVisible] = useState(false)

  // Arrived — whatever was pending is done
  useEffect(() => setPending(false), [pathname])

  useEffect(() => {
    const start = () => setPending(true)
    const onClick = (e: MouseEvent) => {
      if (isInAppNavigation(e)) start()
    }
    // Capture phase: next/link calls preventDefault in its own handler
    document.addEventListener('click', onClick, true)
    window.addEventListener(NAV_START_EVENT, start)
    return () => {
      document.removeEventListener('click', onClick, true)
      window.removeEventListener(NAV_START_EVENT, start)
    }
  }, [])

  useEffect(() => {
    if (!pending) {
      setVisible(false)
      return
    }
    const show = setTimeout(() => setVisible(true), SHOW_DELAY_MS)
    const giveUp = setTimeout(() => setPending(false), GIVE_UP_MS)
    return () => {
      clearTimeout(show)
      clearTimeout(giveUp)
    }
  }, [pending])

  if (!visible) return null
  return (
    <div
      role="progressbar"
      aria-label="页面加载中"
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5"
    >
      <div className="animate-nav-progress h-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]" />
    </div>
  )
}
