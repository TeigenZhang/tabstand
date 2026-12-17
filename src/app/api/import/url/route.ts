import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { checkSameOrigin } from '@/lib/sameOrigin'
import { collectSheetImages, getDispatcher } from '../../../../../scripts/lib/grab-core.mjs'
import { parseTabTitle } from '../../../../../scripts/lib/parse-title.mjs'
import { ARTISTS } from '../../../../../scripts/lib/search-sources.mjs'
// @ts-ignore — plain-JS module shared with the CLI
import { isYopuUrl } from '../../../../../scripts/lib/yopu.mjs'
import { libraryArtists } from '@/lib/manifest'
import { importJitasheChordSheet } from '@/lib/jitasheImport'
// @ts-ignore — plain-JS module shared with the CLI
import { fetchJitashePage } from '../../../../../scripts/lib/jitashe.mjs'
import { importYopuSheet } from '@/lib/yopuImport'
import {
  assertPublicHttpUrl,
  listStaging,
  sweepStaging,
  writeStaging,
} from '@/lib/importServer'

// Scraping does network I/O — force the Node runtime, no caching
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST { url, name } → scrape into a staging area, return preview.
// Commit happens later via /api/import/commit.
export async function POST(req: NextRequest) {
  const crossOrigin = checkSameOrigin(req)
  if (crossOrigin) return crossOrigin
  try {
    // songHint/artistHint/confidence come from a search-result click
    // (already parsed with query context); the paste-URL path sends none
    // and we fall back to parsing the fetched page's <title>.
    const { url, name, songHint, artistHint, confidence, siteHint } = await req.json()
    if (!url || typeof url !== 'string') {
      return NextResponse.json({ error: '缺少 url' }, { status: 400 })
    }

    // SSRF guard: reject internal/reserved targets before fetching.
    // Note: fetch follows redirects, so a public host could still
    // 30x to an internal one — acceptable residual for a LAN tool;
    // the trust boundary is the network (keep off the public net).
    try {
      await assertPublicHttpUrl(url)
    } catch (guardError) {
      const message = guardError instanceof Error ? guardError.message : '非法网址'
      return NextResponse.json({ error: message }, { status: 400 })
    }

    const dispatcher = await getDispatcher()
    const hintArtist = typeof artistHint === 'string' ? artistHint.trim() : ''
    const hintSong = typeof songHint === 'string' ? songHint.trim() : ''

    // 有谱么 and 吉他社's online chord sheets carry no sheet images to
    // collect: the sheet is data, and we typeset our own pages from it.
    // Same staging shape out, so preview/commit downstream can't tell
    // the difference. A 吉他社 page that isn't a chord sheet comes back
    // null and goes to the image scraper. The artist is a real field
    // here, so it beats the hint, which is guessed from a result title.
    const jitashePage = await fetchJitashePage(url, { dispatcher })
    const typeset = isYopuUrl(url)
      ? await importYopuSheet(url, { dispatcher })
      : await importJitasheChordSheet(jitashePage, url)
    let images: { data: Buffer; ext: string }[]
    let meta: { song: string; artist: string; confidence: number }
    // Where this came from, recorded with the song so the viewer can
    // link back to the page. The site's display name comes from the
    // search row that was clicked; a pasted URL falls back to its host.
    let source: { site: string; url: string }
    if (typeset) {
      images = typeset.images
      meta = {
        song: hintSong || typeset.meta.song,
        artist: typeset.meta.artist || hintArtist,
        confidence: typeset.meta.confidence,
      }
      source = typeset.source
    } else {
      const scraped = await collectSheetImages(url, {
        name: name ?? '',
        dispatcher,
        page: jitashePage ?? undefined,
      })
      images = scraped.images
      // Prefer the search-click hint (parsed with query context); else
      // parse the page title. Never invent — blanks stay blank.
      const parsed = parseTabTitle(scraped.title, {
        knownArtists: [...ARTISTS, ...libraryArtists()],
      })
      meta = {
        song: hintSong || parsed.song,
        artist: hintArtist || parsed.artist,
        confidence: hintArtist ? Number(confidence) || 0 : parsed.confidence,
      }
      source = {
        site: typeof siteHint === 'string' ? siteHint.trim() : '',
        url,
      }
    }

    sweepStaging() // clear abandoned sessions before creating a new one
    const id = crypto.randomUUID()
    writeStaging(id, images, source)
    return NextResponse.json({ id, images: listStaging(id), meta })
  } catch (error) {
    const message = error instanceof Error ? error.message : '抓取失败'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
