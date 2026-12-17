import { NextRequest, NextResponse } from 'next/server'
import { checkSameOrigin } from '@/lib/sameOrigin'
import { withSeenLock } from '@/lib/recommendServer'
import { markSeen, readSeen, writeSeen } from '../../../../../scripts/lib/reco-seen.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_NAME_LEN = 120
const MAX_KEY_LEN = 200
// One panel-full plus slack. A request claiming to have shown two
// thousand cards is not a user, it's a bug or a script.
const MAX_KEYS = 200

const read = readSeen as () => { owners: Record<string, unknown> }
const write = writeSeen as (seen: unknown) => void
const mark = markSeen as (
  seen: unknown,
  owner: string,
  keys: string[],
  now: number
) => { owners: Record<string, unknown> }

// POST { owner, keys: string[] }
//
// "I have laid eyes on these." The badge on the closed panel counts
// suggestions that are NOT in this set, which is the only reason 找新歌
// can now say anything without being clicked first.
//
// Deliberately not a verdict. Seeing a card is not judging it: this
// store must never make a song stop being suggested, or opening the
// panel would quietly bury whatever you didn't act on that day.
export async function POST(req: NextRequest) {
  const crossOrigin = checkSameOrigin(req)
  if (crossOrigin) return crossOrigin

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }

  const { owner, keys } = (body ?? {}) as Record<string, unknown>

  if (typeof owner !== 'string' || !owner.trim() || owner.length > MAX_NAME_LEN) {
    return NextResponse.json({ error: '缺少角色' }, { status: 400 })
  }
  if (!Array.isArray(keys)) {
    return NextResponse.json({ error: 'keys 必须是数组' }, { status: 400 })
  }

  const clean = keys
    .filter((k): k is string => typeof k === 'string' && !!k && k.length <= MAX_KEY_LEN)
    .slice(0, MAX_KEYS)
  if (clean.length === 0) return NextResponse.json({ ok: true })

  await withSeenLock(() => {
    write(mark(read(), owner.trim(), clean, Date.now()))
  })

  return NextResponse.json({ ok: true })
}
