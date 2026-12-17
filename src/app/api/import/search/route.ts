import { NextRequest, NextResponse } from 'next/server'
import { getDispatcher } from '../../../../../scripts/lib/grab-core.mjs'
import { searchAll } from '../../../../../scripts/lib/search-sources.mjs'
import { libraryArtists, librarySiteCounts } from '@/lib/manifest'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_QUERY_LEN = 80

// GET /api/import/search?q=<song>&sources=jitashe,echangwang&category=strumming
// Aggregates results across the SSR-parseable source sites. `sources`
// (optional, comma-separated stable ids) restricts which sites run;
// omitted → all searchable sources. Unknown ids are dropped by
// searchAll, so a bad value just narrows the set, never SSRFs.
// `category` (optional) is the shelf the import targets; it only nudges
// ranking (弹唱 vs 指弹), so an unknown value is simply ignored.
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams
  const sourcesParam = params.get('sources')?.trim()
  return search({
    q: params.get('q'),
    sources: sourcesParam ? sourcesParam.split(',') : undefined,
    category: params.get('category'),
  })
}

// POST /api/import/search  { q, sources, category?, carry }
// Incremental add: searches only `sources` and ranks the result
// together with `carry` (the rows already on screen for this query),
// so ticking 有谱么 mid-search doesn't re-fetch every other site.
// A POST because the carried rows don't fit in a URL.
export async function POST(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求格式错误', results: [], sources: [] }, { status: 400 })
  }
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  return search({
    q: typeof b.q === 'string' ? b.q : null,
    sources: Array.isArray(b.sources) ? b.sources.filter((x) => typeof x === 'string') : undefined,
    category: typeof b.category === 'string' ? b.category : null,
    carry: b.carry,
  })
}

async function search(input: {
  q: string | null
  sources?: string[]
  category: string | null
  carry?: unknown
}) {
  const q = input.q?.trim().slice(0, MAX_QUERY_LEN)
  if (!q) return NextResponse.json({ results: [], sources: [] })

  const sources = input.sources?.map((s) => s.trim()).filter(Boolean)
  const category = input.category?.trim() || undefined

  try {
    const dispatcher = await getDispatcher()
    const { results, sources: status } = await searchAll(q, dispatcher, {
      sources: sources?.length ? sources : undefined,
      libraryArtists: libraryArtists(),
      siteCounts: librarySiteCounts(),
      category,
      carry: input.carry,
    })
    return NextResponse.json({ results, sources: status })
  } catch (error) {
    const message = error instanceof Error ? error.message : '搜索失败'
    return NextResponse.json({ error: message, results: [], sources: [] }, { status: 502 })
  }
}
