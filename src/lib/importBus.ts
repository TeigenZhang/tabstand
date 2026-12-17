// ============================================================
// importBus — one-way handoff from 找新歌 to the import panel.
//
// 找新歌 finds the song; the import panel already knows how to search
// the tab sites, stage pages and commit. Rather than lift the import
// panel's ~20 pieces of state into a shared provider (or duplicate the
// flow), the discover panel just asks for it to open with a query
// prefilled. Both live under the same page, so a module-level
// subscriber list is enough — no context, no prop drilling.
// ============================================================

export interface ImportRequest {
  query: string
  category?: string
  owner?: string
}

type Listener = (request: ImportRequest) => void

const listeners = new Set<Listener>()

// Returns an unsubscribe fn, so a useEffect can hand it straight back.
export function onImportRequest(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function requestImport(request: ImportRequest): void {
  listeners.forEach((listener) => listener(request))
}
