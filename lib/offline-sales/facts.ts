// Offline sales: every till, counter, event and store sale turned into ONE shape, counted once.
// PURE: no database, no network, no clock. The reads live in load.ts, the totals in summary.ts.
//
// Sources
//   till     cm_sales (Central Market till), from CM_TILL_START
//   event    pos_sales (Event POS)
//   shopify  shopify_orders with source "pos" (Shopify POS counters and events)
//   store    sales (consignment stores; what shoppers paid)
//
// Nothing is counted twice: one source per place and day.
//   - Central Market: Shopify before CM_TILL_START, the XCMS till from it (the same cutover PT pay uses).
//   - An event day with Event POS sales counts the Event POS only.
//   Sales in the other source on such a day are not added; they are listed in `notCounted`.
//
// Money is held in sen. A sale's amount is what was kept: after discounts, less refunds.

import { CM_TILL_START, PT_POS_LOCATION } from '../cm/pt-pay-config'
import { colourOf, typeOfLine } from '../pos/products-sold'
import { isAddon } from '../pos/catalog'
import { CUT_LABELS, type CutKey } from '../products/cut'

export type Source = 'till' | 'event' | 'shopify' | 'store'
export type PlaceGroup = 'counter' | 'event' | 'store'
export type Payment = 'cash' | 'card' | 'qr' | 'other' | 'unknown'
export type ItemType = CutKey | 'design' | 'patches' | 'other'

export const ITEM_LABELS: Record<ItemType, string> = { ...CUT_LABELS, design: 'Design', patches: 'Patches', other: 'Other items' }
export const CM_PLACE = 'cm'

export interface Line { type: ItemType; key: string; sku: string; colour: string; image: string | null; qty: number; pairs: number; sen: number }
export interface Sale {
  id: string
  ref: string
  source: Source
  place: string
  label: string
  group: PlaceGroup
  day: string
  /** When it was sold. Null for stores: XCMS only knows when the store keyed it in. */
  at: string | null
  sen: number
  payment: Payment
  staff: { id: string; name: string } | null
  lines: Line[]
}
export interface Voided { place: string; label: string; group: PlaceGroup; day: string; at: string; ref: string; sen: number; reason: string; staff: string }
export interface Refunded { place: string; label: string; group: PlaceGroup; day: string; at: string; ref: string; sen: number }
export interface NotCounted { place: string; label: string; group: PlaceGroup; day: string; sen: number; reason: 'shopify_after_till' | 'till_before_start' }
export interface Exchange { place: string; day: string; pairs: number }
export interface Facts { sales: Sale[]; voided: Voided[]; refunded: Refunded[]; notCounted: NotCounted[]; exchanges: Exchange[] }

type Num = number | string | null
type One<T> = T | T[] | null
export interface ProductRow { id: string; sku: string; name: string; category: string | null; image_url: string | null }
export interface TillItemRow { product_id: string; sku: string; name: string; qty: number; stock_qty?: number; unit_price: Num; is_pair: boolean }
export interface CmSaleRow { id: string; sale_no: number; business_day: string; created_at: string; payment_method: string; total: Num; voided_at: string | null; void_reason: string | null; staff: One<{ id: string; name: string }>; cm_sale_items: TillItemRow[] | null }
export interface PosSaleRow { id: string; event_id: string; sale_no: number; event_day: string; created_at: string; payment_method: string; total: Num; voided_at: string | null; void_reason: string | null; staff: One<{ id: string; name: string }>; pos_sale_items: TillItemRow[] | null }
export interface ShopifyRow { id: string; name: string; processed_at: string; processed_date_myt: string; location_id: string | null; location_name: string | null; gross_sales: Num; discounts: Num; shipping: Num; total_refunded: Num; current_total: Num; shopify_order_items: { sku: string | null; title: string | null; quantity: number; current_quantity: number; line_revenue: Num }[] | null }
export interface StoreSaleRow { id: string; store_id: string; product_id: string; quantity: number; total_amount: Num; payment_method: string | null; sale_date: string; sale_group_id: string | null; store: One<{ store_code: string; store_name: string }> }
export interface EventRow { id: string; name: string; start_date: string; end_date: string | null; shopify_location_id: string | null }
export interface HistoryRow { id: string; event_id: string | null; name: string; shopify_location_id: string | null; shopify_from: string | null; shopify_to: string | null }
export interface ExchangeRow { business_day: string; voided_at: string | null; cm_exchange_items: { direction: string; qty: number }[] | null }

export interface RawFacts {
  products: ProductRow[]
  events: EventRow[]
  history: HistoryRow[]
  cm: CmSaleRow[]
  pos: PosSaleRow[]
  shopify: ShopifyRow[]
  stores: StoreSaleRow[]
  testStoreIds: ReadonlySet<string>
  exchanges: ExchangeRow[]
}

export const sen = (v: Num | undefined): number => { const n = Math.round(Number(v ?? 0) * 100); return Number.isFinite(n) ? n : 0 }
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v)
const upper = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()

/** Split an amount over weights in whole sen, so the parts always add up to it exactly. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (!weights.length) return []
  const w = sum > 0 ? weights : weights.map(() => 1)
  const s = sum > 0 ? sum : weights.length
  const exact = w.map((x) => (total * x) / s)
  const out = exact.map(Math.floor)
  let left = total - out.reduce((a, b) => a + b, 0)
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (const [, i] of order) { if (left <= 0) break; out[i]++; left-- }
  return out
}

/**
 * A Shopify order's kept amount: the lower of "current total" and "original total less refunds"
 * (same rule as orderSaleSen in lib/cm/pt-pay-sources.ts; the synced table has no original total,
 * so it is rebuilt from gross − discounts + shipping; Shopify POS charges no tax on top).
 */
export function shopifySaleSen(o: Pick<ShopifyRow, 'gross_sales' | 'discounts' | 'shipping' | 'total_refunded' | 'current_total'>): number {
  const original = sen(o.gross_sales) - sen(o.discounts) + sen(o.shipping)
  return Math.max(0, Math.min(sen(o.current_total), original - sen(o.total_refunded)))
}

export function paymentOf(method: string | null | undefined): Payment {
  const m = (method ?? '').trim().toLowerCase()
  if (!m) return 'unknown'
  if (/cash/.test(m)) return 'cash'
  if (/\bqr\b|duitnow|wallet|tng|touch/.test(m)) return 'qr'
  if (/card|visa|master|credit|debit/.test(m)) return 'card'
  return 'other'
}

type LineInput = { sku: string; name: string; category: string | null; image: string | null; qty: number; weight: number; pair: boolean; unit_price: number }
function toLines(total: number, items: LineInput[]): Line[] {
  const kept = items.filter((i) => i.qty > 0)
  const parts = allocate(total, kept.map((i) => i.weight))
  return kept.map((i, n) => {
    const t = typeOfLine({ sku: i.sku, name: i.name, qty: i.qty, stock_qty: i.qty, unit_price: i.unit_price, category: i.category })
    const type: ItemType = t === 'free6' || t === 'free10' || (t === 'other' && !i.pair && /patch/i.test(i.name) && !/socks?/i.test(i.name)) ? 'patches' : t
    const named = type === 'design' || type === 'other' || type === 'patches'
    const colour = type === 'patches' ? (i.weight > 0 ? 'Sold patches' : 'Free patches') : named ? i.name : colourOf(i.name)
    return { type, key: named ? colour : upper(i.sku), sku: type === 'patches' ? '' : i.sku, colour, image: i.image, qty: i.qty, pairs: i.pair ? i.qty : 0, sen: parts[n] }
  })
}

const COUNTER_NAMES: Record<string, string> = { '(LG) IOI City Mall': 'IOI City Mall' }
/** Counters that sell on the Event POS as a long-running "event": shown with the counters. */
const COUNTER_EVENT = /sunway pyramid|isetan/i
const eventPlace = (id: string, name: string) => ({ place: `event:${id}`, label: name.trim(), group: (COUNTER_EVENT.test(name) ? 'counter' : 'event') as PlaceGroup })

function shopifyPlace(o: ShopifyRow, events: EventRow[], history: HistoryRow[]): { place: string; label: string; group: PlaceGroup } {
  const loc = (o.location_name ?? '').trim()
  const day = o.processed_date_myt
  if (loc === PT_POS_LOCATION) return { place: CM_PLACE, label: 'Central Market', group: 'counter' }
  if (o.location_id) {
    const ev = events.find((e) => e.shopify_location_id === o.location_id && e.start_date <= day && (e.end_date == null || day <= e.end_date))
    if (ev) return eventPlace(ev.id, ev.name)
    const h = history.find((x) => x.shopify_location_id === o.location_id && x.shopify_from && x.shopify_to && x.shopify_from <= day && day <= x.shopify_to)
    if (h) return h.event_id ? eventPlace(h.event_id, h.name) : { place: `past:${h.id}`, label: h.name, group: 'event' }
  }
  if (!loc) return { place: 'shopify:none', label: 'Shopify POS (no place)', group: 'counter' }
  if (/^event\b/i.test(loc)) return { place: `shopify:${loc}`, label: `${loc} (Shopify, not named)`, group: 'event' }
  return { place: `shopify:${loc}`, label: COUNTER_NAMES[loc] ?? loc, group: 'counter' }
}

export function buildFacts(raw: RawFacts): Facts {
  const byId = new Map(raw.products.map((p) => [p.id, p]))
  const bySku = new Map(raw.products.map((p) => [upper(p.sku), p]))
  const events = new Map(raw.events.map((e) => [e.id, e]))
  const facts: Facts = { sales: [], voided: [], refunded: [], notCounted: [], exchanges: [] }

  const tillLines = (total: number, items: TillItemRow[] | null) => toLines(total, (items ?? []).map((i) => {
    const p = byId.get(i.product_id)
    return { sku: i.sku, name: i.name, category: p?.category ?? null, image: p?.image_url ?? null, qty: Number(i.qty), weight: Number(i.qty) * sen(i.unit_price), pair: i.is_pair, unit_price: Number(i.unit_price) }
  }))

  // Central Market till
  for (const s of raw.cm) {
    const at = { place: CM_PLACE, label: 'Central Market', group: 'counter' as const, day: s.business_day }
    const who = one(s.staff)
    const total = sen(s.total)
    if (s.voided_at) { facts.voided.push({ ...at, at: s.created_at, ref: `#${s.sale_no}`, sen: total, reason: s.void_reason ?? '', staff: who?.name ?? '' }); continue }
    if (s.business_day < CM_TILL_START) { facts.notCounted.push({ ...at, sen: total, reason: 'till_before_start' }); continue }
    facts.sales.push({ ...at, id: `cm:${s.id}`, ref: `#${s.sale_no}`, source: 'till', at: s.created_at, sen: total, payment: paymentOf(s.payment_method), staff: who ? { id: `cm:${who.id}`, name: who.name } : null, lines: tillLines(total, s.cm_sale_items) })
  }

  // Event POS. raw.events never holds test events, so a sale with no event here is a practice sale.
  const eventTillDays = new Set<string>()
  for (const s of raw.pos) {
    const ev = events.get(s.event_id)
    if (!ev) continue
    const at = { ...eventPlace(ev.id, ev.name), day: s.event_day }
    const who = one(s.staff)
    const total = sen(s.total)
    if (s.voided_at) { facts.voided.push({ ...at, at: s.created_at, ref: `#${s.sale_no}`, sen: total, reason: s.void_reason ?? '', staff: who?.name ?? '' }); continue }
    eventTillDays.add(`${at.place}|${s.event_day}`)
    facts.sales.push({ ...at, id: `pos:${s.id}`, ref: `#${s.sale_no}`, source: 'event', at: s.created_at, sen: total, payment: paymentOf(s.payment_method), staff: who ? { id: `pos:${who.id}`, name: who.name } : null, lines: tillLines(total, s.pos_sale_items) })
  }

  // Shopify POS
  for (const o of raw.shopify) {
    const at = { ...shopifyPlace(o, raw.events, raw.history), day: o.processed_date_myt }
    const total = shopifySaleSen(o)
    const refunded = sen(o.total_refunded)
    const onTill = at.place === CM_PLACE ? at.day >= CM_TILL_START : eventTillDays.has(`${at.place}|${at.day}`)
    if (onTill) { facts.notCounted.push({ ...at, sen: total, reason: 'shopify_after_till' }); continue }
    if (refunded > 0) facts.refunded.push({ ...at, at: o.processed_at, ref: o.name, sen: refunded })
    if (total === 0 && refunded > 0) continue
    facts.sales.push({
      ...at, id: o.id, ref: o.name, source: 'shopify', at: o.processed_at, sen: total, payment: 'unknown', staff: null,
      lines: toLines(total, (o.shopify_order_items ?? []).map((i) => {
        const p = bySku.get(upper(i.sku))
        const name = p?.name ?? i.title ?? i.sku ?? 'Unknown item'
        const unit = i.quantity > 0 ? sen(i.line_revenue) / i.quantity : 0
        return { sku: i.sku ?? '', name, category: p?.category ?? null, image: p?.image_url ?? null, qty: Number(i.current_quantity), weight: unit * Number(i.current_quantity), pair: !isAddon(name) && !isAddon(i.title ?? ''), unit_price: unit / 100 }
      })),
    })
  }

  // Consignment stores: one sale per checkout (sale_group_id), amount = what shoppers paid.
  const checkouts = new Map<string, StoreSaleRow[]>()
  for (const r of raw.stores) {
    if (raw.testStoreIds.has(r.store_id)) continue
    const key = r.sale_group_id ? `${r.sale_group_id}|${r.store_id}|${r.sale_date}` : r.id
    const list = checkouts.get(key)
    if (list) list.push(r); else checkouts.set(key, [r])
  }
  for (const [key, rows] of checkouts) {
    const store = one(rows[0].store)
    const lines = rows.flatMap((r) => {
      const p = byId.get(r.product_id)
      const amount = sen(r.total_amount)
      return toLines(amount, [{ sku: p?.sku ?? '', name: p?.name ?? 'Unknown item', category: p?.category ?? null, image: p?.image_url ?? null, qty: Number(r.quantity), weight: amount, pair: !isAddon(p?.name ?? ''), unit_price: r.quantity ? amount / 100 / Number(r.quantity) : 0 }])
    })
    facts.sales.push({
      id: `store:${key}`, ref: store?.store_code ?? '', source: 'store', place: `store:${rows[0].store_id}`, label: store?.store_name ?? 'Unknown store', group: 'store',
      day: rows[0].sale_date, at: null, sen: rows.reduce((a, r) => a + sen(r.total_amount), 0), payment: paymentOf(rows[0].payment_method), staff: null, lines,
    })
  }

  for (const x of raw.exchanges) {
    if (x.voided_at) continue
    facts.exchanges.push({ place: CM_PLACE, day: x.business_day, pairs: (x.cm_exchange_items ?? []).filter((i) => i.direction === 'given').reduce((a, i) => a + Number(i.qty), 0) })
  }
  return facts
}
