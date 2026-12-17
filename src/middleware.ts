import { NextResponse, type NextRequest } from 'next/server'
import { isGuest } from '@/lib/guest'

// ============================================================
// 访客模式 route gate.
//
// Hiding a button is not a permission. The public instance runs the
// SAME build as the local one, so every 导入 / 编辑 / 找新歌 route
// is compiled into it and answering on :6061 — the UI simply stops
// linking to them. This is the layer that makes them not exist.
//
// It is an ALLOWLIST on purpose. A denylist of "the routes that write
// today" is wrong the first time someone adds a route: the new one is
// public until somebody remembers. Here a new route is denied until
// somebody deliberately lists it, which is the failure direction we
// can live with.
//
// Note the gate is not about the HTTP method either: /api/recommend
// and /api/import/search are GETs, and they leak 网易云 listening
// history and fetch remote tab sites respectively. Read-only is not
// the same as harmless.
//
// 404, not 403: the guest has no path to becoming authorized, so
// "not here" is the honest answer and it names nothing the full app
// can do. Page requests bounce to the library instead — a friend who
// follows a stale bookmark should see sheets, not a dead end.
// ============================================================

const ALLOWED: RegExp[] = [
  /^\/$/, //                          library grid
  /^\/song\//, //                     sheet viewer
  /^\/api\/img\//, //                 sheet images (owner-scoped in the route)
  /^\/manifest\.webmanifest$/, //     PWA install (加到主屏幕)
  /^\/icon(-\d+)?\.(png|svg)$/,
  /^\/apple-touch-icon\.png$/,
  /^\/favicon\.ico$/,
]

export function middleware(req: NextRequest) {
  if (!isGuest()) return NextResponse.next()

  const { pathname } = req.nextUrl
  const readOnly = req.method === 'GET' || req.method === 'HEAD'
  if (readOnly && ALLOWED.some((allowed) => allowed.test(pathname))) {
    return NextResponse.next()
  }

  // A denied PAGE read bounces to the library — a friend following a
  // stale bookmark should land on sheets, not a dead end.
  if (readOnly && !pathname.startsWith('/api/')) {
    return NextResponse.redirect(new URL('/', req.url))
  }

  // Everything else ends here rather than bouncing. A redirect is 307
  // by default, which PRESERVES the method: a denied POST would be
  // re-POSTed to `/`, get denied again, and bounce forever. A refusal
  // has to terminate — the client asked for something that isn't here,
  // and "go look over there" is not an answer to that.
  return NextResponse.json({ error: 'not found' }, { status: 404 })
}

export const config = {
  // Build output and image optimizer are served before this ever runs;
  // everything else — pages, API routes, public/ files — goes through.
  matcher: ['/((?!_next/static|_next/image).*)'],
}
