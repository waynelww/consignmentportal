// Central Market "Returned" list for an online exchange. A whitelist: only these
// single-pair sock lines, grouped by type, one tile per SKU code:
//   - Plain Series Ankle / Half / Crew / No Show / Kids, and the "(Offline)" Ankle / Half / Crew / Kids
//   - Muslimah socks (category muslimah)
//   - Two-Tone Series MX1–MX25 (its own group, even though its category is ankle)
//   - Design socks (category design)
// Everything else is out: promo and FREE items, other series, collabs, bundles, packs
// and sets, multi-pair SKUs. Pure (no DB, no React): the catalogue route builds the list,
// the PT picker groups it, scripts/test-cm.ts pins it. The exchange route's own checks
// are unchanged (lib/cm/writeoffs.ts isCmSock, exchangeProblem).
import { isCmSock } from './writeoffs'

export const RETURN_TYPES = ['Ankle', 'Half', 'Crew', 'No Show', 'Kids', 'Muslimah', 'Two-Tone', 'Design'] as const
export type ReturnType = (typeof RETURN_TYPES)[number]

/**
 * A single pair: not a bundle, pack or set (by name), and not a multi-pair SKU
 * (A26X10, H27X3, ABLUE9P). `MX1` (Two-Tone) is a single pair.
 */
export function isSinglePairSock(name: string | null | undefined, sku: string | null | undefined): boolean {
  const n = name ?? ''
  const s = (sku ?? '').trim().toUpperCase()
  if (/\b(bundle|pack|set)\b/i.test(n)) return false
  if (/\dX\d+$/.test(s) || /9P$/.test(s)) return false // A26X10, H27X3; not MX1 (Two-Tone)
  return true
}

/**
 * The Returned group for a product, or null when it is not on the list.
 * Whitelist only; a free/promo item is never on the list whatever its series.
 */
export function returnGroup(name: string | null | undefined, sku: string | null | undefined, category?: string | null): ReturnType | null {
  const n = (name ?? '').trim()
  const s = (sku ?? '').trim().toUpperCase()
  if (/\bfree\b/i.test(n) || !isSinglePairSock(n, s)) return null
  if (category === 'design') return 'Design'
  if (/^Two-Tone Series\b/i.test(n) && /^MX\d+$/.test(s)) return 'Two-Tone'
  if (category === 'muslimah' || /^Xocks Muslimah Socks\b/i.test(n)) return 'Muslimah'
  const plain = /^Plain Series - (Ankle|Half|Crew|No Show Socks|For Kids)\b/i.exec(n)
  if (plain) {
    const cut = plain[1]!.toLowerCase()
    return cut === 'ankle' ? 'Ankle' : cut === 'half' ? 'Half' : cut === 'crew' ? 'Crew' : cut === 'no show socks' ? 'No Show' : 'Kids'
  }
  const offline = /^(Ankle|Half|Crew|Kids) \(Offline\) - /i.exec(n)
  if (offline) {
    const cut = offline[1]!.toLowerCase()
    return cut === 'ankle' ? 'Ankle' : cut === 'half' ? 'Half' : cut === 'crew' ? 'Crew' : 'Kids'
  }
  return null
}

/**
 * The colour name for a tile: the last " - " part of the name, without a leading
 * code ("Two-Tone Series - MX1 Shadow Flame" → "Shadow Flame"). A name with no
 * " - " is shown whole.
 */
export function colourName(name: string | null | undefined): string {
  const n = (name ?? '').trim()
  const parts = n.split(' - ')
  const last = (parts.length > 1 ? parts[parts.length - 1] : n).trim()
  return last.replace(/^[A-Z]{1,3}\d+\s+/i, '') || n
}

export interface ReturnableIn {
  id: string
  sku: string
  name: string
  image_url: string | null
  category: string | null
}

/**
 * The Returned list. Keeps the whitelisted single-pair socks that CM may take back,
 * then one product per SKU code: the product CM sells (`cmListed`) if there is one,
 * else the Plain Series title, else the first by name, so the pick is stable.
 * Sorted by group order, then code.
 */
export function pickReturnable<T extends ReturnableIn>(products: T[], cmListed: Set<string>): T[] {
  const bySku = new Map<string, T[]>()
  for (const p of products) {
    if (!isCmSock(p.name, p.sku) || returnGroup(p.name, p.sku, p.category) === null) continue
    const key = (p.sku ?? '').trim().toUpperCase() || p.id
    bySku.set(key, [...(bySku.get(key) ?? []), p])
  }
  const rank = (p: T) => (cmListed.has(p.id) ? 0 : /^plain series\b/i.test(p.name.trim()) ? 1 : 2)
  const chosen = [...bySku.values()].map((group) =>
    [...group].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0]!)
  const order = (p: T) => RETURN_TYPES.indexOf(returnGroup(p.name, p.sku, p.category)!)
  return chosen.sort((a, b) =>
    order(a) - order(b) || (a.sku ?? '').localeCompare(b.sku ?? '', undefined, { numeric: true }))
}
