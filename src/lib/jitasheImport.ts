import {
  type LyricSheet,
  type TypesetImport,
  renderSheetFirstPage,
  toTypesetImport,
} from './lyricSheetRender'
// @ts-ignore — plain-JS modules shared with the CLI
import { jitasheSheetFromPage } from '../../scripts/lib/jitashe.mjs'

// ============================================================
// 吉他社 online chord sheets, from an already-fetched page. Both
// functions answer null for a page that isn't one, and the caller
// falls back to the image scraper with that same page.
// ============================================================

interface FetchedPage {
  html: string
  finalUrl: string
}

export async function importJitasheChordSheet(
  page: FetchedPage | null,
  url: string
): Promise<TypesetImport | null> {
  const sheet = jitasheSheetFromPage(page, url) as LyricSheet | null
  return sheet ? toTypesetImport(sheet, '吉他社') : null
}

export async function renderJitasheFirstPage(
  page: FetchedPage | null,
  url: string
): Promise<Buffer | null> {
  const sheet = jitasheSheetFromPage(page, url) as LyricSheet | null
  return sheet ? renderSheetFirstPage(sheet) : null
}
