import fs from 'node:fs'
import path from 'node:path'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { findSong, readManifest } from '@/lib/manifest'
import { LIBRARY_DIR } from '@/lib/libraryFs'
import SheetViewer from '@/components/SheetViewer'
import EditPanel from '@/components/EditPanel'
import SongNav from '@/components/SongNav'
import { OwnerProvider } from '@/lib/ownerContext'
import { isGuest } from '@/lib/guest'
import { coverSegments, coverUrl, libraryImgUrl } from '@/lib/songMedia'
import { readPageSize } from '../../../../../scripts/lib/img-variants.mjs'

// ============================================================
// Song page. Routes:
//   /song/<category>/<name>                  → main arrangement
//   /song/<category>/<name>/v/<version>      → alternate version
// ============================================================

export const dynamic = 'force-dynamic'

interface Props {
  params: { category: string; slug: string[] }
}

export default async function SongPage({ params }: Props) {
  const [rawName, versionMarker, rawVersion] = params.slug
  const name = decodeURIComponent(rawName ?? '')

  // readManifest() is already scoped to the guest 角色, so a hand-typed
  // URL for someone else's song lands on notFound() — the lock is the
  // same one the grid uses, not a second rule that could disagree.
  const manifest = readManifest()
  const song = findSong(manifest, params.category, name)
  if (!song) notFound()

  // Resolve which page set to show: main pages or a version's
  let pages = song.pages
  let versionName: string | null = null
  if (versionMarker === 'v' && rawVersion) {
    const version = song.versions.find(
      (v) => v.name === decodeURIComponent(rawVersion)
    )
    if (!version) notFound()
    pages = version.pages
    versionName = version.name
  }

  // Main sheet emptied out (e.g. split entirely into versions) but
  // versions remain → land on the first version instead of a blank
  if (!versionName && pages.length === 0 && song.versions.length > 0) {
    redirect(
      `/song/${song.category}/${encodeURIComponent(song.name)}/v/${encodeURIComponent(song.versions[0].name)}`
    )
  }

  const baseDir = versionName
    ? `${song.category}/${song.name}/versions/${versionName}`
    : `${song.category}/${song.name}`

  // mtime as a cache-buster: edits renumber files in place, so the
  // same URL can suddenly serve a different page — the version param
  // is what lets /api/img hand out a long-lived cache safely
  const fileVersion = (p: string): number => {
    try {
      return Math.trunc(fs.statSync(path.join(LIBRARY_DIR, baseDir, p)).mtimeMs)
    } catch {
      return 0
    }
  }

  const dirSegments = baseDir.split('/')
  // The viewer gets the ≤1600 px WebP; the sizes let it lay out every
  // page's paper before a single byte of it has arrived
  const sizes = await Promise.all(
    pages.map((p) => readPageSize(path.join(LIBRARY_DIR, baseDir, p)))
  )
  const versions = pages.map(fileVersion)
  const imageUrls = pages.map((p, i) => libraryImgUrl([...dirSegments, p], versions[i], 'view'))

  // Coming from the grid, the cover thumb of page 1 is already in the
  // browser cache — show it while the sharp page loads, so the first
  // thing a slow network shows is the sheet, not a spinner
  const cover = coverSegments(song)
  const firstIsCover =
    cover !== null && pages.length > 0 && cover.join('/') === `${baseDir}/${pages[0]}`
  const sheetPages = pages.map((_, i) => ({
    url: imageUrls[i],
    width: sizes[i]?.width ?? null,
    height: sizes[i]?.height ?? null,
    placeholder: i === 0 && firstIsCover ? coverUrl(song, 'thumb') : null,
  }))

  // Song hopping needs the whole roster (title for the tooltip, owner
  // for the role scope) — 99 songs of {category,name,title,owner} is a
  // few KB, cheaper than a round trip per hop.
  const navSongs = manifest.songs.map((s) => ({
    category: s.category,
    name: s.name,
    title: s.title,
    owner: s.owner,
  }))

  return (
    <OwnerProvider owners={manifest.owners.map((o) => o.name)}>
    <SheetViewer
      // Hopping to another song keeps the same route segment, so React
      // would reuse the scroll container — and open the new sheet at the
      // old scroll offset, mid-auto-scroll. Keying on identity forces a
      // clean remount: page 1, stopped, per-song prefs re-read.
      key={`${song.category}/${song.name}/${versionName ?? ''}`}
      title={versionName ? `${song.title} · ${versionName}` : song.title}
      pages={sheetPages}
      leading={
        <div className="flex shrink-0 items-center gap-1">
          <Link
            href="/"
            // Grows with its neighbours under a finger (coarse:) so the
            // left group stays one block instead of a ragged staircase
            className="tap-pad shrink-0 touch-manipulation rounded-lg px-2 py-1 text-sm text-stone-400 transition-colors hover:bg-stone-800 hover:text-stone-100 coarse:px-3 coarse:py-2.5"
          >
            {/* Phones give the label back to the title — the arrow alone
                still reads as "back", and 下一首 now shares this row */}
            ←<span className="hidden sm:inline"> 列表</span>
          </Link>
          <SongNav
            songs={navSongs}
            current={{ category: song.category, name: song.name }}
          />
        </div>
      }
      tabs={
        // Version switcher (only when alternates exist)
        song.versions.length > 0 ? (
          // overflow-x-auto forces overflow-y to auto as well, which would
          // clip .tap-pad's overlay. py-1 gives it room inside the strip;
          // -my-1 hands the height back so the bar (and the sheet) don't move.
          <nav className="flex min-w-0 shrink gap-1 overflow-x-auto coarse:-my-1 coarse:py-1">
            {song.pages.length > 0 && (
              <Link
                href={`/song/${song.category}/${encodeURIComponent(song.name)}`}
                className={`tap-pad touch-manipulation whitespace-nowrap rounded-md px-2 py-1 text-xs transition-colors coarse:px-3 coarse:py-2.5 coarse:text-sm ${
                  !versionName
                    ? 'bg-amber-500 text-stone-950'
                    : 'text-stone-400 hover:bg-stone-800'
                }`}
              >
                默认
              </Link>
            )}
            {song.versions.map((v) => (
              <Link
                key={v.name}
                href={`/song/${song.category}/${encodeURIComponent(song.name)}/v/${encodeURIComponent(v.name)}`}
                title={v.name}
                className={`tap-pad flex max-w-36 touch-manipulation whitespace-nowrap rounded-md px-2 py-1 text-xs transition-colors coarse:px-3 coarse:py-2.5 coarse:text-sm ${
                  versionName === v.name
                    ? 'bg-amber-500 text-stone-950'
                    : 'text-stone-400 hover:bg-stone-800'
                }`}
              >
                {/* truncate is overflow:hidden, and on the link itself it
                    would clip .tap-pad's own overlay — the long version
                    names were the one control a thumb still missed. Clip
                    the text, not the target. */}
                <span className="truncate">{v.name}</span>
              </Link>
            ))}
          </nav>
        ) : undefined
      }
      actions={
        <>
        {/* Way back to the page this sheet was imported from. Most
            useful for 有谱么, whose pages are typeset here and carry no
            watermark to trace — and whose original has playback and
            transposition this viewer doesn't. */}
        {song.source && (
          <a
            href={song.source.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`打开原页：${song.source.site}`}
            className="tap-pad flex h-7 touch-manipulation items-center gap-1 rounded-md bg-stone-900 px-2 text-xs text-stone-400 transition-colors hover:bg-stone-800 hover:text-stone-100 coarse:h-10 coarse:px-3 coarse:text-sm"
          >
            {/* The name is the useful part but the first thing to go
                when the bar is tight; the arrow alone still reads as
                "leaves this app". */}
            <span className="hidden max-w-24 truncate sm:inline">{song.source.site}</span>
            <span aria-hidden>↗</span>
            <span className="sr-only">打开原页</span>
          </a>
        )}
        {/* 访客模式 keeps 看谱 and drops 编辑 — the sheet, the version
            tabs, 下一首/随机 and auto-scroll all still work. */}
        {!isGuest() && (
          <EditPanel
            category={song.category}
            name={song.name}
            title={song.title}
            artist={song.artist ?? ''}
            owner={song.owner}
            owners={manifest.owners.map((o) => o.name)}
            version={versionName}
            pages={pages.map((p, i) => ({
              file: p,
              url: libraryImgUrl([...dirSegments, p], versions[i]),
              thumb: libraryImgUrl([...dirSegments, p], versions[i], 'thumb'),
            }))}
            hasVersions={song.versions.length > 0}
            versions={song.versions.map((v) => v.name)}
            mainPages={song.pages.length}
          />
        )}
        </>
      }
    />
    </OwnerProvider>
  )
}
