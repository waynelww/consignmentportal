// Central Market part-timer (PT) pay: the ONE place shift times, pay rates and
// commission tiers live. Change a number here and the calculator, the roster
// labels, the week page and the tests all follow. Times are Asia/Kuala_Lumpur.
//
// Shift hours are [start, end) in whole MYT hours: an hour bucket H (H:00–H:59)
// belongs to a shift when start <= H < end.

export type PtShift = 'morning' | 'evening'
export type DayKind = 'weekday' | 'weekend'

export const PT_TZ = 'Asia/Kuala_Lumpur'
export const PT_TZ_OFFSET_HOURS = 8 // MYT has no daylight saving

export const PT_SHIFTS: Record<DayKind, Record<PtShift, { start: number; end: number }>> = {
  // Mon–Fri: 10am–4pm, 4pm–10pm. No overlap.
  weekday: { morning: { start: 10, end: 16 }, evening: { start: 16, end: 22 } },
  // Sat, Sun: 10am–5pm, 3pm–10pm. 3pm–5pm (hours 15 and 16) is shared.
  weekend: { morning: { start: 10, end: 17 }, evening: { start: 15, end: 22 } },
}

/** Hours of a single shift (also its paid hours). */
export const shiftHours = (kind: DayKind, shift: PtShift): number =>
  PT_SHIFTS[kind][shift].end - PT_SHIFTS[kind][shift].start

/** Same person on morning + evening: 10am–10pm. */
export const FULL_DAY_HOURS = 12

export const BASE_PAY_PER_HOUR = 10 // RM

/** Commission per shift, highest tier only, judged on that shift's own sales. */
export const COMMISSION_TIERS: { minSales: number; bonus: 20 | 50 | 100 }[] = [
  { minSales: 1200, bonus: 100 },
  { minSales: 600, bonus: 50 },
  { minSales: 400, bonus: 20 },
]

/** Shopify POS location the sales come from (ShopifyQL pos_location_name). */
export const PT_POS_LOCATION = 'Central Market (Kiosk)'

/** Pay week = Thursday to Wednesday. JS getUTCDay(): 4 = Thursday. */
export const PAY_WEEK_START_DOW = 4

/**
 * Sales source, chosen PER DAY (MYT calendar day):
 *  - days BEFORE CM_TILL_START: Shopify POS orders at PT_POS_LOCATION (ShopifyQL only as a
 *    fallback when the token can't read orders but has read_reports);
 *  - days ON/AFTER CM_TILL_START: XCMS's own till (cm_sales, not test, not voided). Shopify
 *    is then only checked for the "sales still rung on Shopify" flag.
 * A week that spans the date mixes the two (e.g. Thu 24 – Wed 30 Dec 2026: Shopify 24–28,
 * till 29–30). Change the date here and every calculation follows.
 */
export const CM_TILL_START = '2026-12-29'
/** 'none': a kiosk with no Shopify POS before its till started (Sunway Pyramid): no sales. */
export type PtSalesSource = 'shopify' | 'till' | 'none'
/** Central Market's source for a day (Shopify POS before CM_TILL_START, till from it). */
export const salesSourceFor = (day: string): PtSalesSource => (day >= CM_TILL_START ? 'till' : 'shopify')
/**
 * A kiosk's source for a day. Central Market (the only kiosk on Shopify POS before its till):
 * salesSourceFor. Any other kiosk is till only, from its own till_start (cm_kiosks.till_start);
 * days before it have no sales.
 */
export function kioskSourceFor(kiosk: { code: string; till_start: string | null }): (day: string) => PtSalesSource {
  if (kiosk.code === 'cm') return salesSourceFor
  const start = kiosk.till_start
  return (day: string) => (start && day >= start ? 'till' : 'none')
}
export const SOURCE_LABEL: Record<PtSalesSource, string> = { shopify: 'Shopify POS', till: 'XCMS till', none: 'not open' }

/** Roster suggestions from till sign-ins: at least this many minutes inside the shift's hours. */
export const SUGGEST_MIN_MINUTES = 30

/**
 * Shopify's read_orders scope only returns orders from the last 60 days; older ones need
 * read_all_orders. A Shopify day older than this (with a day's margin) is refused rather than
 * silently paid as if it had no sales.
 */
export const SHOPIFY_ORDERS_WINDOW_DAYS = 60

export const SHIFT_LABEL: Record<PtShift, string> = { morning: 'Morning', evening: 'Evening' }

const fmtHour = (h: number) => {
  const hh = h % 24
  const suffix = hh < 12 ? 'am' : 'pm'
  const n = hh % 12 === 0 ? 12 : hh % 12
  return `${n}${suffix}`
}
/** "10am–4pm" */
export const shiftTimeLabel = (kind: DayKind, shift: PtShift): string =>
  `${fmtHour(PT_SHIFTS[kind][shift].start)}–${fmtHour(PT_SHIFTS[kind][shift].end)}`
