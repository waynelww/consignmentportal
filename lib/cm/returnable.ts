// Central Market "Returned" list for an online exchange: single-pair socks only, one
// tile per colour code, grouped by type. Pure (no DB, no React): the catalogue route
// builds the list, the PT picker groups and searches it, scripts/test-cm.ts pins it.
// Server-side exchange checks are unchanged (lib/cm/writeoffs.ts isCmSock).
import { isCmSock } from './writeoffs'

export const RETURN_TYPES = ['Ankle', 'Half', 'Crew', 'No Show', 'Kids', 'Muslimah', 'Design', 'Two-Tone', 'Other'] as const
export type ReturnType = (typeof RETURN_TYPES)[number]

/**
 * A single pair: not a bundle, pack or set (by name), and not a multi-pair SKU
 * (A26X10, A26X3, ABLUE9P). Collab, Special Patches Series and patches are
 * already out by isCmSock.
 */
export function isSinglePairSock(name: string | null | undefined, sku: string | null | undefined): boolean {
  const n = name ?? ''
  const s = (sku ?? '').trim().toUpperCase()
  if (/\b(bundle|pack|set)\b/i.test(n)) return false
  if (/\dX\d+$/.test(s) || /9P$/.test(s)) return false // A26X10, H27X3; not MX1 (Two-Tone)
  return true
}

/** The type a sock is grouped under on the Returned picker. */
export function returnType(name: string | null | undefined, sku: string | null | undefined, category?: string | null): ReturnType {
  const n = name ?? ''
  const s = (sku ?? '').trim().toUpperCase()
  if (category === 'design') return 'Design'
  if (/^MX\d+$/.test(s) || /two-tone/i.test(n)) return 'Two-Tone'
  if (category === 'muslimah' || /^M\d+$/.test(s) || /muslimah/i.test(n)) return 'Muslimah'
  if (/^K\d+$/.test(s) || /for kids/i.test(n)) return 'Kids'
  if (/^V\d+$/.test(s) || /no show/i.test(n)) return 'No Show'
  if (/^A\d+$/.test(s)) return 'Ankle'
  if (/^H\d+$/.test(s)) return 'Half'
  if (/^C\d+$/.test(s)) return 'Crew'
  return 'Other'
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
 * The Returned list. Keeps eligible single-pair socks, then one product per SKU code:
 * the product CM sells (`cmListed`) if there is one, else the Plain Series title, else
 * the first by name, so the pick is stable. Sorted by type, then code.
 */
export function pickReturnable<T extends ReturnableIn>(products: T[], cmListed: Set<string>): T[] {
  const bySku = new Map<string, T[]>()
  for (const p of products) {
    if (!isCmSock(p.name, p.sku) || !isSinglePairSock(p.name, p.sku)) continue
    const key = (p.sku ?? '').trim().toUpperCase() || p.id
    bySku.set(key, [...(bySku.get(key) ?? []), p])
  }
  const rank = (p: T) => (cmListed.has(p.id) ? 0 : /^plain series\b/i.test(p.name.trim()) ? 1 : 2)
  const chosen = [...bySku.values()].map((group) =>
    [...group].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0]!)
  const order = (t: ReturnType) => RETURN_TYPES.indexOf(t)
  return chosen.sort((a, b) =>
    order(returnType(a.name, a.sku, a.category)) - order(returnType(b.name, b.sku, b.category)) ||
    (a.sku ?? '').localeCompare(b.sku ?? '', undefined, { numeric: true }))
}
