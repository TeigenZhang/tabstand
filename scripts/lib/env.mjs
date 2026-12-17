// ============================================================
// env.mjs — read .env.local for the CLI scripts.
//
// Next.js loads .env.local for the app automatically; plain `node
// scripts/*.mjs` does not. Rather than make every user remember
// `--env-file`, the scripts read it themselves. Real environment
// variables always win, so CI/launchd can override without editing
// the file.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'

const ENV_FILE = path.join(process.cwd(), '.env.local')

let cache = null

function parse(text) {
  const out = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    // Strip one layer of matching quotes, the way dotenv does
    const value = trimmed.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
    out[key] = value
  }
  return out
}

function loadFile() {
  if (cache) return cache
  try {
    cache = parse(fs.readFileSync(ENV_FILE, 'utf-8'))
  } catch {
    cache = {} // no .env.local — every consumer must tolerate this
  }
  return cache
}

export function env(name, fallback = '') {
  return process.env[name] ?? loadFile()[name] ?? fallback
}
