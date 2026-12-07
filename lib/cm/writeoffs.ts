// Central Market damaged-sock write-offs and online exchanges: pure rules shared by
// the PT screens, the PT routes and the admin reports. CM only (events have their
// own copy in lib/pos/writeoffs.ts). Pinned by scripts/test-cm.ts.
//
// Neither is a sale: no money, never in cm_sales or any sales / cash / card / QR figure.
import { isAddon, isHiddenFreePatchProduct, isPatchSku } from '@/lib/pos/catalog'
import { isCmEligible } from './eligibility'

export const CM_PHOTO_BUCKET = 'cm-pos-photos'

export type WriteoffReason = 'failed_patch' | 'damaged' | 'other'
export type CmZoneName = 'display' | 'back'

export const WRITEOFF_REASONS: { key: WriteoffReason; label: string }[] = [
  { key: 'failed_patch', label: 'Failed patch' },
  { key: 'damaged', label: 'Damaged / defect' },
  { key: 'other', label: 'Other' },
]

export function writeoffReasonLabel(reason: string): string {
  return WRITEOFF_REASONS.find((r) => r.key === reason)?.label ?? reason
}

/** Storage path (no extension) for a PT photo. Test photos live under test/ so a reset can find them. */
export function cmPhotoPath(kind: 'writeoffs' | 'exchanges', clientId: string, test: boolean): string {
  return `${test ? 'test/' : ''}${kind}/${clientId}`
}

/**
 * A sock that may be written off or exchanged at CM: the CM catalogue rules (no collab,
 * no Special Patches Series, never the Patches SKU) and never an add-on (patches, tote
 * bags, boxes). Patches themselves stay untracked.
 */
export function isCmSock(name: string | null | undefined, sku: string | null | undefined): boolean {
  const n = name ?? ''
  return isCmEligible(n, sku) && !isPatchSku(sku) && !isAddon(n) && !isHiddenFreePatchProduct(n)
}

export interface ExchangeLineIn { product_id: string; qty: number; zone?: CmZoneName }

/**
 * The exchange rule: something returned, something given, the same number of pairs
 * each way (1-to-1), and no SKU both returned and given (a swap is for a different
 * colour or length). Returns a PT-readable message, or null when it is fine.
 */
export function exchangeProblem(returned: ExchangeLineIn[], given: ExchangeLineIn[]): string | null {
  const ret = returned.filter((l) => l.qty > 0)
  const giv = given.filter((l) => l.qty > 0)
  if (ret.length === 0) return 'Add the pair(s) the customer returned.'
  if (giv.length === 0) return 'Add the pair(s) you are giving.'
  const r = ret.reduce((s, l) => s + l.qty, 0)
  const g = giv.reduce((s, l) => s + l.qty, 0)
  if (r !== g) return `Pairs given must equal pairs returned (${g} given, ${r} returned).`
  const retIds = new Set(ret.map((l) => l.product_id))
  if (giv.some((l) => retIds.has(l.product_id))) return 'Give a different colour or length, not the same SKU.'
  return null
}

/**
 * Flags: a PT with MORE than `threshold` records in one shift. Voided rows do not count.
 * Returns one entry per (shift, PT) over the line.
 */
export function flagByShift<T extends { shift_id: string; staff_id: string; voided_at: string | null }>(
  rows: T[], threshold: number,
): { shift_id: string; staff_id: string; count: number }[] {
  const counts = new Map<string, { shift_id: string; staff_id: string; count: number }>()
  for (const r of rows) {
    if (r.voided_at) continue
    const k = `${r.shift_id}|${r.staff_id}`
    const c = counts.get(k) ?? { shift_id: r.shift_id, staff_id: r.staff_id, count: 0 }
    c.count += 1
    counts.set(k, c)
  }
  return [...counts.values()].filter((c) => c.count > threshold)
}

/** Totals (not voided) by a key: pairs and number of records. */
export function totalsBy<T extends { voided_at: string | null }>(rows: T[], key: (r: T) => string, pairs: (r: T) => number) {
  const out = new Map<string, { key: string; records: number; pairs: number }>()
  for (const r of rows) {
    if (r.voided_at) continue
    const k = key(r)
    const t = out.get(k) ?? { key: k, records: 0, pairs: 0 }
    t.records += 1
    t.pairs += pairs(r)
    out.set(k, t)
  }
  return [...out.values()].sort((a, b) => b.pairs - a.pairs || a.key.localeCompare(b.key))
}
