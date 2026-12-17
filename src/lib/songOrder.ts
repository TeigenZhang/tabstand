// ------------------------------------------------------------
// Library grid ordering. The manifest is already 按歌名 (scan sorts
// English first, then Chinese by pinyin), so 'title' is the identity;
// 'added' puts the newest songs first — handy right after a batch of
// imports. Array#sort is stable, so ties keep the title order.
// ------------------------------------------------------------

export type SongSort = 'title' | 'added'

export const SONG_SORTS: readonly SongSort[] = ['title', 'added']

export function orderSongs<T extends { addedAt: number }>(songs: T[], sort: SongSort): T[] {
  if (sort === 'title') return songs
  return [...songs].sort((a, b) => b.addedAt - a.addedAt)
}
