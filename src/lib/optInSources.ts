// ------------------------------------------------------------
// Opt-in sources (有谱么) are a per-search choice, not a sticky
// setting. Ticking one applies to the song being searched right
// now; the next song starts without it again, so batch-adding
// songs never quietly drags the chord-chart source along.
//
// Kept for a search when either:
//   - it re-runs the same term (toggling a source, hitting 搜索 again)
//   - the user ticked an opt-in source since the last search (`armed`)
// ------------------------------------------------------------

export interface SearchContext {
  /** Trimmed term about to be searched. */
  term: string
  /** Trimmed term of the previous search; '' after the panel resets. */
  lastTerm: string
  /** An opt-in source was switched on since the previous search. */
  armed: boolean
}

export function sourcesForSearch(
  selected: Set<string>,
  optInIds: Set<string>,
  { term, lastTerm, armed }: SearchContext
): Set<string> {
  if (armed || term === lastTerm) return selected
  return withoutOptIn(selected, optInIds)
}

/** `selected` minus opt-in sources; the same Set when there's none to drop. */
export function withoutOptIn(selected: Set<string>, optInIds: Set<string>): Set<string> {
  if (![...selected].some((id) => optInIds.has(id))) return selected
  return new Set([...selected].filter((id) => !optInIds.has(id)))
}
