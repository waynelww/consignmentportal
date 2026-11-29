import { summarisePatches } from './patches'

// Admin event page → Sales section, filtered by event day ("All days" or one
// pos_sales.event_day). Pure, so the browser works it out from the sales list
// the admin pos-sales API already returns (no extra API). Voided sales are
// left out of every figure. Money is summed in cents so totals match
// pos_sales.total exactly.

export type PayMethod = 'cash' | 'card' | 'qr'
export interface SummaryItem { sku: string; qty: number; stock_qty: number; unit_price: number; is_pair: boolean }
export interface SummarySale {
  staff_id: string; staff_name: string; event_day: string; payment_method: PayMethod
  total: number; discount_amount: number; voided_at: string | null; created_at: string; items: SummaryItem[]
}
export interface PersonRow { staff_id: string; name: string; sales: number; pairs: number; total: number; discounts: number }
export interface DayRow { day: string; sales: number; total: number }
export interface SalesSummary {
  total: number; sales: number; pairs: number
  patches_sold: number; patches_free: number
  payments: Record<PayMethod, number>
  discounts: number
  last_sale_at: string | null
  people: PersonRow[]
  days: DayRow[]
}

export const ALL_DAYS = 'all'
const cents = (n: number) => Math.round(Number(n) * 100)
const rm = (c: number) => c / 100
/** Pairs only: patches, tote bags and boxes are not pairs (is_pair false). */
export const salePairs = (s: Pick<SummarySale, 'items'>) => s.items.reduce((a, i) => a + (i.is_pair ? i.qty : 0), 0)

/** Event days that have (non-voided) sales, oldest first. */
export function salesDays(sales: SummarySale[]): string[] {
  return [...new Set(sales.filter((s) => !s.voided_at).map((s) => s.event_day))].sort()
}

export function summariseSales(sales: SummarySale[], day: string = ALL_DAYS): SalesSummary {
  const live = sales.filter((s) => !s.voided_at)
  const inDay = day === ALL_DAYS ? live : live.filter((s) => s.event_day === day)

  let total = 0, discounts = 0, pairs = 0
  const pay: Record<PayMethod, number> = { cash: 0, card: 0, qr: 0 }
  let last: string | null = null
  const people = new Map<string, { staff_id: string; name: string; sales: number; pairs: number; total: number; discounts: number }>()
  for (const s of inDay) {
    const t = cents(s.total), d = cents(s.discount_amount), p = salePairs(s)
    total += t; discounts += d; pairs += p; pay[s.payment_method] += t
    if (!last || new Date(s.created_at).getTime() > new Date(last).getTime()) last = s.created_at
    const g = people.get(s.staff_id) ?? { staff_id: s.staff_id, name: s.staff_name, sales: 0, pairs: 0, total: 0, discounts: 0 }
    g.sales++; g.pairs += p; g.total += t; g.discounts += d
    people.set(s.staff_id, g)
  }

  const days = new Map<string, { day: string; sales: number; total: number }>()
  for (const s of live) {
    const g = days.get(s.event_day) ?? { day: s.event_day, sales: 0, total: 0 }
    g.sales++; g.total += cents(s.total)
    days.set(s.event_day, g)
  }

  const patches = summarisePatches(inDay.map((s) => ({ event_day: s.event_day, voided_at: s.voided_at, pos_sale_items: s.items })))

  return {
    total: rm(total), sales: inDay.length, pairs,
    patches_sold: patches.sold, patches_free: patches.free,
    payments: { cash: rm(pay.cash), card: rm(pay.card), qr: rm(pay.qr) },
    discounts: rm(discounts),
    last_sale_at: last,
    people: [...people.values()]
      .map((g) => ({ ...g, total: rm(g.total), discounts: rm(g.discounts) }))
      .sort((a, b) => b.total - a.total || b.pairs - a.pairs || a.name.localeCompare(b.name)),
    days: [...days.values()].map((g) => ({ ...g, total: rm(g.total) })).sort((a, b) => a.day.localeCompare(b.day)),
  }
}

/** "Fri 27 Nov" for an event_day (a plain Malaysia date, no time). */
export function eventDayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  const wd = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
  const dm = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return `${wd} ${dm}`
}
