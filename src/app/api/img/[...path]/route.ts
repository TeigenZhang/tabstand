import fs from 'node:fs/promises'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import { guestOwner } from '@/lib/guest'
import { readManifest } from '@/lib/manifest'
import { safeLibrarySegments } from '@/lib/libraryPath'
import { getVariant, isVariant } from '../../../../../scripts/lib/img-variants.mjs'

// ============================================================
// Tab image server — library/ lives outside public/ (private,
// gitignored content), so images are read on demand here with
// path-traversal and extension-whitelist checks.
//
//   ?s=thumb | ?s=view  → a resized WebP (scripts/lib/img-variants)
//                         instead of the full scan — the grid and
//                         the viewer never need the original's bytes
//   ?v=<mtime/rev>      → the URL names one exact revision, so it
//                         can be cached for good: a revisit on a bad
//                         network costs zero requests, not one
//                         revalidation round trip per page
// ============================================================

// Unversioned URLs (hand-typed, old links) keep a short lifetime
const SHORT_CACHE = 'public, max-age=3600'
// Every in-app URL carries ?v=, and edits always move it (libraryFs
// touches mtime on rename) — 30 days is "forever" for a browser cache
const VERSIONED_CACHE = 'public, max-age=2592000, immutable'

const LIBRARY_DIR = path.join(process.cwd(), 'library')

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.jfif': 'image/jpeg',
  '.webp': 'image/webp',
}

export async function GET(
  req: NextRequest,
  { params }: { params: { path: string[] } }
) {
  // Segments first: a decoded %2F inside one would let the scope check
  // below and the file we open disagree about which song this is
  const segments = safeLibrarySegments(params.path)
  if (!segments) {
    return NextResponse.json({ error: 'invalid path' }, { status: 400 })
  }
  const filePath = path.normalize(path.join(LIBRARY_DIR, ...segments))

  // Defence in depth: resolved path must stay inside library/
  if (!filePath.startsWith(LIBRARY_DIR + path.sep)) {
    return NextResponse.json({ error: 'invalid path' }, { status: 400 })
  }

  const mimeType = MIME_TYPES[path.extname(filePath).toLowerCase()]
  if (!mimeType) {
    return NextResponse.json({ error: 'unsupported type' }, { status: 400 })
  }

  // 访客模式：the manifest is scoped to one 角色, but library/ on disk
  // still holds every role's scans — and this route takes a path, not a
  // song. Without this the other collections are one guessed directory
  // name away (they're just song titles), scoped UI or not.
  if (guestOwner() && !inScopedLibrary(segments)) {
    return NextResponse.json({ error: 'not found' }, { status: 404 })
  }

  const cacheControl = req.nextUrl.searchParams.has('v') ? VERSIONED_CACHE : SHORT_CACHE
  const variant = req.nextUrl.searchParams.get('s')

  try {
    if (isVariant(variant)) {
      // Vary: the same URL answers WebP or the original depending on
      // what the client says it can decode
      const headers = { 'Cache-Control': cacheControl, Vary: 'Accept' }
      if (acceptsWebp(req)) {
        const out = await variantOrNull(filePath, variant as string)
        if (out) {
          return imageResponse(out.data, out.contentType ?? mimeType, headers)
        }
        // Encoding failed (likely transient: EMFILE, memory) — the full
        // scan stands in, but mustn't be pinned to this URL for 30 days
        return imageResponse(await fs.readFile(filePath), mimeType, {
          ...headers,
          'Cache-Control': SHORT_CACHE,
        })
      }
      return imageResponse(await fs.readFile(filePath), mimeType, headers)
    }
    return imageResponse(await fs.readFile(filePath), mimeType, {
      'Cache-Control': cacheControl,
    })
  } catch {
    return NextResponse.json({ error: 'not found' }, { status: 404 })
  }
}

function acceptsWebp(req: NextRequest): boolean {
  return (req.headers.get('accept') ?? '').includes('image/webp')
}

// A missing source rethrows (→ 404); a file sharp can't decode falls
// back to the original bytes rather than breaking the page
async function variantOrNull(
  filePath: string,
  variant: string
): Promise<{ data: Buffer; contentType: string | null } | null> {
  try {
    return await getVariant(filePath, variant)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') throw err
    return null
  }
}

function imageResponse(
  data: Buffer,
  contentType: string,
  headers: Record<string, string>
): NextResponse {
  // A Buffer is a valid response body at runtime; the cast just bridges
  // @types/node's generic Buffer<ArrayBufferLike> to DOM BodyInit.
  return new NextResponse(data as unknown as BodyInit, {
    headers: { 'Content-Type': contentType, ...headers },
  })
}

// `<category>/<song>/...` — the two leading segments identify the song
// for both layouts this route serves: `<cat>/<song>/<page>` and
// `<cat>/<song>/versions/<v>/<page>`. Anything the scoped manifest
// doesn't list is not this guest's to read.
function inScopedLibrary([category, name]: string[]): boolean {
  if (!category || !name) return false
  return readManifest().songs.some(
    (s) => s.category === category && s.name === name
  )
}
