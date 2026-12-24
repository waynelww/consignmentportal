// Read TikTok Shop orders live (never stored in our database). Read-only calls only.
import { PATHS, trackingPath, type TikTokClient } from './client'
import { TikTokError } from './errors'
import { HAS_TRACKING, TABS, isMasked, windowFor, type TikTokTab } from './status'

type Json = Record<string, unknown>
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const str = (v: unknown) => (v == null || v === '' ? null : String(v))

export const PAGE_SIZE = 50
export const DETAIL_BATCH = 50

export interface TikTokItem { name: string; variation: string | null; sku: string | null; qty: number; price: number | null }
export interface TikTokOrderRow {
  order_id: string
  status: string
  create_time: number | null
  buyer_name: string | null
  items: TikTokItem[]
  total: number | null
  currency: string | null
  tracking_no: string | null
}
export interface TrackingEvent { time: number | null; description: string }
export interface TikTokOrderDetail extends TikTokOrderRow {
  update_time: number | null
  paid_time: number | null
  payment_method: string | null
  payment_status: string
  is_cod: boolean
  items_subtotal: number | null
  shipping_fee: number | null
  discount: number | null
  shipping_provider: string | null
  delivery_option: string | null
  buyer_message: string | null
  cancel_reason: string | null
  recipient: { name: string | null; phone: string | null; address: string | null; masked: boolean }
  tracking_events: TrackingEvent[]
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

/** TikTok gives one line item per unit (no quantity field): group by SKU and count. */
export function itemsOf(o: Json): TikTokItem[] {
  const list = (Array.isArray(o.line_items) ? o.line_items : []) as Json[]
  const out = new Map<string, TikTokItem>()
  for (const li of list) {
    const key = String(li.sku_id ?? `${li.product_name}|${li.sku_name}`)
    const had = out.get(key)
    if (had) { had.qty++; continue }
    out.set(key, {
      name: String(li.product_name ?? 'Item'),
      variation: str(li.sku_name),
      sku: str(li.seller_sku),
      qty: 1,
      price: num(li.sale_price),
    })
  }
  return [...out.values()]
}

function trackingOf(o: Json): string | null {
  const lis = (Array.isArray(o.line_items) ? o.line_items : []) as Json[]
  return str(o.tracking_number) || str(lis.find((l) => l.tracking_number)?.tracking_number) || null
}

export function rowOf(o: Json): TikTokOrderRow {
  const pay = (o.payment ?? {}) as Json
  const addr = (o.recipient_address ?? {}) as Json
  return {
    order_id: String(o.id),
    status: String(o.status ?? ''),
    create_time: num(o.create_time),
    buyer_name: str(addr.name),
    items: itemsOf(o),
    total: num(pay.total_amount),
    currency: str(pay.currency),
    tracking_no: trackingOf(o),
  }
}

export function paymentStatus(o: Json): string {
  const status = String(o.status ?? '')
  const paid = num(o.paid_time)
  if (status === 'UNPAID') return 'Unpaid'
  if (o.is_cod) return paid ? 'Paid (cash on delivery)' : 'Cash on delivery — not collected yet'
  if (paid) return 'Paid'
  if (status === 'CANCELLED') return 'Not paid (cancelled)'
  return 'Not paid'
}

/** Get Order Detail in batches of ≤50 ids; keeps the order of `ids`. */
export async function orderDetails(client: TikTokClient, ids: string[]): Promise<Json[]> {
  const out = new Map<string, Json>()
  for (let i = 0; i < ids.length; i += DETAIL_BATCH) {
    const d = await client.shopCall('GET', PATHS.orderDetail, { ids: ids.slice(i, i + DETAIL_BATCH).join(',') })
    for (const o of (Array.isArray(d.orders) ? d.orders : []) as Json[]) out.set(String(o.id), o)
  }
  return ids.map((id) => out.get(id)).filter((o): o is Json => !!o)
}

export interface ListResult {
  rows: TikTokOrderRow[]
  nextCursor: string | null
  window: { from: number; to: number; step: number; anchor: number }
}

/** One page of the list: Search Orders (create_time, newest first, 15-day window). Rows come straight from the search. */
export async function listOrders(client: TikTokClient, opts: { tab: TikTokTab; step: number; anchor: number; cursor?: string | null }): Promise<ListResult> {
  const w = windowFor(opts.step, opts.anchor)
  const statuses = TABS.find((t) => t.key === opts.tab)?.statuses ?? []
  let cur = decodeCursor(opts.cursor)
  let list: Json[] = []
  let nextCursor: string | null = null
  // A tab with several statuses reads them one after another; an empty status moves on to the next
  // one in the same request, so the page never says "no orders" while another status has some.
  for (;;) {
    const params: Record<string, string> = { page_size: String(PAGE_SIZE), sort_field: 'create_time', sort_order: 'DESC' }
    if (cur.c) params.page_token = cur.c
    const body: Json = { create_time_ge: w.from, create_time_lt: w.to + 1 }
    if (statuses.length) {
      if (cur.s >= statuses.length) return { rows: [], nextCursor: null, window: { ...w, anchor: opts.anchor } }
      body.order_status = statuses[cur.s]
    }
    const d = await client.shopCall('POST', PATHS.orderSearch, params, body)
    list = (Array.isArray(d.orders) ? d.orders : []) as Json[]
    const token = str(d.next_page_token)
    nextCursor = null
    if (token && list.length) nextCursor = encodeCursor({ s: cur.s, c: token })
    else if (statuses.length && cur.s + 1 < statuses.length) nextCursor = encodeCursor({ s: cur.s + 1, c: '' })
    if (list.length || !nextCursor) break
    cur = decodeCursor(nextCursor)
  }
  const rows = list.map(rowOf)
  console.info(`[tiktok] list ${opts.tab} step ${w.step}: ${rows.length} orders`)
  return { rows, nextCursor, window: { ...w, anchor: opts.anchor } }
}

/** One order by id as a list row (the search box). */
export async function findOrder(client: TikTokClient, id: string): Promise<TikTokOrderRow> {
  const [o] = await orderDetails(client, [id.trim()])
  if (!o) throw new TikTokError('not_found', `No TikTok order ${id.trim()}`)
  return rowOf(o)
}

/** Everything for the order page: detail + tracking events (newest first). */
export async function orderPage(client: TikTokClient, idRaw: string): Promise<TikTokOrderDetail> {
  const id = idRaw.trim()
  const [o] = await orderDetails(client, [id])
  if (!o) throw new TikTokError('not_found', `No TikTok order ${id}`)
  const row = rowOf(o)
  const pay = (o.payment ?? {}) as Json
  const addr = (o.recipient_address ?? {}) as Json
  const lis = (Array.isArray(o.line_items) ? o.line_items : []) as Json[]
  const name = str(addr.name)
  const phone = str(addr.phone_number)
  const address = str(addr.full_address) || [addr.address_detail, addr.postal_code].filter(Boolean).join(', ') || null
  const sellerDisc = num(pay.seller_discount) ?? 0
  const platformDisc = num(pay.platform_discount) ?? 0
  const detail: TikTokOrderDetail = {
    ...row,
    update_time: num(o.update_time),
    paid_time: num(o.paid_time) || null,
    payment_method: str(o.payment_method_name),
    payment_status: paymentStatus(o),
    is_cod: !!o.is_cod,
    items_subtotal: num(pay.sub_total) ?? num(pay.original_total_product_price),
    shipping_fee: num(pay.shipping_fee),
    discount: sellerDisc + platformDisc > 0 ? Math.round((sellerDisc + platformDisc) * 100) / 100 : null,
    shipping_provider: str(o.shipping_provider) || str(lis.find((l) => l.shipping_provider_name)?.shipping_provider_name),
    delivery_option: str(o.delivery_option_name),
    buyer_message: str(o.buyer_message),
    cancel_reason: str(o.cancel_reason),
    recipient: { name, phone, address, masked: isMasked(name, phone, address) },
    tracking_events: [],
    tracking_error: null,
  }
  if (HAS_TRACKING.has(row.status)) {
    try {
      const t = await client.shopCall('GET', trackingPath(id))
      const evs = (Array.isArray(t.tracking) ? t.tracking : []) as Json[]
      detail.tracking_events = evs
        .map((e) => ({ time: num(e.update_time_millis) != null ? Math.floor(Number(e.update_time_millis) / 1000) : null, description: String(e.description ?? '') }))
        .sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
      if (!detail.tracking_events.length) detail.tracking_error = 'TikTok has no tracking updates for this order yet.'
    } catch (e) {
      if (e instanceof TikTokError && (e.kind === 'disconnected' || e.kind === 'busy')) throw e
      detail.tracking_error = 'TikTok did not return tracking for this order yet.'
    }
  }
  console.info(`[tiktok] order ${id}: ${detail.tracking_events.length} tracking events`)
  return detail
}
