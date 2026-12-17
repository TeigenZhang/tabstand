'use client'

// ============================================================
// Browse filters that survive leaving the list — category, artist
// and the search box.
//
// Both ways back land on a fresh SongList: 「← 列表」 is a push to a
// bare `/`, and browser back remounts the page. Either way component
// state is gone, so the filters live in localStorage too — written on
// every change, read back on mount. Same mechanism ownerContext uses
// for the role filter, which is why that one already survived and these
// three did not.
// ============================================================

import { SONG_SORTS, type SongSort } from './songOrder'

const STORAGE_KEY = 'tabstand:browse'

export interface BrowseState {
  category: string | null // null = never chosen; fall back to the first tab
  artist: string | null // null = no artist chip selected
  query: string
  sort: SongSort // 按歌名 / 按添加时间（最新在前）
}

export const EMPTY_BROWSE: BrowseState = {
  category: null,
  artist: null,
  query: '',
  sort: 'title',
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

export function readBrowseState(): BrowseState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return EMPTY_BROWSE
    const parsed = JSON.parse(raw) as Partial<BrowseState>
    return {
      category: str(parsed.category),
      artist: str(parsed.artist),
      query: str(parsed.query) ?? '',
      sort: SONG_SORTS.find((s) => s === parsed.sort) ?? 'title',
    }
  } catch {
    // Private mode, or a record left over from an older shape —
    // treat it as "nothing stored" rather than breaking the list.
    return EMPTY_BROWSE
  }
}

export function writeBrowseState(state: BrowseState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Quota / private mode — the choice just won't outlive this page.
  }
}

interface LibraryShape {
  categories: { key: string }[]
  songs: { category: string; artist: string }[]
}

// A stored snapshot describes the library as it was; songs get renamed,
// re-tagged, deleted or moved between categories in the meantime. Anything
// that no longer exists is dropped here, so a stale record can never strand
// the user on an empty grid they didn't ask for.
export function reconcileBrowseState(
  saved: BrowseState,
  library: LibraryShape,
  fallbackCategory: string
): { category: string; artist: string | null; query: string; sort: SongSort } {
  const category =
    saved.category && library.categories.some((c) => c.key === saved.category)
      ? saved.category
      : fallbackCategory

  // The artist chips are scoped to the category, so the pick only stands
  // if it still has songs there. (Owner isn't checked: the role restores in
  // a parent effect that runs after this one, so the value here would be
  // the default rather than the remembered role.)
  const artist =
    saved.artist &&
    library.songs.some((s) => s.category === category && s.artist === saved.artist)
      ? saved.artist
      : null

  return { category, artist, query: saved.query, sort: saved.sort }
}
