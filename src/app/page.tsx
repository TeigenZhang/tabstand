import { readManifest } from '@/lib/manifest'
import SongList from '@/components/SongList'
import ImportPanel from '@/components/ImportPanel'
import MoodPick from '@/components/MoodPick'
import DiscoverPanel from '@/components/DiscoverPanel'
import { OwnerProvider } from '@/lib/ownerContext'
import { isGuest } from '@/lib/guest'
import { SOURCE_LIST } from '../../scripts/lib/search-sources.mjs'

// Manifest is read per-request; a re-scan only needs a page refresh
export const dynamic = 'force-dynamic'

export default function HomePage() {
  const manifest = readManifest()
  // 访客模式 (:6061, the public instance): 看谱 only. 导入 writes to the
  // library and 找新歌 shows what I listen to on 网易云 — neither is a
  // guest's to touch, so the toolbar drops to 随便弹 alone. The routes behind them are gone too
  // (src/middleware.ts); this is just the UI agreeing with that.
  const guest = isGuest()

  return (
    <OwnerProvider owners={manifest.owners.map((o) => o.name)}>
    {/* Bottom padding clears the gesture bar so the last card row isn't
        pinned against it on a full-screen phone browser */}
    <main className="mx-auto max-w-5xl px-4 pt-8 sm:px-6 sm:pt-12 pb-[max(2rem,calc(env(safe-area-inset-bottom)+1rem))] sm:pb-12">
      {/* A phone can't hold identity and three actions on one line: it
          squeezes the tagline until it wraps one character per line and
          pushes 导入 off-screen entirely. So below sm the header stacks —
          identity, then a full-width three-up toolbar. */}
      <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 text-2xl shadow-lg shadow-amber-900/50 ring-1 ring-inset ring-white/20">
            🎸
          </span>
          <div className="min-w-0">
            <h1 className="font-display text-3xl font-bold tracking-wide sm:text-4xl">
              吉他谱
            </h1>
            {/* Each segment is its own nowrap item, so a narrow line breaks
                BETWEEN segments — never inside a word. The separator rides
                on the segment it precedes (a standalone · would be left
                dangling at the end of a wrapped line). 踏板翻页 is the
                least load-bearing claim, so it's the one that waits for
                room — the tablet band is where this line is tightest. */}
            <p className="mt-1 flex flex-wrap items-center gap-y-0.5 text-sm text-stone-400">
              <span className="whitespace-nowrap">
                <span className="font-tuner text-amber-400/90">
                  {manifest.total}
                </span>{' '}
                首
              </span>
              <span className="whitespace-nowrap before:mx-2 before:text-stone-600 before:content-['·']">
                拼音速搜
              </span>
              <span className="whitespace-nowrap before:mx-2 before:text-stone-600 before:content-['·']">
                多列看谱
              </span>
              <span className="hidden whitespace-nowrap before:mx-2 before:text-stone-600 before:content-['·'] md:inline">
                踏板翻页
              </span>
            </p>
          </div>
        </div>
        {/* Phone: equal thirds (flex-1). sm+: natural-width pills, as before. */}
        <div className="flex items-center gap-2 [&>button]:min-w-0 [&>button]:flex-1 [&>button]:whitespace-nowrap sm:shrink-0 sm:[&>button]:flex-none">
          <MoodPick songs={manifest.songs} categories={manifest.categories} />
          {!guest && <DiscoverPanel />}
          {!guest && (
            <ImportPanel
              categories={manifest.categories}
              sources={SOURCE_LIST}
              songs={manifest.songs.map((s) => ({
                category: s.category,
                name: s.name,
                title: s.title,
                pages: s.pages.length,
                versions: s.versions.length,
              }))}
            />
          )}
        </div>
      </header>
      <SongList manifest={manifest} />
    </main>
    </OwnerProvider>
  )
}
