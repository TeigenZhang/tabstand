'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

// ============================================================
// One page of the sheet viewer, built for slow networks:
//
//   · The paper is laid out at the page's real aspect ratio before a
//     byte arrives (the server sends the size), so there's always a
//     sheet-shaped thing on screen — never a black hole.
//   · Page 1 can show the grid's cover thumb (already in the browser
//     cache) until the sharp version lands.
//   · `active` gates the request: the viewer opens pages in reading
//     order instead of letting seven scans split a thin pipe.
//   · A failed load retries once by itself, then offers a button.
// ============================================================

export interface SheetPageData {
  url: string
  width: number | null
  height: number | null
  /** Low-res stand-in shown until the page loads (page 1's cover thumb) */
  placeholder: string | null
}

type Status = 'wait' | 'ok' | 'err'

const DEFAULT_ASPECT = 0.72 // typical tab page (width / height)
const AUTO_RETRIES = 1
const AUTO_RETRY_MS = 1500
// A stalled connection neither loads nor errors for minutes. Past this,
// let the next page start anyway (this one keeps trying in place) —
// otherwise one stuck page halts the whole read-ahead queue.
const STALL_MS = 12_000

interface Props {
  page: SheetPageData
  /** 0-based position in the sheet */
  index: number
  title: string
  /** May this page start downloading yet? Once true, stays true. */
  active: boolean
  filter: string
  /** First outcome (loaded or failed) — lets the next page start */
  onSettled: (index: number) => void
  /** Natural aspect ratio, reported when the server didn't know it */
  onMeasured?: (aspect: number) => void
}

export default function SheetPage({
  page,
  index,
  title,
  active,
  filter,
  onSettled,
  onMeasured,
}: Props) {
  const [status, setStatus] = useState<Status>('wait')
  const [attempt, setAttempt] = useState(0)
  const [measured, setMeasured] = useState<number | null>(null)
  const settledRef = useRef(false)
  const number = index + 1
  const imgRef = useRef<HTMLImageElement>(null)

  const known = page.width && page.height ? page.width / page.height : null
  const aspect = known ?? measured ?? DEFAULT_ASPECT
  const src = attempt > 0 ? `${page.url}&r=${attempt}` : page.url

  const settle = useCallback(() => {
    if (settledRef.current) return
    settledRef.current = true
    onSettled(index)
  }, [onSettled, index])

  const markLoaded = useCallback(
    (im: HTMLImageElement) => {
      if (!known && im.naturalWidth && im.naturalHeight) {
        const a = im.naturalWidth / im.naturalHeight
        setMeasured(a)
        onMeasured?.(a)
      }
      setStatus('ok')
      settle()
    },
    [known, onMeasured, settle]
  )

  const markFailed = useCallback(() => {
    setStatus('err')
    settle()
  }, [settle])

  // A server-rendered <img> can finish (from cache, or by failing)
  // before React attaches onLoad/onError — read the outcome off the
  // element itself so the paper doesn't stay blank forever
  useEffect(() => {
    const im = imgRef.current
    if (!im || !im.complete) return
    if (im.naturalWidth > 0) markLoaded(im)
    else if (im.currentSrc) markFailed()
  }, [src, active, markLoaded, markFailed])

  useEffect(() => {
    if (!active || status !== 'wait') return
    const timer = setTimeout(settle, STALL_MS)
    return () => clearTimeout(timer)
  }, [active, status, settle])

  const retry = useCallback(() => {
    setAttempt((a) => a + 1)
    setStatus('wait')
  }, [])

  // One quiet retry: on a flaky link most failures are a dropped
  // connection, and the second try just works
  useEffect(() => {
    if (status !== 'err' || attempt >= AUTO_RETRIES) return
    const timer = setTimeout(retry, AUTO_RETRY_MS)
    return () => clearTimeout(timer)
  }, [status, attempt, retry])

  const showPlaceholder = page.placeholder !== null && status !== 'ok'
  const gaveUp = status === 'err' && attempt >= AUTO_RETRIES

  return (
    <div className="flex min-h-0 items-center justify-center py-2 [container-type:size]">
      <div
        className="sheet-paper relative overflow-hidden rounded-[3px] bg-[#f4f1ea] shadow-md shadow-black/40"
        style={{ aspectRatio: aspect, '--aspect': aspect, filter } as React.CSSProperties}
      >
        {showPlaceholder && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={page.placeholder ?? undefined}
            alt=""
            aria-hidden
            decoding="async"
            className="absolute inset-0 h-full w-full bg-white object-contain"
          />
        )}

        {!showPlaceholder && status !== 'ok' && !gaveUp && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-stone-400">
            <span className="font-tuner text-sm">第 {number} 页</span>
            <span className="flex gap-1" aria-label="加载中">
              {[0, 1, 2].map((d) => (
                <span
                  key={d}
                  className="h-1.5 w-1.5 animate-pulse rounded-full bg-stone-400"
                  style={{ animationDelay: `${d * 200}ms` }}
                />
              ))}
            </span>
          </div>
        )}

        {active && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imgRef}
            key={src}
            src={src}
            alt={`${title} 第 ${number} 页`}
            decoding="async"
            onLoad={(e) => markLoaded(e.currentTarget)}
            onError={markFailed}
            className={`absolute inset-0 h-full w-full bg-white object-contain transition-opacity duration-300 ${
              status === 'ok' ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {/* Sharp version still on its way — say so, but stay out of the way */}
        {showPlaceholder && !gaveUp && (
          <span className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur-sm">
            清晰版加载中…
          </span>
        )}

        {gaveUp && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#f4f1ea]/80 text-stone-500">
            <span className="text-sm">第 {number} 页没加载出来</span>
            <button
              // The sheet turns pages on tap — this tap means "retry" only
              onClick={(e) => {
                e.stopPropagation()
                retry()
              }}
              className="touch-manipulation rounded-full border border-stone-400 px-4 py-1.5 text-sm text-stone-600 transition-colors hover:border-amber-600 hover:text-amber-700"
            >
              重试
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
