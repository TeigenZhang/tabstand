// ============================================================
// reco-status.mjs — did the last 找新歌 refresh actually work?
//
// data/reco-status.json:
//   { "running": { "pid": 123, "at": …, "owners": ["小红"] } | null,
//     "lastRun": { "at": …, "ok": false, "owners": [...],
//                  "error": "网易云登录已失效…", "errorKind": "auth",
//                  "durationMs": 8123, "trigger": "launchd" } }
//
// WHY THIS FILE EXISTS
//
// The refresh is about to stop being something a human types and start
// being something launchd does at 09:00 on a Monday. The moment that
// happens, its failure mode changes completely: a 网易云 cookie expires
// eventually — that is a WHEN, not an IF — and a scheduled job that
// dies quietly leaves the panel serving a cache from three weeks ago
// under a cheerful 「3 天前更新」. Silent staleness is worse than a
// visible error, because the user has no way to tell the difference.
//
// So every run writes down what happened, success or failure, and the
// panel reads it. A refresh that can't speak has no business being
// automatic.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'

const STATUS_FILE = path.join(process.cwd(), 'data', 'reco-status.json')

// A run that has not written an ending within this long is presumed
// dead — SIGKILL, a reboot, a laptop lid. Without it one crashed
// refresh would jam the 「刷新」 button forever. Generous: a first run
// on a large library classifies hundreds of songs over the network.
export const STALE_RUN_MS = 30 * 60 * 1000

export function readStatus() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'))
    if (typeof parsed !== 'object' || parsed === null) return { running: null, lastRun: null }
    return {
      running: parsed.running ?? null,
      lastRun: parsed.lastRun ?? null,
    }
  } catch {
    return { running: null, lastRun: null } // never run — not an error
  }
}

let writeSeq = 0
function writeStatus(status) {
  fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true })
  const tmp = `${STATUS_FILE}.${process.pid}.${writeSeq++}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(status, null, 2))
  fs.renameSync(tmp, STATUS_FILE)
}

// Is a refresh genuinely in flight right now? Two independent checks,
// because either one alone lies:
//   · the age check alone would call a long first run "dead";
//   · the pid check alone would be fooled by pid reuse after a reboot.
export function isRunning(status, now = Date.now()) {
  const running = status?.running
  if (!running?.pid) return false
  if (now - (Number(running.at) || 0) > STALE_RUN_MS) return false
  try {
    // Signal 0 tests for existence without touching the process
    process.kill(running.pid, 0)
    return true
  } catch {
    return false // exited without writing an ending
  }
}

export function beginRun(owners, trigger = 'cli') {
  const prev = readStatus()
  const at = Date.now()
  writeStatus({
    ...prev,
    running: { pid: process.pid, at, owners, trigger },
  })
  return at
}

// `startedAt` comes from beginRun so the duration survives a status
// file someone else rewrote in between.
export function endRun({
  ok,
  owners = [],
  error = null,
  errorKind = null,
  startedAt = 0,
  trigger = 'cli',
  warnings = [],
}) {
  const prev = readStatus()
  const at = Date.now()
  writeStatus({
    // Only clear `running` if it is still OURS: a second refresh that
    // started meanwhile owns the flag now, and stomping it would leave
    // the UI showing an idle button over a live run.
    running: prev.running?.pid === process.pid ? null : (prev.running ?? null),
    lastRun: {
      at,
      ok,
      owners,
      error: error ? String(error).slice(0, 500) : null,
      errorKind,
      durationMs: startedAt ? at - startedAt : 0,
      trigger,
      // Finished, but degraded (e.g. the classifier is down). Capped so
      // one bad run can't bloat the status file.
      warnings: warnings.slice(0, 5).map((w) => String(w).slice(0, 300)),
    },
  })
}
