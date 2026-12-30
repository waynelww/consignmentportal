// CM PT pay: which sales source each day uses, and turning each source into hourly sales.
// PURE: no database, no network, no clock. The fetching lives in pt-pay-shopify.ts
// (Shopify orders / ShopifyQL) and pt-pay-db.ts (cm_sales, cm_shift_staff).
//
// Hourly rows use one shape for every source: { h: UTC hour start, s: RM, src }.
// bucketByMytHour() in pt-pay.ts turns them back into MYT day + hour.

import {
  PT_SHIFTS, PT_TZ_OFFSET_HOURS, SHOPIFY_ORDERS_WINDOW_DAYS, SOURCE_LABEL, SUGGEST_MIN_MINUTES, salesSourceFor,
  type PtSalesSource, type PtShift,
} from './pt-pay-config'
import { dayKind, mytDay, parseHour, weekDays, type HourlySale, type PayFlag } from './pt-pay'

const sen = (rm: number): number => Math.round(rm * 100)
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** UTC hour start (ISO, "…T03:00:00Z") of MYT hour `hour` on MYT day `day`. */
export function utcHourOf(day: string, hour: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`) + (hour - PT_TZ_OFFSET_HOURS) * 3600_000
  return new Date(ms).toISOString().replace('.000Z', 'Z')
}
/** Start of an instant's hour, ISO UTC. */
function hourStart(d: Date): string {
  const x = new Date(d.getTime())
  x.setUTCMinutes(0, 0, 0)
  return x.toISOString().replace('.000Z', 'Z')
}
function sumByHour(rows: { h: string; sen: number }[], src: PtSalesSource): HourlySale[] {
  const m = new Map<string, number>()
  for (const r of rows) m.set(r.h, (m.get(r.h) ?? 0) + r.sen)
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([h, v]) => ({ h, s: v / 100, src }))
}

// ── Shopify POS orders ──────────────────────────────────────────────────────
export type ShopifyOrderNode = {
  id?: string
  processedAt: string
  cancelledAt?: string | null
  test?: boolean | null
  retailLocation?: { name?: string | null } | null
  currentTotalPriceSet?: { shopMoney?: { amount?: string | number | null } | null } | null
  totalPriceSet?: { shopMoney?: { amount?: string | number | null } | null } | null
  totalRefundedSet?: { shopMoney?: { amount?: string | number | null } | null } | null
}
const money = (m?: { shopMoney?: { amount?: string | number | null } | null } | null): number => {
  const n = Number(m?.shopMoney?.amount ?? 0)
  return Number.isFinite(n) ? n : 0
}

/**
 * One order's sale for pay: its current total (after discounts, incl. tax) minus refunds.
 * Shopify's currentTotalPrice already drops returned/removed items; a refund with no return
 * (money back only) is not in it, so we take the lower of "current total" and "original
 * total − refunded". Never below zero. In sen.
 */
export function orderSaleSen(o: ShopifyOrderNode): number {
  const current = sen(money(o.currentTotalPriceSet))
  const afterRefunds = sen(money(o.totalPriceSet)) - sen(money(o.totalRefundedSet))
  return Math.max(0, Math.min(current, afterRefunds))
}

export type OrdersSummary = { hourly: HourlySale[]; counted: number; cancelled: number; test: number; other_location: number }

/** Orders → hourly sales (by the UTC hour of processedAt) for one POS location. */
export function ordersToHourly(orders: ShopifyOrderNode[], location: string): OrdersSummary {
  const rows: { h: string; sen: number }[] = []
  let cancelled = 0, test = 0, other = 0
  for (const o of orders) {
    if (o.cancelledAt) { cancelled++; continue }
    if (o.test) { test++; continue }
    if ((o.retailLocation?.name ?? '').trim() !== location) { other++; continue }
    const d = parseHour(o.processedAt)
    if (!d) continue
    rows.push({ h: hourStart(d), sen: orderSaleSen(o) })
  }
  return { hourly: sumByHour(rows, 'shopify'), counted: rows.length, cancelled, test, other_location: other }
}

/**
 * True when the week's first day starts before what read_orders can still see (the last
 * SHOPIFY_ORDERS_WINDOW_DAYS days, less one day of margin). Such a week needs read_all_orders.
 */
export function ordersOutOfWindow(weekStart: string, now: Date): boolean {
  return Date.parse(utcHourOf(weekStart, 0)) < now.getTime() - (SHOPIFY_ORDERS_WINDOW_DAYS - 1) * 86_400_000
}

// ── XCMS till (cm_sales) ────────────────────────────────────────────────────
export type TillSaleRow = { business_day: string; created_at: string; total: number | string; is_test?: boolean | null; voided_at?: string | null }

/**
 * Till sales → hourly. Not test, not voided. The sale counts on its business_day, in the
 * MYT hour of created_at (an offline sale is stamped when it syncs).
 */
export function tillToHourly(rows: TillSaleRow[]): HourlySale[] {
  const out: { h: string; sen: number }[] = []
  for (const r of rows) {
    if (r.is_test || r.voided_at) continue
    const d = parseHour(r.created_at)
    if (!d) continue
    const mytHour = new Date(d.getTime() + PT_TZ_OFFSET_HOURS * 3600_000).getUTCHours()
    out.push({ h: utcHourOf(r.business_day, mytHour), sen: sen(Number(r.total) || 0) })
  }
  return sumByHour(out, 'till')
}

// ── Per-day merge ───────────────────────────────────────────────────────────
export type DaySource = { business_day: string; source: PtSalesSource }
export type ShopifyFetch = { hourly: HourlySale[]; method: 'orders' | 'shopifyql'; detail: string } | { error: string }

/**
 * Pick each day's hours from its source and add the source flags:
 *  - till_no_sales: a till day that has ended (MYT midnight passed at `now`) with no till
 *    sales at all; a day still running or still to come is not flagged;
 *  - shopify_after_till: Shopify POS sales at the kiosk on a till day (still rung on Shopify?);
 *  - shopify_check_failed: Shopify could not be read, only till days in the week (so pay is
 *    still calculated, but the "still on Shopify" check could not run).
 * Throws when a Shopify day is in the week and Shopify could not be read.
 */
export function mergeSources(input: { weekStart: string; shopify: ShopifyFetch | null; till: HourlySale[]; now: Date; sourceFor?: (day: string) => PtSalesSource }): { hourly: HourlySale[]; day_sources: DaySource[]; flags: PayFlag[] } {
  const days = weekDays(input.weekStart)
  const sourceFor = input.sourceFor ?? salesSourceFor
  const day_sources = days.map((d) => ({ business_day: d, source: sourceFor(d) }))
  const shopDays = new Set(day_sources.filter((d) => d.source === 'shopify').map((d) => d.business_day))
  const tillDays = new Set(day_sources.filter((d) => d.source === 'till').map((d) => d.business_day))
  const flags: PayFlag[] = []
  const dayOf = (h: string) => { const d = parseHour(h); return d ? mytDay(d) : '' }
  const canon = (h: string) => hourStart(parseHour(h)!) // one stamp format in the cache: "…T03:00:00Z"

  const sh = input.shopify
  if (sh && 'error' in sh) {
    if (shopDays.size) throw new Error(sh.error)
    if (tillDays.size) flags.push({ kind: 'shopify_check_failed', message: sh.error.slice(0, 200) })
  }
  const shopRows = sh && !('error' in sh) ? sh.hourly : []
  const hourly: HourlySale[] = []
  const afterSen = new Map<string, number>()
  for (const r of shopRows) {
    const d = dayOf(r.h)
    if (shopDays.has(d)) hourly.push({ h: canon(r.h), s: r.s, src: 'shopify' })
    else if (tillDays.has(d)) afterSen.set(d, (afterSen.get(d) ?? 0) + sen(r.s))
  }
  const tillSen = new Map<string, number>()
  for (const r of input.till) {
    const d = dayOf(r.h)
    if (!tillDays.has(d)) continue
    hourly.push({ h: canon(r.h), s: r.s, src: 'till' })
    tillSen.set(d, (tillSen.get(d) ?? 0) + sen(r.s))
  }
  for (const d of days) {
    if (!tillDays.has(d)) continue
    const ended = input.now.getTime() >= Date.parse(utcHourOf(d, 24))
    if (ended && !tillSen.get(d)) flags.push({ kind: 'till_no_sales', business_day: d })
    const a = afterSen.get(d) ?? 0
    if (a > 0) flags.push({ kind: 'shopify_after_till', business_day: d, sales: a / 100 })
  }
  hourly.sort((a, b) => a.h.localeCompare(b.h))
  return { hourly, day_sources, flags }
}

const dm = (d: string) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`
function range(a: string, b: string): string {
  if (a === b) return dm(a)
  return a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8, 10))}–${dm(b)}` : `${dm(a)}–${dm(b)}`
}
/** "Sales: Shopify POS 24–28 Dec · XCMS till 29–30 Dec" */
export function salesSourceText(daySources: DaySource[]): string {
  const runs: { source: PtSalesSource; from: string; to: string }[] = []
  for (const d of daySources) {
    const last = runs[runs.length - 1]
    if (last && last.source === d.source) last.to = d.business_day
    else runs.push({ source: d.source, from: d.business_day, to: d.business_day })
  }
  return `Sales: ${runs.map((r) => `${SOURCE_LABEL[r.source]} ${range(r.from, r.to)}`).join(' · ')}`
}

// ── Roster suggestions from till sign-ins ───────────────────────────────────
export type SignIn = { staff_id: string; business_day: string; from: string; to: string }
export type Suggestion = { business_day: string; shift: PtShift; staff_id: string; minutes: number; others: { staff_id: string; minutes: number }[] }

/**
 * Who was signed in on the till during each shift's hours (till days only). The suggestion
 * is the PT with the most minutes inside the shift (at least SUGGEST_MIN_MINUTES). Only a
 * suggestion: the admin confirms it on the roster; nothing is saved or approved from it.
 */
export function suggestRoster(weekStart: string, signins: SignIn[], sourceFor: (day: string) => PtSalesSource = salesSourceFor): Suggestion[] {
  const out: Suggestion[] = []
  for (const day of weekDays(weekStart)) {
    if (sourceFor(day) !== 'till') continue
    const kind = dayKind(day)
    for (const shift of ['morning', 'evening'] as PtShift[]) {
      const w0 = Date.parse(utcHourOf(day, PT_SHIFTS[kind][shift].start))
      const w1 = Date.parse(utcHourOf(day, PT_SHIFTS[kind][shift].end))
      const mins = new Map<string, number>()
      for (const s of signins) {
        if (s.business_day !== day) continue
        const a = Math.max(w0, Date.parse(s.from))
        const b = Math.min(w1, Date.parse(s.to))
        if (Number.isFinite(a) && Number.isFinite(b) && b > a) mins.set(s.staff_id, (mins.get(s.staff_id) ?? 0) + (b - a) / 60_000)
      }
      const ranked = [...mins.entries()].map(([staff_id, m]) => ({ staff_id, minutes: Math.round(m) }))
        .filter((x) => x.minutes >= SUGGEST_MIN_MINUTES).sort((x, y) => y.minutes - x.minutes || x.staff_id.localeCompare(y.staff_id))
      if (ranked.length) out.push({ business_day: day, shift, staff_id: ranked[0].staff_id, minutes: ranked[0].minutes, others: ranked.slice(1) })
    }
  }
  return out
}
