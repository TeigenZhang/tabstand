'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { Manifest, Song } from '@/lib/manifest'
import { coverUrl, pageCount } from '@/lib/songMedia'
import { useOwner } from '@/lib/ownerContext'
import {
  readBrowseState,
  reconcileBrowseState,
  writeBrowseState,
  type BrowseState,
} from '@/lib/browseState'
import { useRestoreEffect } from '@/lib/useRestoreEffect'
import { orderSongs, type SongSort } from '@/lib/songOrder'

// ============================================================
// Song browser — thumbnail card grid with category tabs and
// pinyin quick search. Each card shows the top of the first
// page so a song is recognizable at a glance.
// ============================================================

const enc = (s: string) => encodeURIComponent(s)

function matches(song: Song, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  // Direct substring match works for Chinese (e.g. 「这」), and
  // covers the artist too (e.g. 「周杰伦」 lists all his songs).
  // Match the DISPLAY title, not the (possibly disambiguated) dir name.
  if (song.title.toLowerCase().includes(q)) return true
  if (song.artist && song.artist.toLowerCase().includes(q)) return true
  // Pinyin / initials only apply to latin input — a Chinese query
  // normalizes to '' and includes('') is always true, which would
  // wrongly match every song. Guard against the empty key.
  const key = q.replace(/[^a-z0-9]/g, '')
  if (!key) return false
  return (
    song.pinyin.includes(key) ||
    song.initials.includes(key) ||
    (song.artistPinyin ?? '').includes(key) ||
    (song.artistInitials ?? '').includes(key)
  )
}

export default function SongList({ manifest }: { manifest: Manifest }) {
  const firstCategory = manifest.categories[0]?.key ?? 'strumming'

  // Defaults are deterministic so the server HTML and the first client
  // render agree; the remembered filters are applied on mount below.
  const [category, setCategory] = useState(firstCategory)
  const [query, setQuery] = useState('')
  const [artistFilter, setArtistFilter] = useState<string | null>(null)
  const [sort, setSort] = useState<SongSort>('title')
  const [isNarrow, setIsNarrow] = useState(false)
  // The card just tapped — dimmed with 打开中 until the sheet replaces
  // this page (a slow network can take a few seconds to get there)
  const [opening, setOpening] = useState<string | null>(null)
  // A navigation that never lands (offline, back pressed mid-flight)
  // must not leave the card dimmed for good
  useEffect(() => {
    if (!opening) return
    const clear = () => setOpening(null)
    const timer = setTimeout(clear, 20_000)
    window.addEventListener('pageshow', clear)
    window.addEventListener('popstate', clear)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pageshow', clear)
      window.removeEventListener('popstate', clear)
    }
  }, [opening])

  // owner === null → 全部 (all roles). Shared via context so the picker
  // ("随便弹") follows the same role, the default lands on the primary role,
  // and the choice survives navigating into a sheet and back.
  //
  // 多角色展示默认关着（朋友来了才打开）：关着时 rolesOn === false，角色栏
  // 整条不出现，owner 恒为主角色 —— 见 ownerContext。
  const { owner, setOwner, rolesOn, setRolesOn, canUseRoles } = useOwner()
  const owners = manifest.owners ?? []
  const showOwnerFilter = rolesOn && owners.length > 1

  // Opening a sheet and coming back remounts this component with the
  // defaults above — the last category / artist / search go back in here,
  // before the first paint so the grid never flashes the whole library.
  useRestoreEffect(() => {
    const restored = reconcileBrowseState(
      readBrowseState(),
      manifest,
      firstCategory
    )
    setCategory(restored.category)
    setArtistFilter(restored.artist)
    setQuery(restored.query)
    setSort(restored.sort)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Every filter change goes through one of the pick*/clear helpers below,
  // so the stored snapshot can't drift away from what's on screen.
  const persist = (patch: Partial<BrowseState>) =>
    writeBrowseState({ category, artist: artistFilter, query, sort, ...patch })

  // Placeholder copy can't respond to breakpoints in CSS — track it here
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)')
    const update = () => setIsNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // Artists present in the current category (and owner), most songs first
  const artists = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of manifest.songs) {
      if (s.category !== category || !s.artist) continue
      if (owner && s.owner !== owner) continue
      counts.set(s.artist, (counts.get(s.artist) ?? 0) + 1)
    }
    return Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')
    )
  }, [manifest.songs, category, owner])

  const pickCategory = (key: string) => {
    setCategory(key)
    setArtistFilter(null) // the filter belongs to the old category's list
    persist({ category: key, artist: null })
  }

  const pickOwner = (next: string | null) => {
    setOwner(next) // the role persists itself, in ownerContext
    setArtistFilter(null) // artists differ per owner; drop the stale pick
    persist({ artist: null })
  }

  // 打开不动别的筛选（视图本来就停在主角色，开了也没变）；关掉等于把角色
  // 拨回主角色，此时选中的歌手可能只属于别人的谱，得跟着清掉。
  const toggleRoles = (on: boolean) => {
    setRolesOn(on)
    if (!on) {
      setArtistFilter(null)
      persist({ artist: null })
    }
  }

  const pickArtist = (next: string | null) => {
    setArtistFilter(next)
    persist({ artist: next })
  }

  // 按歌名 ⇄ 按添加时间（最新在前）— one quiet toggle, remembered like
  // the other filters so a batch of imports stays on top across visits.
  const toggleSort = () => {
    const next: SongSort = sort === 'added' ? 'title' : 'added'
    setSort(next)
    persist({ sort: next })
  }

  const changeQuery = (next: string) => {
    setQuery(next)
    persist({ query: next })
  }

  const clearFilters = () => {
    setQuery('')
    setArtistFilter(null)
    persist({ query: '', artist: null })
  }

  // Count per category, scoped to the selected owner — the tab badges
  const categoryCount = (key: string) =>
    manifest.songs.filter(
      (s) => s.category === key && (!owner || s.owner === owner)
    ).length

  const visible = useMemo(
    () =>
      orderSongs(
        manifest.songs.filter(
          (s) =>
            s.category === category &&
            (!owner || s.owner === owner) &&
            (!artistFilter || s.artist === artistFilter) &&
            matches(s, query)
        ),
        sort
      ),
    [manifest.songs, category, owner, artistFilter, query, sort]
  )

  return (
    <div>
      {/* 分角色 — whose collection. 只在「朋友模式」打开时出现（默认关）。 */}
      {showOwnerFilter && (
        <div className="mb-5 flex items-center gap-2 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-xs text-stone-500">角色</span>
          <div className="inline-flex gap-1 rounded-full bg-stone-900/80 p-1 ring-1 ring-stone-800">
            {[{ name: null as string | null, count: manifest.total }, ...owners].map(
              (o) => {
                const active = owner === o.name
                return (
                  <button
                    key={o.name ?? '__all__'}
                    onClick={() => pickOwner(o.name)}
                    className={`shrink-0 rounded-full px-4 py-1.5 text-sm font-medium transition-all duration-200 ${
                      active
                        ? 'bg-amber-500 text-stone-950 shadow-md shadow-amber-900/40'
                        : 'text-stone-400 hover:text-stone-100'
                    }`}
                  >
                    {o.name ?? '全部'}
                    <span
                      className={`font-tuner ml-1.5 text-xs ${active ? 'opacity-70' : 'opacity-50'}`}
                    >
                      {o.count}
                    </span>
                  </button>
                )
              }
            )}
          </div>
          {/* 朋友走了就收起来 —— 回到只有主角色的默认视图 */}
          <button
            onClick={() => toggleRoles(false)}
            title="收起角色，只看自己的谱"
            className="shrink-0 rounded-full border border-stone-800 px-2.5 py-1 text-xs text-stone-500 transition-colors hover:border-stone-600 hover:text-stone-200"
          >
            收起
          </button>
        </div>
      )}

      {/* Search */}
      <div className="group relative mb-5">
        <svg
          className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-500 transition-colors group-focus-within:text-amber-400"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <circle cx="11" cy="11" r="7" />
          <path strokeLinecap="round" d="m20 20-3.5-3.5" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(e) => changeQuery(e.target.value)}
          placeholder={
            isNarrow
              ? '搜歌名 / 歌手 / 拼音'
              : '搜索歌名 / 歌手 / 拼音 / 首字母（nfgn）'
          }
          autoComplete="off"
          className="w-full rounded-2xl border border-stone-800 bg-stone-900/60 py-3 pl-12 pr-4 text-base text-stone-100 outline-none transition-all duration-200 placeholder:text-stone-500 focus:border-amber-500/60 focus:bg-stone-900 focus:shadow-[0_0_0_4px_rgba(245,158,11,0.10)]"
        />
      </div>

      {/* Category tabs + live result feedback */}
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="inline-flex gap-1 rounded-full bg-stone-900/80 p-1 ring-1 ring-stone-800">
          {manifest.categories.map(({ key, label }) => {
            const count = categoryCount(key)
            const active = category === key
            return (
              <button
                key={key}
                onClick={() => pickCategory(key)}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition-all duration-200 ${
                  active
                    ? 'bg-amber-500 text-stone-950 shadow-md shadow-amber-900/40'
                    : 'text-stone-400 hover:text-stone-100'
                }`}
              >
                {label}
                <span className={`font-tuner ml-1.5 text-xs ${active ? 'opacity-70' : 'opacity-50'}`}>
                  {count}
                </span>
              </button>
            )
          })}
        </div>

        {/* 右端两件事：打开多角色的入口，和筛选结果反馈。装在同一个容器里，
            于是任一件缺席时另一件仍然靠右，不会被 justify-between 甩到中间。 */}
        <div className="flex shrink-0 items-center gap-2">
          {/* 排序：默认按歌名；点亮后最新添加的排最前 */}
          <button
            onClick={toggleSort}
            aria-pressed={sort === 'added'}
            title={sort === 'added' ? '正在按添加时间排（最新在前），点一下改回按歌名' : '按添加时间排，最新的在前'}
            className={`shrink-0 rounded-full border px-2.5 py-1 text-xs transition-colors ${
              sort === 'added'
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-stone-800 text-stone-500 hover:border-stone-600 hover:text-stone-200'
            }`}
          >
            <span aria-hidden>🕒</span>
            <span className="ml-1">最新</span>
          </button>

          {/* 打开多角色展示的入口。库里不止一个角色才有意义，且只在关着时
              露面——开着的时候角色栏本身就是状态，收起按钮也在那条上。
              一枚安静的小按钮，不占一整行。 */}
          {canUseRoles && !rolesOn && (
            <button
              onClick={() => toggleRoles(true)}
              title="朋友来了——显示其他人的谱"
              className="shrink-0 rounded-full border border-stone-800 px-2.5 py-1 text-xs text-stone-500 transition-colors hover:border-stone-600 hover:text-stone-200"
            >
              <span aria-hidden>👥</span>
              <span className="ml-1 hidden sm:inline">角色</span>
            </button>
          )}

          {/* Only when a filter narrows the list — quiet otherwise */}
          {(query.trim() || artistFilter) && (
            <p className="flex shrink-0 items-center gap-2 text-xs text-stone-500">
              找到
              <span className="font-tuner text-amber-400/90">
                {visible.length}
              </span>
              首
              <button
                onClick={clearFilters}
                className="rounded-full border border-stone-800 px-2 py-0.5 text-stone-400 transition-colors hover:border-stone-600 hover:text-stone-100"
              >
                清除
              </button>
            </p>
          )}
        </div>
      </div>

      {/* Artist filter — only when this category has tagged songs */}
      {artists.length > 0 && (
        <div className="mb-6 flex gap-1.5 overflow-x-auto pb-1 [mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]">
          <button
            onClick={() => pickArtist(null)}
            className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              artistFilter === null
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-stone-800 bg-stone-900/60 text-stone-400 hover:border-stone-700 hover:text-stone-200'
            }`}
          >
            全部歌手
          </button>
          {artists.map(([artist, count]) => {
            const active = artistFilter === artist
            return (
              <button
                key={artist}
                onClick={() => pickArtist(active ? null : artist)}
                className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                    : 'border-stone-800 bg-stone-900/60 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                }`}
              >
                {artist}
                <span className="font-tuner ml-1 opacity-60">{count}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Card grid */}
      {visible.length === 0 ? (
        <div className="py-20 text-center">
          <p className="text-3xl opacity-40">🎸</p>
          <p className="mt-3 text-sm text-stone-500">
            {query.trim() ? (
              <>没有找到「<span className="text-stone-300">{query.trim()}</span>」</>
            ) : (
              '没有匹配的歌曲'
            )}
          </p>
          {artistFilter && (
            <p className="mt-1.5 text-xs text-stone-600">
              已限定歌手：{artistFilter}
            </p>
          )}
          {(query.trim() || artistFilter) && (
            <button
              onClick={clearFilters}
              className="mt-5 rounded-full border border-stone-700 px-4 py-1.5 text-sm text-stone-300 transition-colors hover:border-amber-500/50 hover:text-amber-300"
            >
              清空筛选
            </button>
          )}
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
          {visible.map((song, i) => {
            const cover = coverUrl(song)
            // Arrangements = versions + the main sheet (if it still
            // has pages — a fully-split song is version-only)
            const versions =
              song.versions.length + (song.pages.length > 0 ? 1 : 0)
            return (
              <li
                key={`${song.category}/${song.name}`}
                className="animate-fade-up"
                style={{ animationDelay: `${Math.min(i, 16) * 28}ms` }}
              >
                <Link
                  href={`/song/${song.category}/${enc(song.name)}`}
                  onClick={(e) => {
                    if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) {
                      setOpening(`${song.category}/${song.name}`)
                    }
                  }}
                  className="group block overflow-hidden rounded-xl border border-stone-800 bg-gradient-to-b from-stone-900/70 to-stone-900/40 transition-all duration-200 hover:-translate-y-0.5 hover:border-amber-500/40 hover:shadow-lg hover:shadow-amber-950/30 active:scale-[0.985] active:duration-75"
                >
                  {/* Paper-toned placeholder shows through while lazy covers load */}
                  <div className="relative aspect-[3/4] overflow-hidden bg-[#f0ead9]">
                    {cover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={cover}
                        alt={song.title}
                        // Off-screen covers wait until scrolled near; the
                        // thumb variant keeps each one ~30 KB, not ~275 KB
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full bg-white object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-3xl text-stone-400">
                        🎼
                      </div>
                    )}
                    {/* Hairline paper edge + soft vignette under the badge */}
                    <span className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-stone-950/15" />
                    <span className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-black/25 to-transparent" />
                    <span className="font-tuner absolute right-1.5 top-1.5 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                      {pageCount(song)}页
                    </span>
                    {opening === `${song.category}/${song.name}` && (
                      <span className="absolute inset-0 flex items-center justify-center bg-stone-950/45 backdrop-blur-[1px]">
                        <span className="flex items-center gap-1.5 rounded-full bg-stone-950/85 px-3 py-1.5 text-xs text-amber-300">
                          <span className="h-3 w-3 animate-spin rounded-full border-2 border-amber-400/30 border-t-amber-400" />
                          打开中
                        </span>
                      </span>
                    )}
                    {/* Whose collection — only in the 全部 (all-roles) view */}
                    {showOwnerFilter && owner === null && (
                      <span className="absolute left-1.5 top-1.5 rounded-md bg-amber-500/85 px-1.5 py-0.5 text-[11px] font-medium text-stone-950 backdrop-blur-sm">
                        {song.owner}
                      </span>
                    )}
                  </div>
                  <div className="px-2.5 py-2">
                    <span className="block truncate text-sm font-medium text-stone-100 transition-colors group-hover:text-amber-300">
                      {song.title}
                    </span>
                    {(song.artist || versions > 1) && (
                      <span className="mt-0.5 block truncate text-xs text-stone-500">
                        {song.artist}
                        {song.artist && versions > 1 && ' · '}
                        {versions > 1 && (
                          <span className="text-amber-500/80">{versions} 个版本</span>
                        )}
                      </span>
                    )}
                  </div>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
