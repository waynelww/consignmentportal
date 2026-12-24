// Shopee order_status values → our tabs, labels and chip colours, and the 15-day time windows.
// Pure: used by the API, the pages and the unit tests.

export type ShopeeTab = 'all' | 'to_ship' | 'shipped' | 'completed' | 'cancelled' | 'return'

export const TABS: { key: ShopeeTab; label: string; statuses: string[] }[] = [
  { key: 'all', label: 'All', statuses: [] },
  { key: 'to_ship', label: 'To ship', statuses: ['READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP'] },
  { key: 'shipped', label: 'Shipped', statuses: ['SHIPPED', 'TO_CONFIRM_RECEIVE'] },
  { key: 'completed', label: 'Completed', statuses: ['COMPLETED'] },
  { key: 'cancelled', label: 'Cancelled', statuses: ['IN_CANCEL', 'CANCELLED'] },
  { key: 'return', label: 'Return/refund', statuses: ['TO_RETURN'] },
]

export const isTab = (t: string | null | undefined): t is ShopeeTab => TABS.some((x) => x.key === t)

const LABELS: Record<string, string> = {
  UNPAID: 'Unpaid',
  READY_TO_SHIP: 'To ship',
  PROCESSED: 'To ship (arranged)',
  RETRY_SHIP: 'To ship (retry)',
  SHIPPED: 'Shipped',
  TO_CONFIRM_RECEIVE: 'Shipped (delivered, to confirm)',
  IN_CANCEL: 'Cancelling',
  CANCELLED: 'Cancelled',
  TO_RETURN: 'Return/refund',
  COMPLETED: 'Completed',
  INVOICE_PENDING: 'Invoice pending',
}

/** The tab an order_status belongs to; null = only under All (unpaid, invoice pending, unknown). */
export function tabOf(status: string): ShopeeTab | null {
  return TABS.find((t) => t.statuses.includes(status))?.key ?? null
}

/** Plain label; an unknown status is shown as Shopee sent it. */
export function statusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown'
  return LABELS[status] ?? status
}

const CHIP: Record<ShopeeTab, string> = {
  all: 'bg-gray-100 text-gray-700',
  to_ship: 'bg-amber-100 text-amber-900',
  shipped: 'bg-blue-100 text-blue-800',
  completed: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-200 text-gray-700',
  return: 'bg-red-100 text-red-800',
}
export function statusChipClass(status: string | null | undefined): string {
  const t = status ? tabOf(status) : null
  if (status === 'UNPAID') return 'bg-yellow-50 text-yellow-800 border border-yellow-200'
  return t ? CHIP[t] : 'bg-gray-100 text-gray-700'
}

// ── Time windows ─────────────────────────────────────────────────────────────────────────────
/** Shopee's get_order_list takes at most 15 days per call. */
export const WINDOW_DAYS = 15
/** "Older" steps back at most to 90 days: steps 0..5. */
export const MAX_WINDOW_DAYS = 90
export const MAX_STEP = MAX_WINDOW_DAYS / WINDOW_DAYS - 1

export function clampStep(step: unknown): number {
  const n = Math.floor(Number(step))
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.min(n, MAX_STEP)
}

/**
 * Window `step` back from `anchor` (unix seconds): step 0 = the last 15 days, step 1 = 15–30 days
 * ago … step 5 = 75–90 days ago. Windows touch but never overlap (time_to of one = time_from of
 * the newer one − 1 s).
 */
export function windowFor(step: number, anchor: number): { from: number; to: number; step: number } {
  const s = clampStep(step)
  const span = WINDOW_DAYS * 86_400
  const to = anchor - s * span - (s > 0 ? 1 : 0)
  const from = anchor - (s + 1) * span
  return { from, to, step: s }
}

/** A Shopee order SN: 6 date digits + letters/digits (e.g. 2412240ABCDEFG). */
export const looksLikeOrderSn = (s: string) => /^\d{6}[A-Z0-9]{6,12}$/i.test(s.trim())

/** Shopee masks buyer data with asterisks until the app is approved for it. */
export function isMasked(...values: (string | null | undefined)[]): boolean {
  const vals = values.filter((v) => v != null)
  if (!vals.length) return true
  return vals.some((v) => !String(v).trim() || String(v).includes('*'))
}
export const MASKED_NOTE = 'Shopee hides buyer details until our app is approved for them'

const MYT = 'Asia/Kuala_Lumpur'
/** "24 Dec 2026, 14:05" in MYT from unix seconds. */
export function fmtMyt(unix: number | null | undefined, withTime = true): string {
  if (!unix) return '—'
  const d = new Date(unix * 1000)
  const date = d.toLocaleDateString('en-GB', { timeZone: MYT, day: 'numeric', month: 'short', year: 'numeric' })
  if (!withTime) return date
  const time = d.toLocaleTimeString('en-GB', { timeZone: MYT, hour: '2-digit', minute: '2-digit', hour12: false })
  return `${date}, ${time}`
}
export const fmtRm = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `RM ${n.toFixed(2)}`)
