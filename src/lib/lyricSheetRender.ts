import sharp from 'sharp'
// @ts-ignore — plain-JS modules shared with the CLI
import { PAGE, renderLyricSheetSvgs } from '../../scripts/lib/render-lyric-svg.mjs'

// ============================================================
// Chord/lyric document → PNG pages, for every source that ships a
// sheet as data. The output is plain pages, so from staging onwards it
// travels the same path as a scraped sheet.
// ============================================================

export interface LyricSheet {
  title: string
  artist: string
  sourceLabel: string
  sourceUrl: string
  blocks: unknown[]
}

export interface PageImage {
  data: Buffer
  ext: string
}

// What the import route needs from any typeset source.
export interface TypesetImport {
  images: PageImage[]
  meta: { song: string; artist: string; confidence: number }
  // Recorded with the song so the viewer can offer the way back: these
  // pages are typeset here and carry no watermark.
  source: { site: string; url: string }
}

async function rasterize(svgs: string[]): Promise<PageImage[]> {
  const pages: PageImage[] = []
  for (const svg of svgs) {
    const data = await sharp(Buffer.from(svg), { density: 96 })
      .resize(PAGE.width, PAGE.height, { fit: 'fill' })
      .png({ compressionLevel: 9, palette: true })
      .toBuffer()
    pages.push({ data, ext: '.png' })
  }
  return pages
}

export async function renderSheetPages(sheet: LyricSheet): Promise<PageImage[]> {
  const pages = await rasterize(renderLyricSheetSvgs(sheet) as string[])
  if (pages.length === 0) throw new Error('这份曲谱没有可渲染的内容')
  return pages
}

export async function renderSheetFirstPage(sheet: LyricSheet): Promise<Buffer> {
  const svgs = renderLyricSheetSvgs(sheet) as string[]
  if (svgs.length === 0) throw new Error('这份曲谱没有可渲染的内容')
  const [page] = await rasterize(svgs.slice(0, 1))
  return page.data
}

/** A sheet's fields straight from the site, so they clear the form's autofill bar. */
export async function toTypesetImport(sheet: LyricSheet, site: string): Promise<TypesetImport> {
  return {
    images: await renderSheetPages(sheet),
    meta: { song: sheet.title ?? '', artist: sheet.artist ?? '', confidence: 1 },
    source: { site: sheet.sourceLabel || site, url: sheet.sourceUrl },
  }
}
