// Read Shopee orders live (never stored in our database). Read-only calls only.
import { PATHS, type ShopeeClient } from './client'
import { ShopeeError } from './errors'
import { TABS, isMasked, windowFor, type ShopeeTab } from './status'

type Json = Record<string, unknown>
const num = (v: unknown) => (v == null || v === '' ? null : Number(v))
const str = (v: unknown) => (v == null ? null : String(v))

export const PAGE_SIZE = 50
export const DETAIL_BATCH = 50
const DETAIL_FIELDS = [
  'buyer_user_id', 'buyer_username', 'estimated_shipping_fee', 'recipient_address', 'actual_shipping_fee', 'item_list',
  'pay_time', 'total_amount', 'shipping_carrier', 'payment_method', 'package_list',
].join(',')
/** Statuses where a tracking number can exist (read for the list rows). */
const HAS_TRACKING = new Set(['PROCESSED', 'RETRY_SHIP', 'SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED', 'TO_RETURN'])

export interface ShopeeItem { name: string; variation: string | null; sku: string | null; qty: number; price: number | null }
export interface ShopeeOrderRow {
  order_sn: string
  status: string
  create_time: number | null
  buyer_username: string | null
  items: ShopeeItem[]
  total: number | null
  currency: string | null
  tracking_no: string | null
}
export interface TrackingEvent { time: number | null; description: string; status: string | null }
export interface ShopeeOrderDetail extends ShopeeOrderRow {
  pay_time: number | null
  payment_method: string | null
  shipping_carrier: string | null
  shipping_fee: number | null
  items_subtotal: number | null
  status_history: { status: string; time: number | null }[]
  recipient: { name: string | null; phone: string | null; address: string | null; masked: boolean }
  tracking_events: TrackingEvent[]
  logistics_status: string | null
  tracking_error: string | null
}

// ── List cursor: the tab's statuses are read one after another ──────────────────────────────
interface Cur { s: number; c: string }
export const encodeCursor = (c: Cur) => Buffer.from(JSON.stringify(c)).toString('base64url')
export function decodeCursor(raw: string | null | undefined): Cur {
  if (!raw) return { s: 0, c: '' }
  try {
    const p = JSON.parse(Buffer.from(raw, 'base64url').toString()) as Cur
    return { s: Math.max(0, Math.floor(Number(p.s)) || 0), c: typeof p.c === 'string' ? p.c : '' }
  } catch { return { s: 0, c: '' } }
}

function itemsOf(o: Json): ShopeeItem[] {
  const list = Array.isArray(o.item_list) ? (o.item_list as Json[]) : []
  return list.map((i) => ({
    name: String(i.item_name ?? 'Item'),
    variation: str(i.model_name) || null,
    sku: str(i.model_sku) || str(i.item_sku) || null,
    qty: Number(i.model_quantity_purchased ?? i.quantity ?? 1) || 1,
    price: num(i.model_discounted_price ?? i.model_original_price),
  }))
}

function rowOf(o: Json): ShopeeOrderRow {
  return {
    order_sn: String(o.order_sn),
    status: String(o.order_status ?? ''),
    create_time: num(o.create_time),
    buyer_username: str(o.buyer_username),
    items: itemsOf(o),
    total: num(o.total_amount),
    currency: str(o.currency),
    tracking_no: null,
  }
}

/** get_order_detail in batches of ≤50 SNs; keeps the order of `sns`. */
export async function orderDetails(client: ShopeeClient, sns: string[]): Promise<Json[]> {
  const out = new Map<string, Json>()
  for (let i = 0; i < sns.length; i += DETAIL_BATCH) {
    const batch = sns.slice(i, i + DETAIL_BATCH)
    const b = await client.shopGet(PATHS.orderDetail, { order_sn_list: batch.join(','), response_optional_fields: DETAIL_FIELDS })
    const list = ((b.response as Json | undefined)?.order_list ?? []) as Json[]
    for (const o of list) out.set(String(o.order_sn), o)
  }
  return sns.map((sn) => out.get(sn)).filter((o): o is Json => !!o)
}

async function trackingNumber(client: ShopeeClient, sn: string): Promise<string | null> {
  const b = await client.shopGet(PATHS.trackingNumber, { order_sn: sn })
  const r = (b.response ?? {}) as Json
  return str(r.tracking_number) || null
}

/** Small pool so a page of 50 shipped orders does not fire 50 calls at once. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]) }
  }))
  return out
}

export interface ListResult {
  rows: ShopeeOrderRow[]
  nextCursor: string | null
  window: { from: number; to: number; step: number; anchor: number }
}

/** One page of the list: get_order_list (create_time, ≤15 days), then detail, then tracking numbers. */
export async function listOrders(client: ShopeeClient, opts: { tab: ShopeeTab; step: number; anchor: number; cursor?: string | null }): Promise<ListResult> {
  const w = windowFor(opts.step, opts.anchor)
  const statuses = TABS.find((t) => t.key === opts.tab)?.statuses ?? []
  let cur = decodeCursor(opts.cursor)
  let list: Json[] = []
  let nextCursor: string | null = null
  // A tab with several statuses reads them one after another; an empty status moves on to the next
  // one in the same request, so the page never says "no orders" while another status has some.
  for (;;) {
    const params: Record<string, string | number> = {
      time_range_field: 'create_time', time_from: w.from, time_to: w.to, page_size: PAGE_SIZE,
      cursor: cur.c, response_optional_fields: 'order_status',
    }
    if (statuses.length) {
      if (cur.s >= statuses.length) return { rows: [], nextCursor: null, window: { ...w, anchor: opts.anchor } }
      params.order_status = statuses[cur.s]
    }
    const b = await client.shopGet(PATHS.orderList, params)
    const r = (b.response ?? {}) as Json
    list = (Array.isArray(r.order_list) ? r.order_list : []) as Json[]
    nextCursor = null
    if (r.more && r.next_cursor) nextCursor = encodeCursor({ s: cur.s, c: String(r.next_cursor) })
    else if (statuses.length && cur.s + 1 < statuses.length) nextCursor = encodeCursor({ s: cur.s + 1, c: '' })
    if (list.length || !nextCursor || r.more) break
    cur = decodeCursor(nextCursor)
  }

  const sns = list.map((o) => String(o.order_sn))
  const details = sns.length ? await orderDetails(client, sns) : []
  const rows = details.map(rowOf)
  await pool(rows.filter((x) => HAS_TRACKING.has(x.status)), 5, async (row) => {
    row.tracking_no = await trackingNumber(client, row.order_sn).catch(() => null)
  })
  console.info(`[shopee] list ${opts.tab} step ${w.step}: ${rows.length} orders`)
  return { rows, nextCursor, window: { ...w, anchor: opts.anchor } }
}

/** One order by SN as a list row (the search box). */
export async function findOrder(client: ShopeeClient, sn: string): Promise<ShopeeOrderRow> {
  const [o] = await orderDetails(client, [sn.trim().toUpperCase()])
  if (!o) throw new ShopeeError('not_found', `No Shopee order ${sn.trim().toUpperCase()}`)
  const row = rowOf(o)
  if (HAS_TRACKING.has(row.status)) row.tracking_no = await trackingNumber(client, row.order_sn).catch(() => null)
  return row
}

/** Everything for the order page: detail + tracking number + tracking events (newest first). */
export async function orderPage(client: ShopeeClient, snRaw: string): Promise<ShopeeOrderDetail> {
  const sn = snRaw.trim().toUpperCase()
  const [o] = await orderDetails(client, [sn])
  if (!o) throw new ShopeeError('not_found', `No Shopee order ${sn}`)
  const row = rowOf(o)
  const addr = (o.recipient_address ?? {}) as Json
  const name = str(addr.name)
  const phone = str(addr.phone)
  const address = str(addr.full_address) || [addr.town, addr.district, addr.city, addr.state, addr.zipcode].filter(Boolean).join(', ') || null
  const pkgs = (Array.isArray(o.package_list) ? o.package_list : []) as Json[]
  const historyRaw = (o.status_history ?? o.order_status_history) as Json[] | undefined
  const detail: ShopeeOrderDetail = {
    ...row,
    pay_time: num(o.pay_time) || null,
    payment_method: str(o.payment_method) || null,
    shipping_carrier: str(o.shipping_carrier) || str(pkgs[0]?.shipping_carrier) || null,
    shipping_fee: num(o.actual_shipping_fee) ?? num(o.estimated_shipping_fee),
    items_subtotal: row.items.length && row.items.every((i) => i.price != null) ? Math.round(row.items.reduce((s, i) => s + (i.price ?? 0) * i.qty, 0) * 100) / 100 : null,
    status_history: Array.isArray(historyRaw) ? historyRaw.map((h) => ({ status: String(h.status ?? h.order_status ?? ''), time: num(h.update_time ?? h.time) })).sort((a, b) => (b.time ?? 0) - (a.time ?? 0)) : [],
    recipient: { name, phone, address, masked: isMasked(name, phone, address) },
    tracking_events: [],
    logistics_status: str(pkgs[0]?.logistics_status) || null,
    tracking_error: null,
  }
  if (HAS_TRACKING.has(row.status)) {
    try {
      detail.tracking_no = await trackingNumber(client, sn)
      const t = await client.shopGet(PATHS.trackingInfo, { order_sn: sn })
      const tr = (t.response ?? {}) as Json
      detail.logistics_status = str(tr.logistics_status) || detail.logistics_status
      const evs = (Array.isArray(tr.tracking_info) ? tr.tracking_info : []) as Json[]
      detail.tracking_events = evs
        .map((e) => ({ time: num(e.update_time), description: String(e.description ?? ''), status: str(e.logistics_status) }))
        .sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
    } catch (e) {
      if (e instanceof ShopeeError && (e.kind === 'disconnected' || e.kind === 'busy')) throw e
      detail.tracking_error = 'Shopee did not return tracking for this order yet.'
    }
  }
  console.info(`[shopee] order ${sn}: ${detail.tracking_events.length} tracking events`)
  return detail
}
