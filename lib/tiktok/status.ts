// TikTok Shop order statuses → our tabs, labels and chip colours, and the 15-day time windows.
// Pure: used by the API, the pages and the unit tests. Windows, MYT and RM helpers are Shopee's.
export { MAX_STEP, MAX_WINDOW_DAYS, WINDOW_DAYS, clampStep, fmtMyt, fmtRm, windowFor } from '@/lib/shopee/status'

export type TikTokTab = 'all' | 'unpaid' | 'awaiting_shipment' | 'awaiting_collection' | 'in_transit' | 'delivered' | 'completed' | 'cancelled'

export const TABS: { key: TikTokTab; label: string; statuses: string[] }[] = [
  { key: 'all', label: 'All', statuses: [] },
  { key: 'unpaid', label: 'Unpaid', statuses: ['UNPAID'] },
  { key: 'awaiting_shipment', label: 'Awaiting shipment', statuses: ['AWAITING_SHIPMENT', 'ON_HOLD', 'PARTIALLY_SHIPPING'] },
  { key: 'awaiting_collection', label: 'Awaiting collection', statuses: ['AWAITING_COLLECTION'] },
  { key: 'in_transit', label: 'In transit', statuses: ['IN_TRANSIT'] },
  { key: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
  { key: 'completed', label: 'Completed', statuses: ['COMPLETED'] },
  { key: 'cancelled', label: 'Cancelled', statuses: ['CANCELLED'] },
]

export const isTab = (t: string | null | undefined): t is TikTokTab => TABS.some((x) => x.key === t)

const LABELS: Record<string, string> = {
  UNPAID: 'Unpaid',
  ON_HOLD: 'On hold (before shipping)',
  AWAITING_SHIPMENT: 'Awaiting shipment',
  PARTIALLY_SHIPPING: 'Partly shipped',
  AWAITING_COLLECTION: 'Awaiting collection',
  IN_TRANSIT: 'In transit',
  DELIVERED: 'Delivered',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}

/** The tab a status belongs to; null = only under All (unknown status). */
export function tabOf(status: string): TikTokTab | null {
  return TABS.find((t) => t.statuses.includes(status))?.key ?? null
}

/** Plain label; an unknown status is shown as TikTok sent it. */
export function statusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown'
  return LABELS[status] ?? status
}

const CHIP: Record<TikTokTab, string> = {
  all: 'bg-gray-100 text-gray-700',
  unpaid: 'bg-yellow-50 text-yellow-800 border border-yellow-200',
  awaiting_shipment: 'bg-amber-100 text-amber-900',
  awaiting_collection: 'bg-orange-100 text-orange-900',
  in_transit: 'bg-blue-100 text-blue-800',
  delivered: 'bg-teal-100 text-teal-800',
  completed: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-200 text-gray-700',
}
export function statusChipClass(status: string | null | undefined): string {
  const t = status ? tabOf(status) : null
  return t ? CHIP[t] : 'bg-gray-100 text-gray-700'
}

/** Statuses where a tracking number / tracking events can exist. */
export const HAS_TRACKING = new Set(['PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED'])

/** A TikTok Shop order id: 15–20 digits (e.g. 576461413038785752). */
export const looksLikeOrderId = (s: string) => /^\d{15,20}$/.test(s.trim())

/** TikTok masks recipient details with asterisks (platform logistics) or leaves them out (unpaid, on hold, cancelled). */
export function isMasked(...values: (string | null | undefined)[]): boolean {
  const vals = values.filter((v) => v != null)
  if (!vals.length) return true
  return vals.some((v) => !String(v).trim() || String(v).includes('*'))
}
export const MASKED_NOTE = 'TikTok hides buyer details for orders it ships itself, and before payment or after a cancel'
