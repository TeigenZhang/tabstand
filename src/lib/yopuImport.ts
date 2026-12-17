import {
  type LyricSheet,
  type TypesetImport,
  renderSheetFirstPage,
  toTypesetImport,
} from './lyricSheetRender'
import { thumbKey } from './thumbCache'
// @ts-ignore — plain-JS modules shared with the CLI
import { fetchYopuLyricSheet } from '../../scripts/lib/yopu.mjs'

// ============================================================
// yopu import — URL → typeset PNG pages, ready for staging.
//
// Every other import path downloads somebody's scan. This one downloads
// the DATA and typesets it here, which is why the result is 2–3 pages
// with the chords over the right syllables instead of a phone photo of
// a screen.
// ============================================================

/** Fetch + typeset a yopu sheet into staging-ready pages. */
export async function importYopuSheet(
  url: string,
  opts: { dispatcher?: unknown } = {}
): Promise<TypesetImport> {
  const sheet = (await fetchYopuLyricSheet(url, { dispatcher: opts.dispatcher })) as LyricSheet
  return toTypesetImport(sheet, '有谱么')
}

/**
 * Cache slot for a rendered preview page.
 *
 * It shares the thumbnail cache because it is the same kind of thing —
 * a picture of a search result, fetched once and reused — but its key
 * is namespaced so it can never collide with a real image URL.
 */
export function yopuPreviewKey(code: string): string {
  return thumbKey(`yopu-preview:${code}`)
}

/** Page one only — what the search list's 预览 button shows. */
export async function renderYopuFirstPage(
  url: string,
  opts: { dispatcher?: unknown } = {}
): Promise<Buffer> {
  const sheet = (await fetchYopuLyricSheet(url, { dispatcher: opts.dispatcher })) as LyricSheet
  return renderSheetFirstPage(sheet)
}
