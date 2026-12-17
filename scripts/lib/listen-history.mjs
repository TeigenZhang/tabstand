// ============================================================
// listen-history.mjs — the on-disk ledger behind listen-heat.mjs.
//
// data/listen-history.json: { owners: { "<角色>": <ledger> } }
//
// 网易云 only ever shows a window — the last 300 songs, one month's top
// 20 — so each refresh writes down what it saw. A refresh after a long
// gap then still knows what the window has since forgotten. Pruned to
// the heat window on every write, so it stays a few hundred entries.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { emptyLedger } from './listen-heat.mjs'

const HISTORY_FILE = path.join(process.cwd(), 'data', 'listen-history.json')

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'))
    return typeof parsed?.owners === 'object' && parsed.owners !== null ? parsed : { owners: {} }
  } catch {
    return { owners: {} } // first run, or unreadable — start over, never crash
  }
}

export function readLedger(owner) {
  const ledger = readAll().owners[owner]
  return {
    songs: ledger?.songs ?? emptyLedger().songs,
    months: ledger?.months ?? emptyLedger().months,
  }
}

export function writeLedger(owner, ledger) {
  const all = readAll()
  const next = { owners: { ...all.owners, [owner]: ledger } }
  fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true })
  const tmp = `${HISTORY_FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next))
  fs.renameSync(tmp, HISTORY_FILE)
}
