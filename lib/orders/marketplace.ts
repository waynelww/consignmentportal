// TikTok Shop and Shopee orders for the order tracker: READ-ONLY. Uses only calls already on the
// TikTok / Shopee allow-lists (TikTok: orders/search, orders?ids=, fulfillment tracking; Shopee:
// get_order_list, get_order_detail, get_tracking_number, get_tracking_info). Nothing ships,
// cancels, chats or changes stock. Only what the tracker needs is kept: order id, placed/paid
// time, ship-by time, SKU × qty, the buyer name as the platform shows it (often masked) and the
// state. No phone or address is kept or logged.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Scan } from '@/lib/flexship/parse'
import { TikTokClient, PATHS as TT_PATHS, trackingPath as ttTrackingPath } from '@/lib/tiktok/client'
import { tiktokConfig } from '@/lib/tiktok/env'
import { hrSecretsTikTokStore } from '@/lib/tiktok/token'
import { tiktokClientFor } from '@/lib/tiktok/server'
import { itemsOf as ttItemsOf } from '@/lib/tiktok/orders'
import { ShopeeClient, PATHS as SP_PATHS } from '@/lib/shopee/client'
import { shopeeConfig } from '@/lib/shopee/env'
import { hrSecretsShopeeStore } from '@/lib/shopee/store'
import { shopeeClientFor } from '@/lib/shopee/server'
import type { EventKind } from './types'

export type MarketChannel = 'tiktok' | 'shopee'
export const MARKET_CHANNELS: MarketChannel[] = ['tiktok', 'shopee']
export const MARKET_LABEL: Record<MarketChannel, string> = { tiktok: 'TikTok', shopee: 'Shopee' }

/** The order's name in the tracker: "TikTok 5764…" / "Shopee 2512…". */
export const marketOrderName = (c: MarketChannel, id: string) => `${MARKET_LABEL[c]} ${id}`
/** On the 'placed' event's raw_label: "TikTok SKUs: …" / "Shopee SKUs: …". */
export const marketSkusPrefix = (c: MarketChannel) => `${MARKET_LABEL[c]} SKUs: `
/** The read checkpoint in hr_secrets (service role only). */
export const marketCursorKey = (c: MarketChannel) => `order_tracker_${c}_cursor`

/**
 * Read checkpoint (hr_secrets, service role only). First run: backfill orders CREATED in the last
 * 30 days, one ≤15-day window at a time; then incremental by UPDATE time. `cursor` is the page
 * token inside the current window, so a stopped run resumes on the same page.
 */
export interface MarketCheckpoint { phase: 'backfill' | 'update'; from: number; end?: number; cursor: string | null }

export function parseCheckpoint(raw: string | null | undefined): MarketCheckpoint | null {
  try {
    const j = JSON.parse(raw ?? '') as MarketCheckpoint
    if ((j.phase === 'backfill' || j.phase === 'update') && Number.isFinite(j.from)) return { phase: j.phase, from: j.from, end: j.end, cursor: j.cursor ?? null }
  } catch { /* fresh start */ }
  return null
}

/** Channels whose checkpoint is still in phase 'backfill' (quiet: no case, alert or chase). */
export async function backfillingChannels(db: SupabaseClient): Promise<Set<MarketChannel>> {
  const { data } = await db.from('hr_secrets').select('key, value').in('key', MARKET_CHANNELS.map(marketCursorKey))
  const out = new Set<MarketChannel>()
  for (const r of (data ?? []) as { key: string; value: string | null }[]) {
    const c = MARKET_CHANNELS.find((x) => marketCursorKey(x) === r.key)
    if (c && parseCheckpoint(r.value)?.phase === 'backfill') out.add(c)
  }
  return out
}

/**
 * The platform's own order status as the tracker's scans, with no tracking read: TikTok
 * IN_TRANSIT / Shopee SHIPPED, TO_CONFIRM_RECEIVE → picked up; TikTok DELIVERED, COMPLETED /
 * Shopee COMPLETED → delivered (at the order's update time). Empty when the row already shows it.
 */
export function statusScans(o: Pick<MarketOrder, 'shipped' | 'delivered' | 'updatedAt' | 'channel'>, row: { picked_up_at?: string | null; delivered_at?: string | null }): Scan[] {
  if (row.delivered_at) return []
  if (o.delivered || (o.shipped && !row.picked_up_at)) return platformScans(o, [])
  return []
}

export const MARKET_BACKFILL_DAYS = 30
/** Both platforms take at most 15 days per list window. */
export const MARKET_WINDOW_S = 15 * 86400

export interface MarketItem { sku: string; qty: number }
export interface MarketOrder {
  channel: MarketChannel
  id: string
  status: string
  placedAt: string
  paidAt: string | null
  /** unix seconds (the incremental read moves on by this) */
  updatedAt: number
  shipByAt: string | null
  buyerName: string | null
  state: string | null
  items: MarketItem[]
  trackingNo: string | null
  courier: string | null
  paid: boolean
  cancelled: boolean
  /** The platform says the parcel left (in transit / shipped). */
  shipped: boolean
  /** The platform says delivered (or completed). */
  delivered: boolean
}

export interface MarketTrackingEvent { at: string; description: string; status: string | null }

export interface MarketReader {
  channel: MarketChannel
  /** Orders created (backfill) or updated (incremental) in [from, to) — unix seconds, window ≤ 15 days. */
  list(field: 'create' | 'update', from: number, to: number, cursor: string | null): Promise<{ orders: MarketOrder[]; next: string | null }>
  /**
   * Orders by id (re-read of open orders). `haveTracking`: ids whose tracking number the tracker
   * already holds; a reader that needs one extra call per order for it (Shopee) skips those.
   */
  get(ids: string[], opts?: { haveTracking?: ReadonlySet<string> }): Promise<MarketOrder[]>
  /** The platform's own tracking events for one order (any order). */
  tracking(id: string): Promise<MarketTrackingEvent[]>
}

type Json = Record<string, unknown>
const str = (v: unknown) => (v == null || v === '' ? null : String(v))
const num = (v: unknown) => (v == null || v === '' ? null : Number(v) || null)
const iso = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString() : null)

/** "PKOLO MEE ×1, KB-8B ×2" (the item name when there is no SKU). */
/** Same SKU on several lines → one line with the quantities added (first-seen order kept). */
export function mergeItems(items: MarketItem[]): MarketItem[] {
  const out = new Map<string, MarketItem>()
  for (const i of items) {
    const had = out.get(i.sku)
    if (had) had.qty += i.qty
    else out.set(i.sku, { ...i })
  }
  return [...out.values()]
}

export function fmtMarketSkus(items: MarketItem[]): string | null {
  return items.length ? items.map((i) => `${i.sku} ×${i.qty}`).join(', ') : null
}

// ── TikTok ──────────────────────────────────────────────────────────────────────────────────

const TT_PAID_NOT = new Set(['UNPAID'])
const TT_SHIPPED = new Set(['IN_TRANSIT', 'DELIVERED', 'COMPLETED'])
const TT_DELIVERED = new Set(['DELIVERED', 'COMPLETED'])

/** The state from TikTok's district_info (address level "State" / L1), when given. */
function ttState(addr: Json): string | null {
  const d = (Array.isArray(addr.district_info) ? addr.district_info : []) as Json[]
  const s = d.find((x) => /state|province/i.test(String(x.address_level_name ?? ''))) ?? d.find((x) => String(x.address_level ?? '') === 'L1')
  return str(s?.address_name)
}

export function tiktokOrderOf(o: Json): MarketOrder {
  const status = String(o.status ?? '')
  const addr = (o.recipient_address ?? {}) as Json
  const lis = (Array.isArray(o.line_items) ? o.line_items : []) as Json[]
  const items = mergeItems(ttItemsOf(o).map((i) => ({ sku: i.sku || i.name, qty: i.qty })))
  const created = num(o.create_time)
  const paid = num(o.paid_time)
  return {
    channel: 'tiktok',
    id: String(o.id),
    status,
    placedAt: iso(created) ?? new Date().toISOString(),
    paidAt: iso(paid) ?? (TT_PAID_NOT.has(status) || status === 'CANCELLED' ? null : iso(created)),
    updatedAt: num(o.update_time) ?? created ?? 0,
    shipByAt: iso(num(o.rts_sla_time) ?? num(o.shipping_due_time)),
    buyerName: str(addr.name),
    state: ttState(addr),
    items,
    trackingNo: str(o.tracking_number) || str(lis.find((l) => l.tracking_number)?.tracking_number),
    courier: str(o.shipping_provider) || str(lis.find((l) => l.shipping_provider_name)?.shipping_provider_name),
    // ON_HOLD = paid, in TikTok's short cancel window. Cash on delivery has no paid time.
    paid: !TT_PAID_NOT.has(status) && status !== 'CANCELLED',
    cancelled: status === 'CANCELLED',
    shipped: TT_SHIPPED.has(status),
    delivered: TT_DELIVERED.has(status),
  }
}

export function tiktokReader(client: TikTokClient): MarketReader {
  return {
    channel: 'tiktok',
    async list(field, from, to, cursor) {
      const params: Record<string, string> = { page_size: '50', sort_field: field === 'create' ? 'create_time' : 'update_time', sort_order: 'ASC' }
      if (cursor) params.page_token = cursor
      const body: Json = field === 'create' ? { create_time_ge: from, create_time_lt: to } : { update_time_ge: from, update_time_lt: to }
      const d = await client.shopCall('POST', TT_PATHS.orderSearch, params, body)
      const list = (Array.isArray(d.orders) ? d.orders : []) as Json[]
      const token = str(d.next_page_token)
      return { orders: list.map(tiktokOrderOf), next: token && list.length ? token : null }
    },
    async get(ids) {
      const out: MarketOrder[] = []
      for (let i = 0; i < ids.length; i += 50) {
        const d = await client.shopCall('GET', TT_PATHS.orderDetail, { ids: ids.slice(i, i + 50).join(',') })
        for (const o of (Array.isArray(d.orders) ? d.orders : []) as Json[]) out.push(tiktokOrderOf(o))
      }
      return out
    },
    async tracking(id) {
      const t = await client.shopCall('GET', ttTrackingPath(id))
      const evs = (Array.isArray(t.tracking) ? t.tracking : []) as Json[]
      return evs
        .map((e) => ({ ms: num(e.update_time_millis), description: String(e.description ?? '') }))
        .filter((e) => e.ms)
        .map((e) => ({ at: new Date(e.ms!).toISOString(), description: e.description, status: null }))
    },
  }
}

// ── Shopee ──────────────────────────────────────────────────────────────────────────────────

const SP_DETAIL_FIELDS = ['buyer_username', 'recipient_address', 'item_list', 'pay_time', 'shipping_carrier', 'package_list', 'ship_by_date'].join(',')
const SP_SHIPPED = new Set(['SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED'])
const SP_HAS_TRACKING = new Set(['PROCESSED', 'RETRY_SHIP', 'SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED', 'TO_RETURN'])

export function shopeeOrderOf(o: Json): MarketOrder {
  const status = String(o.order_status ?? '')
  const addr = (o.recipient_address ?? {}) as Json
  const pkgs = (Array.isArray(o.package_list) ? o.package_list : []) as Json[]
  const list = (Array.isArray(o.item_list) ? o.item_list : []) as Json[]
  const created = num(o.create_time)
  const pay = num(o.pay_time)
  const unpaid = status === 'UNPAID'
  return {
    channel: 'shopee',
    id: String(o.order_sn),
    status,
    placedAt: iso(created) ?? new Date().toISOString(),
    // Cash on delivery has no pay time: it is "to ship" once Shopee releases it (READY_TO_SHIP).
    paidAt: iso(pay) ?? (unpaid || status === 'CANCELLED' ? null : iso(created)),
    updatedAt: num(o.update_time) ?? created ?? 0,
    shipByAt: iso(num(o.ship_by_date)),
    buyerName: str(addr.name) ?? str(o.buyer_username),
    state: str(addr.state),
    items: mergeItems(list.map((i) => ({
      sku: str(i.model_sku) || str(i.item_sku) || String(i.item_name ?? 'Item'),
      qty: Number(i.model_quantity_purchased ?? i.quantity ?? 1) || 1,
    }))),
    trackingNo: null,
    courier: str(o.shipping_carrier) || str(pkgs[0]?.shipping_carrier),
    paid: !unpaid && status !== 'CANCELLED' && status !== 'IN_CANCEL',
    cancelled: status === 'CANCELLED',
    shipped: SP_SHIPPED.has(status),
    delivered: status === 'COMPLETED',
  }
}

export function shopeeReader(client: ShopeeClient): MarketReader {
  const details = async (sns: string[], opts?: { haveTracking?: ReadonlySet<string> }) => {
    const out: MarketOrder[] = []
    for (let i = 0; i < sns.length; i += 50) {
      const b = await client.shopGet(SP_PATHS.orderDetail, { order_sn_list: sns.slice(i, i + 50).join(','), response_optional_fields: SP_DETAIL_FIELDS })
      for (const o of ((b.response as Json | undefined)?.order_list ?? []) as Json[]) out.push(shopeeOrderOf(o))
    }
    // The tracking number (read only for statuses that can have one, and only when the tracker
    // does not hold it yet: one call per order; 93 of them took the whole slice on 28 Dec 2026).
    for (const o of out) {
      if (!SP_HAS_TRACKING.has(o.status) || opts?.haveTracking?.has(o.id)) continue
      try {
        const t = await client.shopGet(SP_PATHS.trackingNumber, { order_sn: o.id })
        o.trackingNo = str(((t.response ?? {}) as Json).tracking_number)
      } catch { /* next run */ }
    }
    return out
  }
  return {
    channel: 'shopee',
    async list(field, from, to, cursor) {
      const b = await client.shopGet(SP_PATHS.orderList, {
        time_range_field: field === 'create' ? 'create_time' : 'update_time', time_from: from, time_to: to - 1,
        page_size: 50, cursor: cursor ?? '', response_optional_fields: 'order_status',
      })
      const r = (b.response ?? {}) as Json
      const sns = ((Array.isArray(r.order_list) ? r.order_list : []) as Json[]).map((o) => String(o.order_sn))
      return { orders: sns.length ? await details(sns) : [], next: r.more && r.next_cursor ? String(r.next_cursor) : null }
    },
    get: details,
    async tracking(id) {
      const t = await client.shopGet(SP_PATHS.trackingInfo, { order_sn: id })
      const evs = (Array.isArray(((t.response ?? {}) as Json).tracking_info) ? ((t.response as Json).tracking_info as Json[]) : [])
      return evs
        .filter((e) => num(e.update_time))
        .map((e) => ({ at: iso(num(e.update_time))!, description: String(e.description ?? ''), status: str(e.logistics_status) }))
    },
  }
}

// ── Platform tracking → the tracker's scans ─────────────────────────────────────────────────

const SP_STATUS_KIND: Record<string, EventKind> = {
  LOGISTICS_PICKUP_DONE: 'picked_up',
  LOGISTICS_DELIVERY_DONE: 'delivered',
  LOGISTICS_DELIVERY_FAILED: 'problem',
  LOGISTICS_LOST: 'problem',
  LOGISTICS_PICKUP_FAILED: 'problem',
  LOGISTICS_INVALID: 'problem',
}

/** Order matters: "delivery failed" is a problem, "out for delivery" is not delivered. */
const KIND_WORDS: [RegExp, EventKind][] = [
  [/fail|unsuccessful|exception|lost|damaged|return(ed|ing)? to sender|reject/i, 'problem'],
  [/out for delivery|on (its|the) way to (you|the recipient|buyer)|with (the )?(courier|rider|driver) for delivery|delivering/i, 'out_for_delivery'],
  [/delivered|delivery (done|success)|received by (the )?(buyer|recipient|customer)|signed (for|by)/i, 'delivered'],
  [/picked up|pick-?up (done|success)|collected|handed (over )?to|dropped off|received by (the )?(courier|carrier|logistics|hub)|parcel received/i, 'picked_up'],
  [/arrived|reached|arrive at/i, 'arrived'],
  [/depart|left the|dispatched|in transit|transit/i, 'departed'],
]

export function kindOfPlatformEvent(e: MarketTrackingEvent): EventKind | null {
  if (e.status && SP_STATUS_KIND[e.status]) return SP_STATUS_KIND[e.status]
  for (const [re, k] of KIND_WORDS) if (re.test(e.description)) return k
  return null
}

/**
 * The platform's tracking as the tracker's scans (oldest first). With no events, the order
 * status stands in: shipped → picked up, delivered/completed → delivered (at the update time).
 */
export function platformScans(o: Pick<MarketOrder, 'shipped' | 'delivered' | 'updatedAt' | 'channel'>, events: MarketTrackingEvent[]): Scan[] {
  const scans: Scan[] = events
    .map((e) => ({ at: e.at, kind: kindOfPlatformEvent(e), label: e.description.slice(0, 300) || (e.status ?? ''), place: null }))
    .sort((a, b) => a.at.localeCompare(b.at))
  if (scans.length) return scans
  const at = iso(o.updatedAt)
  if (!at) return []
  const who = MARKET_LABEL[o.channel]
  if (o.delivered) return [{ at, kind: 'picked_up', label: `${who}: shipped`, place: null }, { at, kind: 'delivered', label: `${who}: delivered`, place: null }]
  if (o.shipped) return [{ at, kind: 'picked_up', label: `${who}: shipped`, place: null }]
  return []
}

/** The platform's own order page (same URLs as the /admin/tiktok and /admin/shopee pages). */
export function sellerOrderLink(channel: string | null | undefined, id: string | null | undefined): { label: string; url: string } | null {
  if (!id) return null
  if (channel === 'tiktok') return { label: 'Open in TikTok Seller Center', url: `${tiktokConfig().sellerUrl}/order/detail?order_no=${encodeURIComponent(id)}` }
  if (channel === 'shopee') return { label: 'Open in Shopee Seller Centre', url: `${shopeeConfig().sellerUrl}/portal/sale/order?search=${encodeURIComponent(id)}` }
  return null
}

// ── Default readers (only when connected) ───────────────────────────────────────────────────

/** The live TikTok reader, or null when TikTok is not set up / not connected / marked disconnected. */
export async function defaultTikTokReader(db: SupabaseClient): Promise<MarketReader | null> {
  const cfg = tiktokConfig()
  if (cfg.missing.length) return null
  const conn = await hrSecretsTikTokStore(db).load().catch(() => null)
  if (!conn || conn.tokens.status === 'disconnected') return null
  return tiktokReader(tiktokClientFor(db, cfg))
}

/** The live Shopee reader, or null when Shopee is not set up / not connected / marked disconnected. */
export async function defaultShopeeReader(db: SupabaseClient): Promise<MarketReader | null> {
  const cfg = shopeeConfig()
  if (cfg.missing.length) return null
  const conn = await hrSecretsShopeeStore(db).load().catch(() => null)
  if (!conn || conn.status === 'disconnected') return null
  return shopeeReader(shopeeClientFor(db, cfg))
}
