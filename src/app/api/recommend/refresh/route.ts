import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import { checkSameOrigin } from '@/lib/sameOrigin'
import { isRunning, readStatus } from '../../../../../scripts/lib/reco-status.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_NAME_LEN = 120

interface RawStatus {
  running: { pid: number; at: number } | null
  lastRun: unknown
}
const status = readStatus as () => RawStatus
const running = isRunning as (status: RawStatus) => boolean

// POST { owner? }
//
// Run the refresh from the panel instead of from a terminal.
//
// The empty state used to read 「跑 npm run recommend 刷新」, which is a
// self-hosted app sending its own user back to a shell to operate a
// button it could have drawn. Worse once launchd owns the schedule:
// the person most likely to want a manual refresh is the one who just
// read 「上次刷新失败」 on their phone.
//
// Fire-and-forget: the run takes tens of seconds (网易云 is paced at
// one call per 350ms), which is far too long to hold a request open.
// Progress is read from data/reco-status.json by the next GET.
export async function POST(req: NextRequest) {
  const crossOrigin = checkSameOrigin(req)
  if (crossOrigin) return crossOrigin

  let body: unknown = {}
  try {
    body = await req.json()
  } catch {
    body = {} // an owner-less refresh (all bound 角色) is legitimate
  }
  const { owner } = (body ?? {}) as Record<string, unknown>
  if (owner !== undefined && owner !== null) {
    if (typeof owner !== 'string' || !owner.trim() || owner.length > MAX_NAME_LEN) {
      return NextResponse.json({ error: '角色不合法' }, { status: 400 })
    }
  }

  // One refresh at a time. Two concurrent runs would both read the
  // 网易云 history and race to rename the same output file — and the
  // second would double the rate-limited call volume for nothing.
  if (running(status())) {
    return NextResponse.json({ error: '正在刷新，稍等一下' }, { status: 409 })
  }

  const script = path.join(process.cwd(), 'scripts', 'recommend.mjs')
  if (!fs.existsSync(script)) {
    return NextResponse.json({ error: '找不到 scripts/recommend.mjs' }, { status: 500 })
  }

  const args = [script, '--trigger', 'web']
  if (typeof owner === 'string' && owner.trim()) args.push('--owner', owner.trim())

  try {
    const logFile = path.join(process.cwd(), 'data', 'logs', 'recommend.log')
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const out = fs.openSync(logFile, 'a')
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      detached: true,
      stdio: ['ignore', out, out],
      env: process.env,
    })
    child.unref()
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动刷新失败'
    return NextResponse.json({ error: message }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
