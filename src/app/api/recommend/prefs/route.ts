import { NextRequest, NextResponse } from 'next/server'
import { checkSameOrigin } from '@/lib/sameOrigin'
import { withPrefsLock } from '@/lib/recommendServer'
import { SINGABLE_LANGS } from '../../../../../scripts/lib/lang.mjs'
import { readPrefs, setLanguages, writePrefs } from '../../../../../scripts/lib/reco-prefs.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_NAME_LEN = 120

const LANGS = SINGABLE_LANGS as string[]
const read = readPrefs as () => { owners: Record<string, unknown> }
const set = setLanguages as (
  prefs: unknown,
  owner: string,
  languages: string[] | null
) => { owners: Record<string, unknown> }
const write = writePrefs as (prefs: unknown) => void

// POST { owner, languages: string[] | null }
//
// 「我能唱哪些语言」. The one place in 找新歌 where the user states a
// fact instead of leaving one to be inferred — and therefore the one
// input that overrides the library. Passing null clears the statement
// and hands the question back to the library's own profile.
//
// Per 角色, like feedback and for the same reason: the languages one
// person sings say nothing about anyone else's.
export async function POST(req: NextRequest) {
  const crossOrigin = checkSameOrigin(req)
  if (crossOrigin) return crossOrigin

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }

  const { owner, languages } = (body ?? {}) as Record<string, unknown>

  if (typeof owner !== 'string' || !owner.trim() || owner.length > MAX_NAME_LEN) {
    return NextResponse.json({ error: '缺少角色' }, { status: 400 })
  }
  if (languages !== null && !Array.isArray(languages)) {
    return NextResponse.json({ error: '语言必须是数组或 null' }, { status: 400 })
  }
  // Reject an unknown language rather than dropping it silently: a
  // typo'd chip that vanishes without a word looks like the setting
  // didn't save.
  if (Array.isArray(languages)) {
    const bad = languages.find((l) => typeof l !== 'string' || !LANGS.includes(l))
    if (bad !== undefined) {
      return NextResponse.json({ error: `未知语言：${String(bad)}` }, { status: 400 })
    }
  }

  await withPrefsLock(() => {
    write(set(read(), owner.trim(), languages as string[] | null))
  })

  return NextResponse.json({ ok: true })
}
