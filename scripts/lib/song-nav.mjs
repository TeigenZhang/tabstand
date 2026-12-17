// ============================================================
// song-nav.mjs — pure "next song" selection for the sheet page.
//
// Reading a sheet is not a dead end: you finish a song and want the
// next one, without bouncing off the home page. Two moves, one pool:
//   顺序下一首 — the neighbour in the browsing order (wraps at the end)
//   随机下一首 — a draw from that same pool's shuffle bag (see
//                shuffle-bag.mjs), so it never repeats early
//
// The pool must be the list the player THINKS they are in, which is
// what the home grid shows: one category, scoped to the selected 角色.
// The role scope is absolute: hopping must never hand you someone
// else's sheet, on either move.
//
// When the current song falls outside that scope (opened by URL, or the
// role was switched afterwards) it is kept in the pool as the anchor
// 下一首 has to count from — but only itself, not its whole category.
// Widening (what this used to do) let a single off-role song leak the
// entire category back in, and since every hop from there landed
// off-role too, the leak sustained itself for the rest of the session.
//
// Ordering is manifest order, i.e. exactly what SongList renders — the
// scan already sorted it (English alphabetical, then Chinese by pinyin).
// ============================================================

/**
 * @typedef {{ category: string, name: string, owner?: string }} NavSong
 */

/** Identity of a song = category + directory name. */
export function sameSong(a, b) {
  return a.category === b.category && a.name === b.name
}

/**
 * The candidate pool for both moves: current category, narrowed to
 * `owner` — plus the song being viewed, which stays in as the anchor
 * even when it belongs to another 角色.
 *
 * Keeping the anchor is safe for 随机 too: the draw refuses the song
 * already on screen whenever the pool holds an alternative, so an
 * off-role anchor can be counted from but never landed on.
 *
 * @param {NavSong[]} songs   all songs, in manifest order
 * @param {NavSong} current   the song being viewed
 * @param {string|null} owner selected 角色, null = 全部
 * @returns {NavSong[]}
 */
export function navPool(songs, current, owner) {
  const category = songs.filter((s) => s.category === current.category)
  if (!owner) return category
  return category.filter((s) => s.owner === owner || sameSong(s, current))
}

/**
 * Step through the pool from `current`, wrapping around at either end.
 * Returns null when there is nowhere else to go (empty pool, or the
 * current song is the only member) — the caller disables the control.
 *
 * @param {NavSong[]} pool
 * @param {NavSong} current
 * @param {number} step  +1 next, -1 previous
 * @returns {NavSong|null}
 */
export function stepInPool(pool, current, step) {
  if (pool.length === 0) return null
  const i = pool.findIndex((s) => sameSong(s, current))
  // Current song isn't in the pool (stale manifest / bad URL) — the
  // sequence has no anchor, so start it from the top rather than fail.
  if (i < 0) return pool[0]
  const next = pool[(i + step + pool.length) % pool.length]
  return sameSong(next, current) ? null : next
}

// ------------------------------------------------------------
// Enter = 🎲 随机下一首
//
// Enter is free: the Bluetooth pedal speaks arrows / PageUp/Down /
// Space (see SheetViewer), never Enter, so binding it cannot turn a
// stray page-turn into a song change. The guard below keeps Enter
// from firing where it already means something else:
//   - held key auto-repeat  → one press, one draw, not a slot machine
//   - IME composition        → that Enter commits pinyin, not a roll
//   - any modifier           → leave combos to the browser / OS
//   - focus on a control     → a focused 🎲 / 下一首 / input already
//                              handles Enter natively; firing here too
//                              would double-navigate
//   - an overlay is up       → same rule as page turns: nothing under
//                              the edit modal / lightbox moves
// ------------------------------------------------------------

const ENTER_OWNING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'])

/**
 * @param {{
 *   key: string, repeat: boolean, isComposing: boolean,
 *   ctrlKey: boolean, metaKey: boolean, altKey: boolean, shiftKey: boolean,
 *   targetTag: string, targetEditable: boolean, overlayOpen: boolean
 * }} ev  a flattened keydown — plain data so it can be tested headless
 * @returns {boolean} true when this keydown should roll 随机下一首
 */
export function isRandomHotkey(ev) {
  if (ev.key !== 'Enter') return false
  if (ev.repeat || ev.isComposing) return false
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return false
  if (ENTER_OWNING_TAGS.has(ev.targetTag) || ev.targetEditable) return false
  return !ev.overlayOpen
}
