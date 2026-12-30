// Shift figures for the Central Market admin screens (list, detail, variance).
// Pure: the routes load the rows, this file turns them into the numbers shown.
// Money is summed in sen (lib/cm/money.ts); variances are counted − expected.
import { classifyVariances, type ClassifiedVariance } from './variance'
import { fromSen, sumRm, toSen } from './money'

export interface ShiftRow {
  id: string
  business_day: string
  pt_name: string
  status: 'open' | 'closed'
  started_at: string
  ended_at: string | null
  closing_day: boolean
  first_of_day: boolean
  opening_float: number
  cash_expected: number | null
  cash_counted: number | null
  card_expected: number | null
  card_terminal_total: number | null
  qr_total: number | null
  handover_flags: string[]
}

export interface SaleRow {
  shift_id: string
  total: number
  voided: boolean
  pairs: number
  /** Discount label on the sale. A Xocks Card sale starts with "Xocks Card". */
  discount_label?: string | null
  discount_amount?: number
  /** Gift sets in the sale and what was paid for them (after the 3-for price). */
  gift_sets?: number
  gift_set_total?: number
}

/** Xocks Card sales are reported as their own discount line. */
export const isCardVoucherSale = (s: Pick<SaleRow, 'discount_label'>) => (s.discount_label ?? '').startsWith('Xocks Card')

export interface CountRow {
  shift_id: string
  product_id: string
  sku: string
  category: string
  zone: 'display' | 'back'
  expected: number
  counted: number
  variance: number
}

/** counted − expected in RM, exact in sen. Null until both sides are known. */
export function diffRm(counted: number | null, expected: number | null): number | null {
  if (counted == null || expected == null) return null
  return fromSen(toSen(counted) - toSen(expected))
}

export function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>()
  for (const r of rows) {
    const k = key(r)
    const list = out.get(k)
    if (list) list.push(r)
    else out.set(k, [r])
  }
  return out
}

export interface ShiftSummary {
  sales_count: number          // non-voided sales
  pairs: number                // pairs in non-voided sales
  sales_total: number          // RM, non-voided
  cash_expected: number | null
  cash_counted: number | null
  cash_variance: number | null
  card_expected: number | null
  card_terminal_total: number | null
  card_variance: number | null
  qr_total: number | null
  /** Sum of the negative DISPLAY variances (units, so negative). Includes rung-wrong SKUs. */
  missing_pairs: number
  /** The part of missing_pairs with no matching SKU: unexplained missing units (negative). */
  missing_unpaired: number
  /** SKUs classified likely_rung_wrong (display). Each pair counts both of its SKUs. */
  likely_rung_wrong: number
  /** SKUs classified over (display, positive and unpaired). */
  over_count: number
  handover_disputed: boolean
  display: ClassifiedVariance[]
  /** Xocks Card (CRM) sales in the shift: count and total discount given (RM). Not voided. */
  card_voucher_count: number
  card_voucher_total: number
  /** Gift sets sold in the shift (not voided): count and RM paid for them. Part of sales_total. */
  gift_sets: number
  gift_set_total: number
}

export function summariseShift(shift: ShiftRow, sales: SaleRow[], counts: CountRow[]): ShiftSummary {
  const live = sales.filter((s) => !s.voided)
  const displayCounts = counts.filter((c) => c.zone === 'display')
  const display = classifyVariances(
    displayCounts.map((c) => ({ product_id: c.product_id, sku: c.sku, category: c.category, variance: c.variance })),
  )
  const sumVariance = (list: { variance: number }[]) => list.reduce((s, c) => s + c.variance, 0)

  return {
    sales_count: live.length,
    pairs: live.reduce((s, x) => s + x.pairs, 0),
    sales_total: sumRm(live.map((s) => s.total)),
    cash_expected: shift.cash_expected,
    cash_counted: shift.cash_counted,
    cash_variance: diffRm(shift.cash_counted, shift.cash_expected),
    card_expected: shift.card_expected,
    card_terminal_total: shift.card_terminal_total,
    card_variance: diffRm(shift.card_terminal_total, shift.card_expected),
    qr_total: shift.qr_total,
    missing_pairs: sumVariance(displayCounts.filter((c) => c.variance < 0)),
    missing_unpaired: sumVariance(display.filter((c) => c.classification === 'missing')),
    likely_rung_wrong: display.filter((c) => c.classification === 'likely_rung_wrong').length,
    over_count: display.filter((c) => c.classification === 'over').length,
    handover_disputed: shift.handover_flags.length > 0,
    display,
    card_voucher_count: live.filter(isCardVoucherSale).length,
    card_voucher_total: sumRm(live.filter(isCardVoucherSale).map((s) => s.discount_amount ?? 0)),
    gift_sets: live.reduce((n, s) => n + (s.gift_sets ?? 0), 0),
    gift_set_total: sumRm(live.map((s) => s.gift_set_total ?? 0)),
  }
}
