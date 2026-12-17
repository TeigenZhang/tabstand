import { NextRequest, NextResponse } from 'next/server'
// @ts-ignore — plain-JS module shared with the CLI
import { getDispatcher } from '../../../../../../scripts/lib/grab-core.mjs'
// @ts-ignore — plain-JS module shared with the CLI
import { parseYopuUrl, yopuViewUrl } from '../../../../../../scripts/lib/yopu.mjs'
import { readThumbCache, writeThumbCache } from '@/lib/thumbCache'
import { renderYopuFirstPage, yopuPreviewKey } from '@/lib/yopuImport'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/import/preview/yopu?code=<sheet code>
//
// Serves page one of a 有谱么 sheet, typeset locally. There is no
// remote image to proxy here — the source ships data, not pictures —
// so /api/import/thumb (a proxy with a host allowlist) is the wrong
// shape and this serves the render directly instead.
//
// Normally a cache hit: /api/import/preview rendered and stored the
// page a moment ago. A miss (evicted, or the URL was opened cold) just
// renders again — one API call, same as any other preview click.
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code')
  // Round-trip through the URL parser so `code` can only ever be a
  // real sheet code — it is about to become part of an outbound URL.
  if (!code || parseYopuUrl(yopuViewUrl(code)) !== code) {
    return NextResponse.json({ error: '非法曲谱编号' }, { status: 400 })
  }

  const key = yopuPreviewKey(code)
  const cached = readThumbCache(key)
  if (cached) return servePng(cached.data)

  try {
    const dispatcher = await getDispatcher()
    const data = await renderYopuFirstPage(yopuViewUrl(code), { dispatcher })
    writeThumbCache(key, { data, contentType: 'image/png' })
    return servePng(data)
  } catch (error) {
    const message = error instanceof Error ? error.message : '预览失败'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}

function servePng(data: Buffer): NextResponse {
  // A Buffer is a valid response body at runtime; the cast just bridges
  // @types/node's generic Buffer<ArrayBufferLike> to DOM BodyInit.
  return new NextResponse(data as unknown as BodyInit, {
    headers: {
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=604800, immutable',
    },
  })
}
