'use client'

// ============================================================
// Shuffle-bag persistence — the browser side of shuffle-bag.mjs.
//
// One bag per pool (角色 × 分类), each a Set of songKeys already dealt
// this cycle. Persisted so navigating into a sheet and back doesn't
// re-suggest what you just saw — and so 随便弹 on the home page and
// 随机下一首 inside a sheet draw from the SAME cycle instead of each
// keeping its own memory and handing you the same song twice.
//
// Stored shape: { poolKey: [songKey, …] }.
// ============================================================

const STORAGE_KEY = 'tabstand:mood-shown'

export type Bags = Map<string, Set<string>>

export const songKeyOf = (s: { category: string; name: string }): string =>
  `${s.category}/${s.name}`

export function loadBags(): Bags {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    // Only accept the current object shape; older formats (arrays) just reset.
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map()
    const bags: Bags = new Map()
    for (const [k, arr] of Object.entries(parsed)) {
      if (Array.isArray(arr)) bags.set(k, new Set(arr.filter((x) => typeof x === 'string')))
    }
    return bags
  } catch {
    return new Map()
  }
}

export function saveBags(bags: Bags): void {
  try {
    const obj: Record<string, string[]> = {}
    bags.forEach((set, k) => {
      obj[k] = Array.from(set)
    })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // Private mode / quota — no-repeat degrades to per-render only
  }
}

/** The bag for `key`, created (and registered) on first use. */
export function bagFor(bags: Bags, key: string): Set<string> {
  const existing = bags.get(key)
  if (existing) return existing
  const bag = new Set<string>()
  bags.set(key, bag)
  return bag
}
