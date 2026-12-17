// ============================================================
// Lets `node --test` load the TypeScript under src/.
//
// Node 23+ strips types natively, but its ESM resolver still demands an
// explicit file extension — while the app code (resolved by webpack)
// imports `./libraryFs` and `@/lib/...`. Rewriting every import just to
// be testable would be the tail wagging the dog, so this hook teaches
// the test runner the same two rules the bundler already applies:
//
//   '@/x'  → <repo>/src/x
//   './y'  → ./y.ts | ./y.tsx | ./y/index.ts
//
// Registered only by `npm test` (see package.json). Nothing in the
// running application goes through it.
// ============================================================

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC_ROOT = path.join(REPO_ROOT, 'src')
const EXTENSIONS = ['.ts', '.tsx', '.mts']

function firstExisting(base) {
  for (const extension of EXTENSIONS) {
    const candidate = `${base}${extension}`
    if (fs.existsSync(candidate)) return candidate
  }
  for (const extension of EXTENSIONS) {
    const candidate = path.join(base, `index${extension}`)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

export async function resolve(specifier, context, nextResolve) {
  // The '@/…' alias from tsconfig paths.
  if (specifier.startsWith('@/')) {
    const resolved = firstExisting(path.join(SRC_ROOT, specifier.slice(2)))
    if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true }
  }

  // Extensionless relative imports, but only when the specifier really
  // has no extension — './grab-core.mjs' must fall through untouched.
  if (specifier.startsWith('.') && !path.extname(specifier) && context.parentURL) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL))
    const resolved = firstExisting(path.resolve(parentDir, specifier))
    if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true }
  }

  return nextResolve(specifier, context)
}
