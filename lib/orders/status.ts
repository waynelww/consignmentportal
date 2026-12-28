// getOrderStatus: the ONE shared answer to "where is my order?". The tracker pages use it, the
// admin route /api/orders/status wraps it, and the customer service AI will use it later.
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { normalizePhone } from '@/lib/gang/phone'
import { flexshipTrackingUrl, jtTrackingUrl } from '@/lib/flexship/config'
import { customerLine, customerPlace, teamLine } from './lines'
import {
  checkinDue, computeStage, courierFor, deliveryDue, dueForStage, flexshipStartedPicking, fulfilledNotShipped, HAND_LABELS, handKind, labelDue, pickupDue, scanDue, sentByHand,
} from './stages'
import { loadTargets } from './targets'
import { isMarketplace } from './types'
import { fmtDuration, nextBatch } from './time'
import {
  CASE_TYPE_LABELS, OPEN_CASE_STATUSES, STAGE_LABELS,
  type CaseRow, type EventRow, type OrderRow, type Stage, type Targets,
} from './types'

export type OrderStatusQuery = { orderName: string } | { phone: string } | { email: string }

/** The order page's progress step a late item belongs to (null: none, e.g. a check-in). */
export type LateStep = 'packed' | 'shipped' | 'delivered'

export interface LateItem {
  what: string
  step: LateStep | null
  due_at: string
  late_ms: number
  late_text: string
}

export interface OrderStatus {
  order_name: string
  channel: string
  /** TikTok / Shopee order number (null for web orders). */
  marketplace_order_id: string | null
  /** The platform's ship-by time (TikTok / Shopee), or null. */
  ship_by_at: string | null
  stage: Stage
  stage_label: string
  placed_at: string | null
  paid_at: string | null
  region: 'peninsula' | 'east' | null
  is_test: boolean
  customer: { name: string | null; email: string | null; phone: string | null; ship_state: string | null }
  timeline: { at: string; source: string; kind: string; place: string | null; raw_label: string | null }[]
  late: LateItem[]
  open_cases: { case_no: string; type: string; type_label: string; status: string; opened_at: string; summary: string; promised_update_at: string | null }[]
  tracking_no: string | null
  courier: string | null
  /** Done by hand, not by Flexship's own pull of the Shopify order (see handKind). */
  sent_by_hand: boolean
  /** "Sent by hand (Office)" (GDEX, MY… number) or "Placed by hand in Flexship"; null when not by hand. */
  hand_label: string | null
  tracking_link: string | null
  flexship_link: string | null
  flexship_status: string | null
  expected_ship_batch: string | null
  expected_delivery_day: string | null
  due_at: string | null
  can_change_address: boolean
  team_line: string
  customer_line: string
  /** Facts for the "Message customer" text (lib/orders/customer-message.ts). */
  delivered_at: string | null
  /** When Shopify marked it fulfilled (the "sent on" day for hand orders with no tracking). */
  sent_at: string | null
  /** Label made (Flexship label / Delivery Order, or the Shopify fulfillment with a tracking number). */
  label_at: string | null
  /** First courier pickup / scan: the courier has the parcel. */
  picked_up_at: string | null
  /** The last scan place made safe for customers (a town name), or null. */
  customer_place: string | null
  /** Past the expected delivery day and not delivered. */
  delivery_late: boolean
  /** The next 2pm/6pm batch after now (never Sunday): the firm time for the next update. */
  next_update_at: string | null
}

/** Pure: everything the status needs is passed in. */
export function buildOrderStatus(o: OrderRow, events: EventRow[], cases: CaseRow[], t: Targets, now: Date): OrderStatus {
  const stage = computeStage(o, now, t)
  const n = now.getTime()
  const late: LateItem[] = []
  const push = (what: string, step: LateStep | null, due: Date | null) => {
    if (due && n > due.getTime()) late.push({ what, step, due_at: due.toISOString(), late_ms: n - due.getTime(), late_text: fmtDuration(n - due.getTime()) })
  }
  const hasLabel = !!(o.label_at || o.tracking_no)
  if (stage !== 'cancelled' && stage !== 'done') {
    // Each item names its progress step, so the page's red "due" and this list (and the open
    // problems, which use the same due times) always agree.
    if (!hasLabel && !o.delivered_at) push('Label', 'packed', labelDue(o, t))
    // Same rule and time as the "Fulfilled in Shopify but not shipped; label was due …" problem.
    if (hasLabel && fulfilledNotShipped(o)) push('Label', 'shipped', labelDue(o, t))
    const who = isMarketplace(o.channel) ? 'Courier' : 'J&T'
    if (hasLabel && !o.picked_up_at && !o.delivered_at) push(`${who} pickup`, 'shipped', pickupDue(o, t))
    if (o.picked_up_at && !o.delivered_at) push(`Next ${who} scan`, 'delivered', scanDue(o, t))
    if (!o.delivered_at) push('Delivery', 'delivered', deliveryDue(o, t))
    if (stage === 'check_in_due') push('Check-in', null, checkinDue(o, t))
  }

  const shipBatch = !o.picked_up_at && !o.delivered_at && stage !== 'cancelled'
    ? nextBatch(new Date(Math.max(n, new Date(o.label_at ?? o.paid_at ?? now).getTime())), t.dispatchBatches)
    : null
  const dDue = deliveryDue(o, t)
  const due = dueForStage(o, stage, t)

  const canChangeAddress = stage !== 'cancelled' && !hasLabel && !o.picked_up_at && !o.delivered_at && !flexshipStartedPicking(o.flexship_status)
  const trackingNo = o.tracking_no ?? o.shopify_tracking_no

  return {
    order_name: o.order_name,
    channel: o.channel,
    marketplace_order_id: o.marketplace_order_id ?? null,
    ship_by_at: o.ship_by_at ?? null,
    stage,
    stage_label: STAGE_LABELS[stage],
    placed_at: o.placed_at,
    paid_at: o.paid_at,
    region: o.region,
    is_test: o.is_test,
    customer: { name: o.customer_name, email: o.email, phone: o.phone, ship_state: o.ship_state },
    timeline: [...events]
      .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
      .map((e) => ({ at: e.at, source: e.source, kind: e.kind, place: e.place, raw_label: e.raw_label })),
    late,
    open_cases: cases
      .filter((c) => OPEN_CASE_STATUSES.includes(c.status))
      .map((c) => ({
        case_no: c.case_no, type: c.type, type_label: CASE_TYPE_LABELS[c.type] ?? c.type, status: c.status,
        opened_at: c.opened_at, summary: c.summary, promised_update_at: c.promised_update_at,
      })),
    tracking_no: trackingNo,
    courier: courierFor(trackingNo) === 'GDEX' ? 'GDEX' : o.courier ?? (trackingNo ? 'J&T' : null),
    sent_by_hand: sentByHand(o),
    hand_label: handKind(o) ? HAND_LABELS[handKind(o)!] : null,
    // The J&T site only knows J&T numbers; the Flexship parcel page shows GDEX parcels too.
    // TikTok / Shopee parcels can go by other couriers (SPX…): the J&T link only for J&T-looking numbers.
    tracking_link: trackingNo && courierFor(trackingNo) !== 'GDEX' && (!isMarketplace(o.channel) || /^(\d{10,}|JT)/i.test(trackingNo)) ? jtTrackingUrl(trackingNo) : null,
    flexship_link: trackingNo ? flexshipTrackingUrl(trackingNo) : null,
    flexship_status: o.flexship_status,
    expected_ship_batch: shipBatch ? shipBatch.toISOString() : null,
    expected_delivery_day: dDue && !o.delivered_at && stage !== 'cancelled' ? dDue.toISOString() : null,
    due_at: due ? due.toISOString() : null,
    can_change_address: canChangeAddress,
    team_line: teamLine(o, stage, now, t),
    customer_line: customerLine(o, stage, now, t),
    delivered_at: o.delivered_at,
    sent_at: o.shopify_fulfilled_at,
    label_at: o.label_at,
    picked_up_at: o.picked_up_at,
    customer_place: customerPlace(o.last_scan_place),
    delivery_late: !['cancelled', 'delivered', 'check_in_due', 'done'].includes(stage) && !o.delivered_at && !!dDue && n > dDue.getTime(),
    next_update_at: nextBatch(n + 60_000, t.dispatchBatches)?.toISOString() ?? null, // strictly later than now
  }
}

/**
 * Order name as stored from what a person types: "#27804" from "27804" / "#27804" / " 27804 ";
 * "TikTok 5764…" / "Shopee 2512…" from "tiktok 5764…" / "Shopee 2512…" (TikTok / Shopee orders).
 */
export function normaliseOrderName(input: string): string | null {
  const raw = String(input ?? '').trim()
  const m = raw.match(/^(tiktok|shopee)\s*[:#-]?\s*([A-Za-z0-9]{6,30})$/i)
  if (m) return `${m[1].toLowerCase() === 'tiktok' ? 'TikTok' : 'Shopee'} ${m[2].toUpperCase()}`
  const digits = raw.replace(/^#/, '')
  if (!/^[A-Za-z0-9-]{1,20}$/.test(digits)) return null
  return `#${digits}`
}

/** A bare TikTok / Shopee order number (10+ characters, never a Shopify "#" number). */
export const looksLikeMarketplaceId = (input: string) => /^[A-Za-z0-9]{10,30}$/.test(String(input ?? '').trim())

/** The stored order name for what a person typed (a bare TikTok / Shopee number is looked up). */
export async function resolveOrderName(db: SupabaseClient, input: string): Promise<string | null> {
  const raw = String(input ?? '').trim()
  if (looksLikeMarketplaceId(raw)) {
    const { data } = await db.from('order_tracking').select('order_name').eq('marketplace_order_id', raw.toUpperCase()).limit(1)
    const hit = ((data ?? []) as { order_name: string }[])[0]
    if (hit) return hit.order_name
    const { data: exact } = await db.from('order_tracking').select('order_name').eq('marketplace_order_id', raw).limit(1)
    const hit2 = ((exact ?? []) as { order_name: string }[])[0]
    if (hit2) return hit2.order_name
  }
  return normaliseOrderName(raw)
}

/**
 * Status for every order matching the order number, the phone (normalised) or the email
 * (case-insensitive). Newest first, at most 20.
 */
export async function getOrderStatus(
  query: OrderStatusQuery,
  opts: { db?: SupabaseClient; now?: Date; targets?: Targets } = {},
): Promise<{ orders: OrderStatus[]; error?: string }> {
  const db = opts.db ?? createAdminClient()
  const now = opts.now ?? new Date()
  let q = db.from('order_tracking').select('*').order('paid_at', { ascending: false, nullsFirst: false }).limit(20)
  if ('orderName' in query) {
    const name = await resolveOrderName(db, query.orderName)
    if (!name) return { orders: [], error: 'Order number not recognised' }
    q = q.eq('order_name', name)
  } else if ('phone' in query) {
    const phone = normalizePhone(query.phone)
    if (!phone) return { orders: [], error: 'Phone number not recognised' }
    q = q.eq('phone', phone)
  } else {
    const email = String(query.email ?? '').trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return { orders: [], error: 'Email not recognised' }
    q = q.ilike('email', email.replace(/[%_\\]/g, (c) => `\\${c}`))
  }
  const { data: orders, error } = await q
  if (error) return { orders: [], error: error.message }
  if (!orders?.length) return { orders: [] }

  const ids = orders.map((o) => o.id as string)
  const [{ data: events }, { data: cases }, targets] = await Promise.all([
    db.from('order_tracking_events').select('*').in('order_tracking_id', ids),
    db.from('cases').select('*').in('order_tracking_id', ids),
    opts.targets ? Promise.resolve(opts.targets) : loadTargets(db),
  ])
  return {
    orders: (orders as OrderRow[]).map((o) =>
      buildOrderStatus(
        o,
        ((events ?? []) as EventRow[]).filter((e) => e.order_tracking_id === o.id),
        ((cases ?? []) as CaseRow[]).filter((c) => c.order_tracking_id === o.id),
        targets,
        now,
      ),
    ),
  }
}

