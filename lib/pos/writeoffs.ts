// Event POS damaged-sock write-offs: pure rules shared by the POS screen, the POS route
// and the event page. Events only (Central Market has its own copy in lib/cm/writeoffs.ts).
// Pinned by scripts/test-pos.ts.
//
// A write-off is not a sale: no money, never in pos_sales, POS totals, cash/card/QR,
// bonus, profit, targets, products sold or discount reports.
import type { PosProduct } from './catalog'

export const POS_PHOTO_BUCKET = 'pos-event-photos'
export const POS_WRITEOFF_FLAG_KEY = 'pos_writeoff_flag_threshold'
export const POS_WRITEOFF_FLAG_DEFAULT = 2

export type PosWriteoffReason = 'failed_patch' | 'damaged' | 'other'

export const POS_WRITEOFF_REASONS: { key: PosWriteoffReason; label: string }[] = [
  { key: 'failed_patch', label: 'Failed patch' },
  { key: 'damaged', label: 'Damaged / defect' },
  { key: 'other', label: 'Other' },
]

export function posWriteoffReasonLabel(reason: string): string {
  return POS_WRITEOFF_REASONS.find((r) => r.key === reason)?.label ?? reason
}

/** Storage path (no extension) for an event write-off photo. */
export function posWriteoffPhotoPath(eventId: string, clientId: string): string {
  return `writeoffs/${eventId}/${clientId}`
}

/** The tiles a PT may write off: socks only (no patches, no add-ons, no FREE patch items). */
export function writeoffChoices(products: PosProduct[]): PosProduct[] {
  return products.filter((p) => p.is_pair && !p.unlimited && !p.is_patch && p.id === p.product_id)
}

/** The setting row's value as a whole number ≥ 0, else the default. */
export function parseFlagThreshold(value: unknown): number {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return POS_WRITEOFF_FLAG_DEFAULT
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : POS_WRITEOFF_FLAG_DEFAULT
}

/** A PT with MORE than `threshold` write-offs (not voided) in one event day. */
export function flagByDay<T extends { event_day: string; staff_id: string; voided_at: string | null }>(
  rows: T[], threshold: number,
): { event_day: string; staff_id: string; count: number }[] {
  const m = new Map<string, { event_day: string; staff_id: string; count: number }>()
  for (const r of rows) {
    if (r.voided_at) continue
    const k = `${r.event_day}|${r.staff_id}`
    const c = m.get(k) ?? { event_day: r.event_day, staff_id: r.staff_id, count: 0 }
    c.count += 1
    m.set(k, c)
  }
  return [...m.values()].filter((c) => c.count > threshold).sort((a, b) => a.event_day.localeCompare(b.event_day))
}
