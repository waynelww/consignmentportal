// Chase Flexship per order, batched (docs/OPERATOR_HANDBOOK.md, "Order tracker" → "Flexship
// chase"). Runs inside the 30-min sync, DB only (plus one WhatsApp send when sending is on).
//
// Who: orders with an open case whose parcel is stuck at Flexship (chase = Flexship), placed
// more than order_chase_after_hours (24) ago. Sent by hand (Office) orders are never chased, and
// neither is any order Shopify shows as fulfilled, unless the case is tracking-based
// (fulfilled_not_shipped with a Flexship Delivery Order).
// When: as soon as an order is due, in working hours (Mon–Sat 09:00–19:00 MYT); orders due
// outside them wait for the first sync of the next working day. Every order due in one sync goes
// into ONE message (split into numbered parts only past WhatsApp's length limit).
// Never twice for the same stuck_at; orders still stuck are re-listed once a day ("Still waiting
// on"). Sending is OFF by default (order_chase_send = false = test mode): messages are saved as
// drafts for a person to copy or open in WhatsApp. 2 working hours after a sent chase with no
// reply from Flexship's number: ONE follow-up. 24 h after the first chase and still stuck:
// raised to the team ("Flexship not resolving").
//
// History: each message part is a row in order_flexship_chases; each order's part in it is a
// case_event 'alert_sent' on its case, with a body the code reads back:
//   Flexship chase [<stuck_at>] <draft|sent|failed> · <chase id>
//   Flexship follow-up [<stuck_at>] <draft|sent|failed> · <chase id>
//   Flexship reminder [<stuck_at>] <draft|sent|failed> · <chase id>
//   Flexship not resolving [<stuck_at>] raised to team
// Superseded: an unsent message (draft or failed) that lists an order since found fulfilled in
// Shopify with no Delivery Order (sent by hand) is marked superseded (its error starts with
// "Superseded:"; status stays, as the table allows only draft/sent/failed). Its case_events no
// longer count as history, so the other orders in it go in the next message.
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from '@/lib/gang/phone'
import { notifyTeamInApp } from '@/lib/notify'
import { sendText, waConfigured } from '@/lib/wa/client'
import { loadOrderFacts, NO_FACTS } from './facts'
import { chaseMessage, FLEXSHIP_ASKS, followUpMessage, needsShipTo, skuLine, waMeLink, type ChaseItem, type ShipTo } from './flexship-message'
import { fetchShopifyShipTo, shopifyConfigured, type FetchShipTo } from './shopify'
import { caseStuckAt, fmtStuck, marketChaseBlocked, orderStuckAt, sentByHand } from './stages'
import { backfillingChannels } from './marketplace'
import { DEFAULT_CHASE, loadChaseSettings, type ChaseSettings } from './targets'
import { fmtDayTime, mytDayStart, mytDow } from './time'
import { OPEN_CASE_STATUSES, type CaseRow, type OrderRow, type StuckAt } from './types'

type Db = SupabaseClient

// The message words live in ./flexship-message (pure, also used by the order page).
export { CLOSER, FLEXSHIP_ASKS, FLEXSHIP_TAGS, MESSAGE_LIMIT, STOCK_ASK, askFor, chaseMessage, flexshipOrderMessage, followUpMessage, needsShipTo, notFoundSkus, orderBlock, parseShopifySkus, skuLine, splitMessage, waMeLink } from './flexship-message'
export type { ChaseItem, ShipTo } from './flexship-message'

const HOUR = 3600_000
const MYT_MS = 8 * HOUR
const DAY_MS = 24 * HOUR

/** Working hours after a sent chase with no reply before the one follow-up. */
export const FOLLOW_UP_WORKING_HOURS = 2
/** Hours after the first chase, still stuck → raised to the team. */
export const RAISE_AFTER_HOURS = 24
const ASK_ORDER = FLEXSHIP_ASKS.map((a) => a.stuckAt)

export type ChaseKind = 'chase' | 'follow_up' | 'reminder'
export type ChaseStatus = 'draft' | 'sent' | 'failed'

export interface ChaseHistory {
  firstChaseAt: string
  lastChaseAt: string
  /** Chases + daily reminders for this stuck_at. */
  times: number
  /** A chase for this stuck_at actually went out on WhatsApp. */
  sent: boolean
  followUpAt: string | null
  lastRemindAt: string | null
  raisedAt: string | null
  entries: { at: string; kind: ChaseKind | 'raised'; status: ChaseStatus | 'raised'; chaseId: string | null }[]
}

export interface ChaseSummary {
  enabled: boolean
  send: boolean
  inHours: boolean
  candidates: number
  chased: number
  reminded: number
  followedUp: number
  raised: number
  /** Due, but outside working hours: they go at the next working day's first sync. */
  waiting: number
  messages: number
  sent: number
  failed: number
  /** Unsent messages marked superseded this run. */
  superseded: number
  /** The Shopify ship-to read failed: orders not in Flexship went out without Name/Phone/Address. */
  shipToError?: string
  error?: string
}

/** The error prefix that marks a message superseded (never sent; its orders are re-planned). */
export const SUPERSEDED = 'Superseded:'
export const isSuperseded = (error: string | null | undefined): boolean => !!error && error.startsWith(SUPERSEDED)

type ChaseOrderFacts = Pick<OrderRow, 'shopify_fulfilled_at' | 'shopify_tracking_no' | 'shopify_cancelled' | 'flexship_status' | 'flexship_read_at'>

/** Shopify shows it fulfilled and Flexship has no Delivery Order (or it is sent by hand): never chased. */
export function fulfilledOutsideFlexship(o: ChaseOrderFacts, deliveryOrderId: string | null): boolean {
  if (o.shopify_cancelled) return false
  if (sentByHand(o)) return true
  return !!o.shopify_fulfilled_at && !deliveryOrderId && !o.flexship_status
}

/**
 * May this case be chased at all? Not for orders Shopify shows fulfilled, unless the case is
 * tracking-based (fulfilled_not_shipped and Flexship has a Delivery Order).
 */
export function chaseable(caseType: string, o: ChaseOrderFacts, deliveryOrderId: string | null): boolean {
  if (fulfilledOutsideFlexship(o, deliveryOrderId)) return false
  if (!o.shopify_fulfilled_at) return true
  return caseType === 'fulfilled_not_shipped' && !!(deliveryOrderId || o.flexship_status)
}

// ── Working hours (pure) ────────────────────────────────────────────────────────────────────

const mytMinute = (ms: number) => Math.floor((((ms + MYT_MS) % DAY_MS) + DAY_MS) % DAY_MS / 60_000)

export function inChaseHours(at: Date | number, s: Pick<ChaseSettings, 'hoursFrom' | 'hoursTo'> = DEFAULT_CHASE): boolean {
  const ms = typeof at === 'number' ? at : at.getTime()
  if (mytDow(ms) === 0) return false
  const m = mytMinute(ms)
  return m >= s.hoursFrom && m < s.hoursTo
}

/** `at` itself when inside working hours, else the start of the next working window. */
export function nextChaseWindow(at: Date | number, s: Pick<ChaseSettings, 'hoursFrom' | 'hoursTo'> = DEFAULT_CHASE): Date {
  const ms = typeof at === 'number' ? at : at.getTime()
  if (inChaseHours(ms, s)) return new Date(ms)
  let day = mytDayStart(ms)
  if (mytMinute(ms) >= s.hoursTo || mytDow(ms) === 0) day += DAY_MS
  while (mytDow(day + HOUR) === 0) day += DAY_MS
  return new Date(day + s.hoursFrom * 60_000)
}

/** Add working hours (Mon–Sat, inside the chase window). */
export function addChaseHours(from: Date | number | string, hours: number, s: Pick<ChaseSettings, 'hoursFrom' | 'hoursTo'> = DEFAULT_CHASE): Date {
  let cursor = nextChaseWindow(new Date(from).getTime(), s).getTime()
  let left = hours * HOUR
  for (let guard = 0; guard < 60; guard++) {
    const end = mytDayStart(cursor) + s.hoursTo * 60_000
    if (cursor + left <= end) return new Date(cursor + left)
    left -= end - cursor
    cursor = nextChaseWindow(end, s).getTime()
  }
  return new Date(cursor)
}

// ── History (pure) ──────────────────────────────────────────────────────────────────────────

const ENTRY_RE = /^Flexship (chase|follow-up|reminder|not resolving) \[([^\]]+)\] (draft|sent|failed|raised to team)(?: · (\S+))?/

/** Chase history per order and stuck_at, from the case_events bodies. */
export function readHistory(events: { order_tracking_id: string; at: string; body: string | null }[], superseded: ReadonlySet<string> = new Set()): Map<string, Map<string, ChaseHistory>> {
  const out = new Map<string, Map<string, ChaseHistory>>()
  for (const e of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    const m = (e.body ?? '').match(ENTRY_RE)
    if (!m) continue
    const [, word, stuckAt, status, chaseId] = m
    if (chaseId && superseded.has(chaseId)) continue // a superseded message never counts
    const kind = word === 'follow-up' ? 'follow_up' : word === 'not resolving' ? 'raised' : (word as ChaseKind)
    let byStuck = out.get(e.order_tracking_id)
    if (!byStuck) { byStuck = new Map(); out.set(e.order_tracking_id, byStuck) }
    let h = byStuck.get(stuckAt)
    if (kind === 'raised') {
      if (h) { h.raisedAt ??= e.at; h.entries.push({ at: e.at, kind, status: 'raised', chaseId: null }) }
      continue
    }
    if (!h) {
      if (kind !== 'chase') continue // a follow-up or reminder without a chase: not ours
      h = { firstChaseAt: e.at, lastChaseAt: e.at, times: 0, sent: false, followUpAt: null, lastRemindAt: null, raisedAt: null, entries: [] }
      byStuck.set(stuckAt, h)
    }
    h.entries.push({ at: e.at, kind, status: status as ChaseStatus, chaseId: chaseId ?? null })
    if (kind === 'chase' || kind === 'reminder') { h.times++; h.lastChaseAt = e.at }
    if (kind === 'chase' && status === 'sent') h.sent = true
    if (kind === 'follow_up') h.followUpAt ??= e.at
    if (kind === 'reminder') h.lastRemindAt = e.at
  }
  return out
}

/**
 * The card's small grey line, from the chase history of this order's stuck point:
 * "Already chased 2 times, last 21 Dec, 10am" once chased (chases + reminders, superseded ones
 * never count), else "Chase due <day time>": placed + afterHours, moved into chase hours, and
 * never before now (same as the Chase Flexship view's due time).
 */
export function chaseStatusLine(h: Pick<ChaseHistory, 'times' | 'lastChaseAt'> | undefined, placedAt: string, now: Date, s: Pick<ChaseSettings, 'hoursFrom' | 'hoursTo' | 'afterHours'>): string {
  if (h && h.times > 0) return `Already chased ${h.times} time${h.times === 1 ? '' : 's'}, last ${fmtDayTime(h.lastChaseAt)}`
  const due = new Date(placedAt).getTime() + s.afterHours * HOUR
  return `Chase due ${fmtDayTime(nextChaseWindow(Math.max(due, now.getTime()), s))}`
}

// ── The plan (pure) ─────────────────────────────────────────────────────────────────────────

export interface ChasePlan {
  newDue: ChaseItem[]
  reminders: { item: ChaseItem; times: number }[]
  followUps: ChaseItem[]
  raise: { item: ChaseItem; h: ChaseHistory }[]
  waiting: ChaseItem[]
}

/**
 * What this sync does. lastInboundAt: the latest WhatsApp message from Flexship's number (a
 * reply to a chase sent before it).
 */
export function planChase(items: ChaseItem[], history: Map<string, Map<string, ChaseHistory>>, now: Date, s: ChaseSettings, lastInboundAt: string | null): ChasePlan {
  const plan: ChasePlan = { newDue: [], reminders: [], followUps: [], raise: [], waiting: [] }
  const t = now.getTime()
  const inHours = inChaseHours(now, s)
  const today = mytDayStart(t)
  for (const item of [...items].sort((a, b) => (a.since ?? a.placedAt).localeCompare(b.since ?? b.placedAt))) {
    const h = history.get(item.orderId)?.get(item.stuckAt)
    if (!h) {
      if (t < new Date(item.placedAt).getTime() + s.afterHours * HOUR) continue
      if (inHours) plan.newDue.push(item)
      else plan.waiting.push(item)
      continue
    }
    const first = new Date(h.firstChaseAt).getTime()
    const replied = !!lastInboundAt && new Date(lastInboundAt).getTime() > first
    const followUpDue = addChaseHours(first, FOLLOW_UP_WORKING_HOURS, s).getTime()
    if (s.send && h.sent && !h.followUpAt && !replied && t >= followUpDue && inHours) plan.followUps.push(item)
    // Raised: chased AND (followed up, or Flexship replied, or no follow-up possible because the
    // chase never went out) AND still stuck 24 h after the first chase.
    const followedUpOrMoot = !!h.followUpAt || replied || (!h.sent && t >= followUpDue)
    if (!h.raisedAt && followedUpOrMoot && t >= first + RAISE_AFTER_HOURS * HOUR) plan.raise.push({ item, h })
    // Once a day, in the day's first message: still waiting on these.
    const lastToday = new Date(h.lastChaseAt).getTime() >= today || (!!h.lastRemindAt && new Date(h.lastRemindAt).getTime() >= today)
    if (inHours && first < today && !lastToday) plan.reminders.push({ item, times: h.times })
  }
  return plan
}

// ── The view's one-line summary (pure) ──────────────────────────────────────────────────────

/** One line per order for the "Chase Flexship" view (the message itself uses orderBlock). */
export function orderLine(item: ChaseItem, now: Date): string {
  const parts = [item.orderName]
  parts.push(item.deliveryOrderId ? `DO ${item.deliveryOrderId}` : 'no Delivery Order')
  if (item.trackingNo) parts.push(`tracking ${item.trackingNo}`)
  parts.push(item.flexshipStatus ?? (item.refusedReason ? `refused: ${item.refusedReason}` : 'not in Flexship'))
  if (item.skus) parts.push(item.skus)
  else if (!item.flexshipStatus) {
    const sku = skuLine(item)
    if (sku) parts.push(`${item.channel === 'tiktok' ? 'TikTok' : item.channel === 'shopee' ? 'Shopee' : 'Shopify'} SKUs ${sku}`)
  }
  if (item.since) parts.push(`since ${fmtDayTime(item.since)} (stuck ${fmtStuck(now.getTime() - new Date(item.since).getTime())})`)
  return parts.join(' · ')
}

// ── Loading (DB) ────────────────────────────────────────────────────────────────────────────

/** Is this order's case one to chase Flexship about, and where is it stuck? */
function flexshipStuck(c: CaseRow, o: OrderRow, importedAt: string | null): { stuckAt: StuckAt; since: string | null } | null {
  const info = caseStuckAt(c.type, o, { importedAt })
  if (!info || info.chase !== 'Flexship') return null
  return { stuckAt: info.stuckAt, since: info.since }
}

export interface ChaseData {
  items: ChaseItem[]
  /** Every open Flexship case (several per order possible), for the view. */
  cases: { item: ChaseItem; caseType: string; summary: string }[]
  history: Map<string, Map<string, ChaseHistory>>
}

export async function loadChaseData(db: Db): Promise<ChaseData> {
  const { data: caseRows } = await db.from('cases').select('*').in('status', OPEN_CASE_STATUSES).eq('source', 'tracker').not('order_tracking_id', 'is', null)
  const cases = (caseRows ?? []) as CaseRow[]
  const ids = [...new Set(cases.map((c) => c.order_tracking_id!))]
  const orders = new Map<string, OrderRow>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('order_tracking').select('*').in('id', ids.slice(i, i + 200))
    for (const o of (data ?? []) as OrderRow[]) orders.set(o.id, o)
  }
  const facts = await loadOrderFacts(db, ids)
  const backfilling = await backfillingChannels(db)
  const out: ChaseData = { items: [], cases: [], history: new Map() }
  const best = new Map<string, ChaseItem>()
  for (const c of cases.sort((a, b) => a.opened_at.localeCompare(b.opened_at))) {
    const o = orders.get(c.order_tracking_id!)
    if (!o || o.is_test || o.shopify_cancelled || sentByHand(o)) continue
    const f = facts.get(o.id) ?? NO_FACTS
    if (!chaseable(c.type, o, f.deliveryOrderId)) continue
    // TikTok / Shopee: never when the platform says shipped/delivered, nor while backfilling.
    if (marketChaseBlocked(o, f.platformShipped, backfilling)) continue
    const st = flexshipStuck(c, o, f.importedAt)
    if (!st) continue
    const item: ChaseItem = {
      orderId: o.id,
      orderName: o.order_name,
      channel: o.channel,
      caseId: c.id,
      caseNo: c.case_no,
      stuckAt: st.stuckAt,
      since: st.since,
      placedAt: o.placed_at ?? o.paid_at ?? c.opened_at,
      deliveryOrderId: f.deliveryOrderId,
      trackingNo: o.tracking_no,
      flexshipStatus: o.flexship_status,
      refusedReason: o.flexship_refused_reason,
      skus: f.skus,
      shopifySkus: f.shopifySkus,
      stockIssue: !!o.flexship_stock_issue,
      shopifyOrderId: o.shopify_order_id,
    }
    out.cases.push({ item, caseType: c.type, summary: c.summary ?? '' })
    // One line per order: the first stuck point in message order.
    const prev = best.get(o.id)
    if (!prev || ASK_ORDER.indexOf(item.stuckAt) < ASK_ORDER.indexOf(prev.stuckAt)) best.set(o.id, item)
  }
  out.items = [...best.values()]

  out.history = await loadHistory(db, out.items.map((i) => i.orderId))
  return out
}

/** Chase history of these orders: every case of theirs (a resolved-then-reopened case keeps its history). Read only. */
async function loadHistory(db: Db, orderIds: string[]): Promise<Map<string, Map<string, ChaseHistory>>> {
  const caseOrder = new Map<string, string>()
  for (let i = 0; i < orderIds.length; i += 200) {
    const { data } = await db.from('cases').select('id, order_tracking_id').in('order_tracking_id', orderIds.slice(i, i + 200))
    for (const r of (data ?? []) as { id: string; order_tracking_id: string }[]) caseOrder.set(r.id, r.order_tracking_id)
  }
  const caseIds = [...caseOrder.keys()]
  const events: { order_tracking_id: string; at: string; body: string | null }[] = []
  for (let i = 0; i < caseIds.length; i += 200) {
    const { data } = await db.from('case_events').select('case_id, at, body').in('case_id', caseIds.slice(i, i + 200)).eq('kind', 'alert_sent').like('body', 'Flexship %')
    for (const e of (data ?? []) as { case_id: string; at: string; body: string | null }[]) events.push({ order_tracking_id: caseOrder.get(e.case_id)!, at: e.at, body: e.body })
  }
  const { data: sup } = await db.from('order_flexship_chases').select('id').like('error', `${SUPERSEDED}%`)
  return readHistory(events, new Set(((sup ?? []) as { id: string }[]).map((r) => r.id)))
}

async function lastInbound(db: Db, number: string): Promise<string | null> {
  const key = normalizePhone(number)
  if (!key) return null
  const { data } = await db.from('wa_messages').select('created_at').eq('conversation_key', key).eq('direction', 'inbound')
    .order('created_at', { ascending: false }).limit(1)
  return ((data ?? []) as { created_at: string }[])[0]?.created_at ?? null
}

// ── Sending (DB) ────────────────────────────────────────────────────────────────────────────

export type SendWa = (to: string, text: string) => Promise<{ ok: boolean; waMessageId?: string; errorMessage?: string }>

export interface ChaseDeps {
  /** Default: the WhatsApp Cloud API, when it is configured. */
  sendWa?: SendWa | null
  /** Ship-to for orders not in Flexship (read-only). Default: Shopify, when it is configured. */
  fetchShipTo?: FetchShipTo | null
}

/**
 * Fill in Name / Phone / Address for the orders with no Delivery Order (Flexship needs them to
 * create the order), read live from Shopify. Returns an error text when the read failed (the
 * message then goes without them: never blocks the chase).
 */
export async function fillShipTo(items: ChaseItem[], fetchShipTo: FetchShipTo | null): Promise<string | null> {
  const need = items.filter((i) => needsShipTo(i) && i.shopifyOrderId)
  if (!need.length || !fetchShipTo) return null
  try {
    const got = await fetchShipTo([...new Set(need.map((i) => i.shopifyOrderId!))])
    for (const i of need) {
      i.shipTo = got.get(i.shopifyOrderId!) ?? null
      // Not in Flexship: no Seller SKUs, so the SKU line comes from Shopify (read with the ship-to).
      if (!i.skus && !i.shopifySkus && i.shipTo?.skus) i.shopifySkus = i.shipTo.skus
    }
    return null
  } catch (e) {
    return (e instanceof Error ? e.message : String(e)).slice(0, 300)
  }
}

/**
 * Save (and, when sending is on, send) one message: a row per part. Returns the status the
 * orders get: draft (test mode), sent, or failed (kept as a draft; never retried in a loop).
 */
async function putMessage(db: Db, kind: ChaseKind, parts: string[], orderNames: string[], s: ChaseSettings, now: Date, sendWa: SendWa | null, sum: ChaseSummary): Promise<{ status: ChaseStatus; ids: string[]; error: string | null }> {
  const to = normalizePhone(s.whatsapp) ?? s.whatsapp
  let status: ChaseStatus = 'draft'
  let error: string | null = null
  const ids: string[] = []
  for (const text of parts) {
    let st: ChaseStatus = 'draft'
    let err: string | null = null
    if (s.send) {
      if (!sendWa) { st = 'failed'; err = 'WhatsApp is not connected (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID not set)' }
      else if (status === 'failed') { st = 'failed'; err = 'an earlier part failed: not sent' }
      else {
        const r = await sendWa(to, text).catch((e: unknown) => ({ ok: false, errorMessage: e instanceof Error ? e.message : String(e), waMessageId: undefined }))
        st = r.ok ? 'sent' : 'failed'
        err = r.ok ? null : (r.errorMessage ?? 'send failed').slice(0, 300)
        await db.from('wa_messages').insert({
          phone: to, direction: 'outbound', conversation_key: to, message_type: 'text', body: text,
          wa_message_id: r.waMessageId ?? null, status: r.ok ? 'sent' : 'failed',
          error_message: err, sent_at: r.ok ? now.toISOString() : null, failed_at: r.ok ? null : now.toISOString(),
        })
      }
      if (st === 'sent') sum.sent++
      else sum.failed++
    }
    if (st === 'failed') { status = 'failed'; error ??= err }
    else if (st === 'sent' && status === 'draft') status = 'sent'
    const { data, error: insErr } = await db.from('order_flexship_chases').insert({
      created_at: now.toISOString(), kind, status: st, sent_to: s.whatsapp, message: text, order_names: orderNames, error: err,
    }).select('id').single()
    if (insErr) throw new Error(`order_flexship_chases: ${insErr.message}`)
    ids.push((data as { id: string }).id)
    sum.messages++
  }
  return { status, ids, error }
}

async function recordOrders(db: Db, items: ChaseItem[], word: 'chase' | 'follow-up' | 'reminder', status: ChaseStatus, chaseId: string, now: Date) {
  if (!items.length) return
  const { error } = await db.from('case_events').insert(items.map((i) => ({
    case_id: i.caseId, at: now.toISOString(), actor: 'system', kind: 'alert_sent',
    body: `Flexship ${word} [${i.stuckAt}] ${status} · ${chaseId}`,
  })))
  if (error) throw new Error(`case_events: ${error.message}`)
}

/**
 * Mark unsent messages (draft / failed, last 14 days) that list an order since found fulfilled in
 * Shopify with no Delivery Order as superseded. Every part of the message is marked. Returns the
 * number of messages marked.
 */
export async function supersedeUnsent(db: Db, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 14 * DAY_MS).toISOString()
  const { data } = await db.from('order_flexship_chases').select('id, created_at, kind, error, order_names').in('status', ['draft', 'failed']).gte('created_at', since)
  const rows = ((data ?? []) as { id: string; created_at: string; kind: string; error: string | null; order_names: string[] | null }[]).filter((r) => !isSuperseded(r.error))
  if (!rows.length) return 0
  const names = [...new Set(rows.flatMap((r) => r.order_names ?? []))]
  const orders: OrderRow[] = []
  for (let i = 0; i < names.length; i += 200) {
    const { data: os } = await db.from('order_tracking').select('*').in('order_name', names.slice(i, i + 200)).eq('is_test', false)
    orders.push(...((os ?? []) as OrderRow[]))
  }
  const facts = await loadOrderFacts(db, orders.map((o) => o.id))
  const gone = new Set(orders.filter((o) => fulfilledOutsideFlexship(o, (facts.get(o.id) ?? NO_FACTS).deliveryOrderId)).map((o) => o.order_name))
  if (!gone.size) return 0
  // One message = its parts (same created_at and kind).
  const messages = new Map<string, typeof rows>()
  for (const r of rows) {
    const k = `${r.created_at}|${r.kind}`
    messages.set(k, [...(messages.get(k) ?? []), r])
  }
  let n = 0
  for (const parts of messages.values()) {
    const hit = [...new Set(parts.flatMap((r) => (r.order_names ?? []).filter((x) => gone.has(x))))]
    if (!hit.length) continue
    for (const r of parts) {
      const was = r.error ? ` (was: ${r.error})` : ''
      const { error } = await db.from('order_flexship_chases').update({
        error: `${SUPERSEDED} ${hit.join(', ')} fulfilled in Shopify with no Flexship Delivery Order (sent by hand); not sent. The rest go in the next message.${was}`.slice(0, 1000),
      }).eq('id', r.id)
      if (error) throw new Error(`order_flexship_chases: ${error.message}`)
    }
    n++
  }
  return n
}

/** One run of the chase. Called by the 30-min sync. */
export async function runFlexshipChase(db: Db, now: Date, deps: ChaseDeps = {}): Promise<ChaseSummary> {
  const s = await loadChaseSettings(db)
  const sum: ChaseSummary = { enabled: s.enabled, send: s.send, inHours: inChaseHours(now, s), candidates: 0, chased: 0, reminded: 0, followedUp: 0, raised: 0, waiting: 0, messages: 0, sent: 0, failed: 0, superseded: 0 }
  if (!s.enabled) return sum
  sum.superseded = await supersedeUnsent(db, now)
  const sendWa: SendWa | null = deps.sendWa !== undefined ? deps.sendWa : waConfigured() ? sendText : null

  const data = await loadChaseData(db)
  sum.candidates = data.items.length
  const inbound = await lastInbound(db, s.whatsapp)
  // A reply from Flexship's number: mark the sent chases before it.
  if (inbound) {
    await db.from('order_flexship_chases').update({ replied_at: inbound })
      .eq('status', 'sent').is('replied_at', null).lt('created_at', inbound)
  }
  const plan = planChase(data.items, data.history, now, s, inbound)
  sum.waiting = plan.waiting.length
  const fetchShipTo = deps.fetchShipTo !== undefined ? deps.fetchShipTo : shopifyConfigured() ? fetchShopifyShipTo : null
  const shipToError = await fillShipTo([...plan.newDue, ...plan.reminders.map((r) => r.item), ...plan.followUps], fetchShipTo)
  if (shipToError) {
    sum.shipToError = shipToError
    console.error('[order-tracker] Shopify ship-to read failed:', shipToError)
  }

  // 1. The chase (new orders + once-a-day "Still waiting on"): ONE message.
  if (plan.newDue.length || plan.reminders.length) {
    const kind: ChaseKind = plan.newDue.length ? 'chase' : 'reminder'
    const all = [...plan.newDue, ...plan.reminders.map((r) => r.item)]
    const parts = chaseMessage(plan.newDue, plan.reminders, now)
    const m = await putMessage(db, kind, parts, all.map((i) => i.orderName), s, now, sendWa, sum)
    await recordOrders(db, plan.newDue, 'chase', m.status, m.ids[0], now)
    await recordOrders(db, plan.reminders.map((r) => r.item), 'reminder', m.status, m.ids[0], now)
    sum.chased = plan.newDue.length
    sum.reminded = plan.reminders.length
    const n = all.length
    if (m.status === 'draft') {
      await notifyTeamInApp(db, { title: `Flexship chase ready (${n} order${n === 1 ? '' : 's'})`, message: 'Test mode: nothing was sent. Copy it or open it in WhatsApp from Orders → Needs action → Message Flexship.', reference_id: m.ids[0], reference_type: 'flexship_chase' })
    } else if (m.status === 'failed') {
      await notifyTeamInApp(db, { title: `Flexship chase NOT sent (${n} order${n === 1 ? '' : 's'})`, message: `Kept as a draft in Orders → Needs action → Message Flexship: send it by hand. ${m.error ?? ''}`.trim(), reference_id: m.ids[0], reference_type: 'flexship_chase' })
    }
  }

  // 2. The one follow-up (sending on, no reply within 2 working hours).
  if (plan.followUps.length) {
    const parts = followUpMessage(plan.followUps, now)
    const m = await putMessage(db, 'follow_up', parts, plan.followUps.map((i) => i.orderName), s, now, sendWa, sum)
    await recordOrders(db, plan.followUps, 'follow-up', m.status, m.ids[0], now)
    sum.followedUp = plan.followUps.length
    if (m.status === 'failed') {
      await notifyTeamInApp(db, { title: `Flexship follow-up NOT sent (${plan.followUps.length})`, message: `Kept as a draft in Orders → Needs action → Message Flexship. ${m.error ?? ''}`.trim(), reference_id: m.ids[0], reference_type: 'flexship_chase' })
    }
  }

  // 3. Still stuck 24 h after the first chase: raised to the team (also in test mode).
  if (plan.raise.length) {
    const { error } = await db.from('case_events').insert(plan.raise.map(({ item }) => ({
      case_id: item.caseId, at: now.toISOString(), actor: 'system', kind: 'alert_sent',
      body: `Flexship not resolving [${item.stuckAt}] raised to team`,
    })))
    if (error) throw new Error(`case_events: ${error.message}`)
    const lines = plan.raise.map(({ item, h }) => `${item.orderName} (${item.stuckAt}): chased ${h.times}× since ${fmtDayTime(h.firstChaseAt)}${h.followUpAt ? ', followed up' : ''}`)
    await notifyTeamInApp(db, {
      title: `Flexship not resolving (${plan.raise.length} order${plan.raise.length === 1 ? '' : 's'})`,
      message: lines.join('; ').slice(0, 900),
      reference_id: plan.raise[0].item.caseId,
      reference_type: 'case',
    })
    sum.raised = plan.raise.length
  }
  return sum
}

// ── The "Chase Flexship" view ───────────────────────────────────────────────────────────────

export type ChaseState = 'waiting' | 'chased' | 'followed up' | 'raised to team'

export interface ChaseView {
  settings: { enabled: boolean; send: boolean; whatsapp: string; hours: string; afterHours: number }
  groups: {
    stuckAt: StuckAt
    ask: string
    orders: {
      orderId: string; orderName: string; caseNo: string; line: string; state: ChaseState
      /** When it becomes due (not chased yet): placed + 24 h, then the next working window. */
      dueAt: string | null
      history: { at: string; kind: string; status: string }[]
    }[]
  }[]
  drafts: {
    id: string; created_at: string; kind: ChaseKind; status: ChaseStatus; message: string; order_names: string[]
    error: string | null; replied_at: string | null; waLink: string; followUpDueAt: string | null
    /** Never sent: an order in it was found fulfilled in Shopify (sent by hand). */
    superseded: boolean
  }[]
}

export function chaseState(h: ChaseHistory | undefined): ChaseState {
  if (!h) return 'waiting'
  if (h.raisedAt) return 'raised to team'
  if (h.followUpAt) return 'followed up'
  return 'chased'
}

export async function loadChaseView(db: Db, now: Date): Promise<ChaseView> {
  const s = await loadChaseSettings(db)
  const data = await loadChaseData(db)
  const hh = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
  const groups: ChaseView['groups'] = FLEXSHIP_ASKS.map(({ stuckAt, ask }) => ({ stuckAt, ask: ask.charAt(0).toUpperCase() + ask.slice(1), orders: [] }))
  const items = [...data.items].sort((a, b) => (a.since ?? a.placedAt).localeCompare(b.since ?? b.placedAt))
  for (const i of items) {
    const g = groups.find((x) => x.stuckAt === i.stuckAt)
    if (!g) continue
    const h = data.history.get(i.orderId)?.get(i.stuckAt)
    const due = new Date(i.placedAt).getTime() + s.afterHours * HOUR
    g.orders.push({
      orderId: i.orderId, orderName: i.orderName, caseNo: i.caseNo, line: orderLine(i, now), state: chaseState(h),
      dueAt: h ? null : nextChaseWindow(Math.max(due, now.getTime()), s).toISOString(),
      history: (h?.entries ?? []).map((e) => ({ at: e.at, kind: e.kind, status: e.status })),
    })
  }
  const { data: rows } = await db.from('order_flexship_chases').select('*').order('created_at', { ascending: false }).limit(12)
  const drafts = ((rows ?? []) as Omit<ChaseView['drafts'][number], 'waLink' | 'followUpDueAt' | 'superseded'>[]).map((r) => {
    const superseded = isSuperseded(r.error)
    return {
      ...r,
      superseded,
      waLink: waMeLink(s.whatsapp, r.message),
      followUpDueAt: superseded || r.kind === 'follow_up' || r.replied_at ? null : addChaseHours(r.created_at, FOLLOW_UP_WORKING_HOURS, s).toISOString(),
    }
  })
  return {
    settings: { enabled: s.enabled, send: s.send, whatsapp: s.whatsapp, hours: `${hh(s.hoursFrom)}-${hh(s.hoursTo)}`, afterHours: s.afterHours },
    groups: groups.filter((g) => g.orders.length),
    drafts,
  }
}

/** Orders raised to the team as "Flexship not resolving" and still open (for the 9 am digest). */
export async function loadNotResolving(db: Db): Promise<{ orderName: string; caseNo: string; stuckAt: string; times: number; firstChaseAt: string; followedUp: boolean; raisedAt: string }[]> {
  const data = await loadChaseData(db)
  const out = []
  for (const i of data.items) {
    const h = data.history.get(i.orderId)?.get(i.stuckAt)
    if (!h?.raisedAt) continue
    out.push({ orderName: i.orderName, caseNo: i.caseNo, stuckAt: i.stuckAt, times: h.times, firstChaseAt: h.firstChaseAt, followedUp: !!h.followUpAt, raisedAt: h.raisedAt })
  }
  return out.sort((a, b) => a.firstChaseAt.localeCompare(b.firstChaseAt))
}

// ── The order page's "Message Flexship" card ────────────────────────────────────────────────

export interface FlexshipCard {
  /** The order's facts for flexshipOrderMessage() (built on the page, editable). */
  item: ChaseItem
  /** Flexship's WhatsApp number (order_chase_whatsapp). */
  whatsapp: string
  /** The Shopify ship-to read failed (only read for orders not in Flexship). */
  shipToError: string | null
  /** "Chase due …" or "Already chased N times, last …" (chaseStatusLine). */
  chaseLine: string
}

const CARD_HIDDEN_STAGES = new Set(['delivered', 'check_in_due', 'done', 'cancelled'])

/**
 * This ONE order's Flexship message facts, when it is stuck at Flexship (an open Flexship case,
 * or its stuck point is a Flexship one), even before the 24 h chase time. null for delivered /
 * done / cancelled orders and orders sent by hand. Ship-to read live from Shopify (read-only)
 * when Flexship has no Delivery Order. Never writes anything.
 */
export async function loadFlexshipCard(db: Db, orderName: string, deps: { fetchShipTo?: FetchShipTo | null; stage?: string; now?: Date } = {}): Promise<FlexshipCard | null> {
  const { data: row } = await db.from('order_tracking').select('*').eq('order_name', orderName).maybeSingle()
  const o = row as OrderRow | null
  // deps.stage: the stage the order page shows (computed live); else the stored one.
  if (!o || o.shopify_cancelled || o.delivered_at || CARD_HIDDEN_STAGES.has(deps.stage ?? o.stage) || sentByHand(o)) return null
  const f = (await loadOrderFacts(db, [o.id])).get(o.id) ?? NO_FACTS
  if (fulfilledOutsideFlexship(o, f.deliveryOrderId)) return null
  const { data: caseRows } = await db.from('cases').select('*').eq('order_tracking_id', o.id).in('status', OPEN_CASE_STATUSES)
  let best: { c: CaseRow | null; stuckAt: StuckAt; since: string | null } | null = null
  for (const c of ((caseRows ?? []) as CaseRow[]).sort((a, b) => a.opened_at.localeCompare(b.opened_at))) {
    const st = flexshipStuck(c, o, f.importedAt)
    if (st && (!best || ASK_ORDER.indexOf(st.stuckAt) < ASK_ORDER.indexOf(best.stuckAt))) best = { c, ...st }
  }
  if (!best) {
    const info = orderStuckAt(o, { importedAt: f.importedAt })
    if (!info || info.chase !== 'Flexship') return null
    best = { c: null, stuckAt: info.stuckAt, since: info.since }
  }
  const item: ChaseItem = {
    orderId: o.id,
    orderName: o.order_name,
    channel: o.channel,
    caseId: best.c?.id ?? '',
    caseNo: best.c?.case_no ?? '',
    stuckAt: best.stuckAt,
    since: best.since,
    placedAt: o.placed_at ?? o.paid_at ?? best.c?.opened_at ?? new Date().toISOString(),
    deliveryOrderId: f.deliveryOrderId,
    trackingNo: o.tracking_no,
    flexshipStatus: o.flexship_status,
    refusedReason: o.flexship_refused_reason,
    skus: f.skus,
    shopifySkus: f.shopifySkus,
    stockIssue: !!o.flexship_stock_issue,
    shopifyOrderId: o.shopify_order_id,
  }
  const fetchShipTo = deps.fetchShipTo !== undefined ? deps.fetchShipTo : shopifyConfigured() ? fetchShopifyShipTo : null
  const shipToError = needsShipTo(item) && !fetchShipTo ? 'Shopify is not connected here' : await fillShipTo([item], fetchShipTo)
  const s = await loadChaseSettings(db)
  const h = (await loadHistory(db, [o.id])).get(o.id)?.get(item.stuckAt)
  return { item, whatsapp: s.whatsapp, shipToError, chaseLine: chaseStatusLine(h, item.placedAt, deps.now ?? new Date(), s) }
}
