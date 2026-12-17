import { NextRequest, NextResponse } from 'next/server'
import { readRecommendations } from '@/lib/recommendServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_LIMIT = 60

// GET /api/recommend?owner=<角色>&limit=30
//
// Pure disk read + in-memory ranking; nothing here touches 网易云 or
// the tab sites (that's `npm run recommend`, offline). The 网易云
// cookie never leaves the CLI's reach — this response carries only
// song titles, artists, play counts and cover URLs.
export async function GET(req: NextRequest) {
  const owner = req.nextUrl.searchParams.get('owner')?.trim() || undefined
  const limitParam = Number(req.nextUrl.searchParams.get('limit'))
  const limit = Number.isFinite(limitParam)
    ? Math.min(Math.max(1, Math.trunc(limitParam)), MAX_LIMIT)
    : 30

  try {
    return NextResponse.json(readRecommendations(owner, limit))
  } catch (error) {
    const message = error instanceof Error ? error.message : '读取推荐失败'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
