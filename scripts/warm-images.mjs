// ============================================================
// warm-images.mjs — pre-generate the WebP variants /api/img serves
// (cover thumbs + sheet views), so the first visitor after a deploy
// doesn't wait on encoding. Already-cached pages are skipped in a
// stat + read, so a re-run is quick. Never fails the build: a page
// that can't be encoded is simply generated (or not) on demand.
// Usage: npm run warm (runs automatically in build)
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import { getVariant } from './lib/img-variants.mjs'

const ROOT = process.cwd()
const LIBRARY_DIR = path.join(ROOT, 'library')
const MANIFEST_FILE = path.join(ROOT, 'data', 'manifest.json')
const CONCURRENCY = 4

function jobsFor(song) {
  const songDir = path.join(LIBRARY_DIR, song.category, song.name)
  const main = song.pages.map((p) => path.join(songDir, p))
  const versions = song.versions.flatMap((v) =>
    v.pages.map((p) => path.join(songDir, 'versions', v.name, p))
  )
  const cover = main[0] ?? versions[0]
  return [
    ...(cover ? [{ file: cover, variant: 'thumb' }] : []),
    ...[...main, ...versions].map((file) => ({ file, variant: 'view' })),
  ]
}

async function run() {
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf-8'))
  } catch {
    console.log('warm-images: 没有 manifest，跳过')
    return
  }
  const jobs = manifest.songs.flatMap(jobsFor)
  const started = Date.now()
  let failed = 0
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const { file, variant } = jobs[next++]
      try {
        await getVariant(file, variant)
      } catch {
        failed++
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  const secs = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`warm-images: ${jobs.length} 张变体就绪（${failed} 张失败），用时 ${secs}s`)
}

run().catch((err) => console.log('warm-images: 跳过 —', err?.message ?? err))
