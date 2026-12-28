// Pure rules: stage, due times and which cases should be open for one order.
// No database, no clock: `now` is passed in, so every rule is pinned by scripts/test-order-tracker.ts.
import { addHoursSkippingSundays, endOfMytDayPlus, fmtDay, fmtDayTime, fmtDuration } from './time'
import { isMarketplace } from './types'
import type { CaseType, ChaseWho, OrderRow, Region, Stage, StuckAt, Targets, TrackerCaseType } from './types'

// ── Region ──────────────────────────────────────────────────────────────────────────────────

/** 'east' for Sabah, Sarawak and Labuan (names or Shopify province codes); otherwise 'peninsula'. */
export function regionForState(state: string | null | undefined): Region | null {
  const s = String(state ?? '').trim().toLowerCase()
  if (!s) return null
  if (/sabah|sarawak|labuan|^sbh$|^swk$|^lbn$|^my-1[235]$/.test(s)) return 'east'
  return 'peninsula'
}

// ── Flexship statuses ───────────────────────────────────────────────────────────────────────

/** Flexship's statuses in the order an order moves through them. */
export const FLEXSHIP_FLOW = ['Pending', 'In Process', 'Picking Completed', 'Complete Distribution', 'Stock Out', 'Delivered'] as const
export const FLEXSHIP_OTHER = ['Insufficient Stock', 'Insufficient Fund', 'Cancelled'] as const
export const FLEXSHIP_STATUSES = [...FLEXSHIP_FLOW, ...FLEXSHIP_OTHER]

/** Canonical Flexship status for a page's text ("STOCK OUT", "stock-out" → "Stock Out"), or null. */
export function canonicalFlexshipStatus(text: string | null | undefined): string | null {
  const t = String(text ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (!t) return null
  return FLEXSHIP_STATUSES.find((s) => s.toLowerCase().replace(/[^a-z]/g, '') === t) ?? null
}

/** 0-based position in FLEXSHIP_FLOW, or -1 for the other statuses / unknown. */
export function flexshipRank(status: string | null | undefined): number {
  return FLEXSHIP_FLOW.indexOf((status ?? '') as (typeof FLEXSHIP_FLOW)[number])
}

/** Flexship says the parcel has left it (Stock Out or Delivered): the courier has it. */
export function flexshipHandedOver(status: string | null | undefined): boolean {
  return flexshipRank(status) >= flexshipRank('Stock Out')
}

/**
 * Fulfilled in Shopify (label made) but no courier has the parcel: no pickup scan, Flexship not
 * at Stock Out, not by hand, not delivered. The "fulfilled_not_shipped" case and the order page's
 * late list both use this, with the LABEL due time, so their times always match.
 */
export function fulfilledNotShipped(o: StageFacts): boolean {
  return !!o.shopify_fulfilled_at && !sentByHand(o) && !o.picked_up_at && !flexshipHandedOver(o.flexship_status) && !o.delivered_at
}

/** Flexship has started picking (status at or past Picking Completed). */
export function flexshipStartedPicking(status: string | null | undefined): boolean {
  return flexshipRank(status) >= flexshipRank('Picking Completed')
}

// ── Stage ───────────────────────────────────────────────────────────────────────────────────

const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : NaN)

export type StageFacts = Pick<OrderRow,
  'paid_at' | 'placed_at' | 'region' | 'shopify_cancelled' | 'shopify_fulfilled_at' | 'flexship_status' |
  'flexship_refused_reason' | 'flexship_stock_issue' | 'flexship_read_at' | 'label_at' | 'tracking_no' |
  'picked_up_at' | 'last_scan_at' | 'out_for_delivery_at' | 'delivered_at' | 'problem_scan_at' | 'checked_in_at' | 'is_test'> &
  Partial<Pick<OrderRow, 'shopify_tracking_no' | 'channel' | 'ship_by_at'>>

/** A TikTok / Shopee order (missing channel = web). */
export const marketplaceOrder = (o: Partial<Pick<OrderRow, 'channel'>>) => isMarketplace(o.channel)

/** "TikTok → Flexship" / "Shopee → Flexship" / "Shopify → Flexship": where an order not in Flexship yet waits. */
export function toFlexshipStuckAt(o: Partial<Pick<OrderRow, 'channel'>>): StuckAt {
  return o.channel === 'tiktok' ? 'TikTok → Flexship' : o.channel === 'shopee' ? 'Shopee → Flexship' : 'Shopify → Flexship'
}

/**
 * Sent by hand (Office): Shopify shows a fulfillment (with or without a tracking number), but
 * Flexship says Insufficient Stock or has no Delivery Order for it (read at least once). Collab
 * orders (BOOM) are packed at Office (HQ) and sent with GDEX: the stock was never at Flexship, so
 * Flexship stays "Insufficient Stock" for ever. Festive / patch orders are fulfilled in Shopify
 * by hand with no tracking number at all (18 Dec 2026: #26476, #26551, #26580, #26966).
 * With a Shopify tracking number such an order is tracked from that number only; without one it
 * is done ("Sent by hand (Office), no tracking"). Never a stock, "fulfilled but not shipped" or
 * any other case, and never chased with Flexship.
 */
export function sentByHand(o: Pick<StageFacts, 'shopify_tracking_no' | 'shopify_cancelled' | 'flexship_status' | 'flexship_read_at'> & Partial<Pick<StageFacts, 'shopify_fulfilled_at' | 'channel'>>): boolean {
  // TikTok / Shopee orders carry no Shopify fulfillment: never "by hand".
  if (o.shopify_cancelled || isMarketplace(o.channel)) return false
  if (!o.shopify_tracking_no && !o.shopify_fulfilled_at) return false
  if (o.flexship_status === 'Insufficient Stock') return true
  return !o.flexship_status && !!o.flexship_read_at
}

/**
 * Who did it by hand (only for sentByHand orders):
 *   'office'   Sent by hand from Office (HQ) with GDEX: a Shopify tracking number starting "MY"
 *              (BOOM collab orders).
 *   'flexship' Placed by hand IN FLEXSHIP: every other hand order. Patch SKUs are stocked at
 *              Flexship but their Shopify SKUs do not match ("PKOLO MEE" vs Flexship "KOLOMEE"),
 *              so Flexship refuses the Shopify order and the team places a manual order there,
 *              which has no Delivery Order under the Shopify Reference No (Vaernand, 18 Dec 2026).
 */
export type HandKind = 'office' | 'flexship'

export function handKind(o: Parameters<typeof sentByHand>[0] & Partial<Pick<StageFacts, 'tracking_no'>>): HandKind | null {
  if (!sentByHand(o)) return null
  return courierFor(o.shopify_tracking_no ?? o.tracking_no) === 'GDEX' ? 'office' : 'flexship'
}

/** The words for a hand order: "Sent by hand (Office)" or "Placed by hand in Flexship". */
export const HAND_LABELS: Record<HandKind, string> = { office: 'Sent by hand (Office)', flexship: 'Placed by hand in Flexship' }

/**
 * Sent by hand with no Shopify tracking number: nothing to follow (a hand-sent order is only ever
 * tracked from its Shopify number), so the order is done.
 */
export function sentByHandNoTracking(o: Parameters<typeof sentByHand>[0] & Pick<StageFacts, 'delivered_at' | 'tracking_no'>): boolean {
  return !o.delivered_at && !o.shopify_tracking_no && !o.tracking_no && sentByHand(o)
}

/** Courier for a tracking number: GDEX numbers start "MY", everything else is J&T. */
export function courierFor(trackingNo: string | null | undefined): string | null {
  if (!trackingNo) return null
  return /^MY/i.test(trackingNo.trim()) ? 'GDEX' : 'J&T Express'
}

export function computeStage(o: StageFacts, now: Date, t: Targets): Stage {
  if (o.shopify_cancelled) return 'cancelled'
  if (o.delivered_at) {
    // Check-ins off (the default since 18 Dec 2026): delivered = done.
    if (!t.checkinEnabled) return 'done'
    if (o.checked_in_at) return 'done'
    if (checkinSkipped(o, now, t)) return 'done'
    return now.getTime() >= checkinDue(o, t)!.getTime() ? 'check_in_due' : 'delivered'
  }
  // Sent by hand (Office) with no tracking number: nothing to follow.
  if (sentByHandNoTracking(o)) return 'done'
  if (o.out_for_delivery_at) return 'out_for_delivery'
  if (o.picked_up_at) return o.last_scan_at && ms(o.last_scan_at) > ms(o.picked_up_at) ? 'in_transit' : 'picked_up'
  if (o.label_at || o.tracking_no) return 'label'
  if (o.flexship_refused_reason && !o.flexship_status) return 'refused'
  if (o.flexship_status) return 'in_flexship'
  return 'placed_paid'
}

// ── Due times ───────────────────────────────────────────────────────────────────────────────

const paidOf = (o: StageFacts) => o.paid_at ?? o.placed_at

/**
 * Label due: the platform's ship-by time for TikTok / Shopee orders that have one; otherwise label
 * hours after payment, Sundays skipped.
 */
export function labelDue(o: StageFacts, t: Targets): Date | null {
  if (o.ship_by_at) return new Date(o.ship_by_at)
  const paid = paidOf(o)
  return paid ? addHoursSkippingSundays(paid, t.labelHours) : null
}

/** J&T pickup due: pickup hours after the label (Sundays skipped: no collection on Sunday). */
export function pickupDue(o: StageFacts, t: Targets): Date | null {
  const from = o.label_at ?? o.shopify_fulfilled_at ?? labelDue(o, t)?.toISOString()
  return from ? addHoursSkippingSundays(from, t.pickupHours) : null
}

/** Next scan due in transit: scan-gap hours after the last scan (or the pickup). */
export function scanDue(o: StageFacts, t: Targets): Date | null {
  const from = o.last_scan_at ?? o.picked_up_at
  return from ? new Date(ms(from) + t.scanGapHours * 3600_000) : null
}

/** Delivered by the end of the MYT day N days after payment (Peninsula 4, East Malaysia 10 by default). */
export function deliveryDue(o: StageFacts, t: Targets): Date | null {
  const paid = paidOf(o)
  if (!paid) return null
  return endOfMytDayPlus(paid, o.region === 'east' ? t.deliveryDaysEast : t.deliveryDaysPeninsula)
}

/**
 * Check-in skipped: delivered more than checkinWindowDays ago and never checked in. A check-in on
 * an old delivery makes no sense (e.g. a delivery first read weeks later), so the order goes
 * straight to done: no check-in, no case, no alert.
 */
export function checkinSkipped(o: Pick<StageFacts, 'delivered_at' | 'checked_in_at'>, now: Date, t: Targets): boolean {
  if (!t.checkinEnabled || !o.delivered_at || o.checked_in_at) return false
  return now.getTime() - ms(o.delivered_at) > t.checkinWindowDays * 86400_000
}

export function checkinDue(o: StageFacts, t: Targets): Date | null {
  return o.delivered_at ? new Date(ms(o.delivered_at) + t.checkinDays * 86400_000) : null
}

/** The due time for the order's current stage (null when nothing is due). */
export function dueForStage(o: StageFacts, stage: Stage, t: Targets): Date | null {
  switch (stage) {
    case 'placed_paid':
    case 'in_flexship':
    case 'refused':
      return labelDue(o, t)
    case 'label':
      return pickupDue(o, t)
    case 'picked_up':
    case 'in_transit': {
      const a = scanDue(o, t)
      const b = deliveryDue(o, t)
      if (!a) return b
      if (!b) return a
      return a.getTime() < b.getTime() ? a : b
    }
    case 'out_for_delivery':
      return deliveryDue(o, t)
    case 'delivered':
    case 'check_in_due':
      return checkinDue(o, t)
    default:
      return null
  }
}

// ── Cases ───────────────────────────────────────────────────────────────────────────────────

export interface ExpectedCase {
  type: TrackerCaseType
  summary: string
  /** How late the order is for this problem, in ms (0 when it is not about time). */
  lateMs: number
}

/** Hours after the label (or payment) before "shipped but not in Shopify" opens. */
export const TRACKING_NOT_IN_SHOPIFY_HOURS = 6
/** Flexship statuses that mean it has shipped the parcel (or at least finished it). */
const FLEXSHIP_SHIPPED_STATUSES = ['Complete Distribution', 'Stock Out', 'Delivered']

/**
 * Facts for the case rules beyond the order row. courier_read: the courier (J&T / GDEX) tracking
 * page has been read at least once for this order. Missing = known from the row alone (a scan
 * was read).
 */
export type CaseFacts = StageFacts & {
  order_name?: string
  courier_read?: boolean
  /**
   * TikTok / Shopee: the platform's status or tracking has been read at least once, or the
   * platform says shipped / delivered. Missing = known from the row alone (a scan was read).
   */
  platform_read?: boolean
  /** "KB-8B ×1" from the Delivery Order row */
  skus?: string | null
  /** "PKOLO MEE ×1" from the Shopify order's line items */
  shopify_skus?: string | null
}

/**
 * Missed ship-by (TikTok / Shopee): the platform's ship-by time has passed and the courier has not
 * picked the parcel up (no label, or a label but no pickup). The platforms penalise late
 * shipping, so this is its own case, chased with Flexship. Due = ship_by_at (null when there is
 * none, or for web orders).
 */
export function missedShipByDue(o: StageFacts): Date | null {
  if (!isMarketplace(o.channel) || !o.ship_by_at) return null
  if (o.shopify_cancelled || o.delivered_at || o.picked_up_at || o.out_for_delivery_at) return null
  return new Date(o.ship_by_at)
}

/** Flexship's "Product not found…" refusal: the Shopify SKU does not exist in Flexship. */
export function isProductNotFound(reason: string | null | undefined): boolean {
  return /product not found/i.test(reason ?? '')
}

/** What the team does about a "Product not found" refusal. */
export const PRODUCT_NOT_FOUND_ADVICE = 'SKU not in Flexship — place by hand or fix the SKU'

/** Refused-case summary; for "Product not found" it names the order's own SKUs (Shopify / TikTok /
 *  Shopee, by channel) and what to do. */
export function refusedSummary(reason: string | null | undefined, shopifySkus: string | null | undefined, channel?: string | null): string {
  const base = `Flexship refused the order: ${reason}`
  if (!isProductNotFound(reason)) return base
  const who = channel === 'tiktok' ? 'TikTok' : channel === 'shopee' ? 'Shopee' : 'Shopify'
  return `${base} · ${who} SKUs: ${shopifySkus || 'not known yet'} · ${PRODUCT_NOT_FOUND_ADVICE}`
}

export function courierRead(o: CaseFacts): boolean {
  return o.courier_read ?? !!(o.last_scan_at || o.picked_up_at)
}

/**
 * TikTok / Shopee: the platform has been read for this order (its status, or its tracking), or
 * it says shipped / delivered. The J&T page read alone does not count (28 Dec 2026: month-old
 * TikTok orders read only on the J&T page looked "not picked up", "late" and "missed ship-by").
 */
export function platformRead(o: CaseFacts): boolean {
  return o.platform_read ?? !!(o.last_scan_at || o.picked_up_at || o.delivered_at)
}

/**
 * Quiet backfill: while a channel's first 30-day backfill is still running, its orders get stages
 * but no case, alert or chase. Problems start once the backfill has finished, and only for orders
 * still open by then. `backfilling` = channels whose checkpoint is in phase 'backfill'.
 */
export function quietBackfill(o: Partial<Pick<OrderRow, 'channel'>>, backfilling: ReadonlySet<string>): boolean {
  return isMarketplace(o.channel) && backfilling.has(o.channel)
}

/**
 * Never chase Flexship about a TikTok / Shopee order the platform says has shipped or been
 * delivered (Flexship has done its part), nor while its channel is still backfilling.
 */
export function marketChaseBlocked(o: Partial<Pick<OrderRow, 'channel' | 'picked_up_at' | 'delivered_at' | 'out_for_delivery_at'>>, platformShipped: boolean, backfilling: ReadonlySet<string>): boolean {
  if (!isMarketplace(o.channel)) return false
  return platformShipped || !!(o.picked_up_at || o.out_for_delivery_at || o.delivered_at) || quietBackfill(o, backfilling)
}

/**
 * Shipped but not in Shopify: Flexship has a tracking number (or says Complete Distribution,
 * Stock Out or Delivered) but Shopify has no fulfillment 6 h after the label (or after payment
 * when Flexship gave no number). Flexship's push to Shopify failed, so the customer got no
 * shipping email. Never for orders sent by hand.
 */
export function trackingNotInShopifyDue(o: StageFacts): Date | null {
  // Web orders only: TikTok / Shopee orders never go to Shopify.
  if (isMarketplace(o.channel)) return null
  if (o.shopify_fulfilled_at || o.shopify_tracking_no || o.shopify_cancelled || o.delivered_at || sentByHand(o)) return null
  const flexshipTracking = !!o.tracking_no
  if (!flexshipTracking && !FLEXSHIP_SHIPPED_STATUSES.includes(o.flexship_status ?? '')) return null
  const from = o.label_at ?? paidOf(o)
  return from ? new Date(ms(from) + TRACKING_NOT_IN_SHOPIFY_HOURS * 3600_000) : null
}

/**
 * The tracker cases that should be open for this order right now. Every other open tracker case
 * on the order is auto-resolved by the caller. Rules (handbook "Order tracker"):
 *   refused_by_flexship  Flexship refused the order (error log), and it is not in Flexship since
 *   insufficient_stock   Flexship says Insufficient Stock, no label yet (never when sent by hand)
 *   fulfilled_not_shipped Shopify shows fulfilled, Flexship has not shipped (no J&T pickup, not
 *                        Stock Out) by the label target (never when sent by hand: Flexship
 *                        never ships those)
 *   not_shipped          no label by the label target
 *   not_picked_up        label made, no J&T pickup by the pickup target
 *   stuck                in transit, no new scan for the scan-gap target (48 h)
 *   problem_scan         the latest J&T scan is a problem scan (cleared by a later normal scan)
 *   late_delivery        not delivered by the delivery target
 *   tracking_not_in_shopify Flexship shipped it, Shopify has no fulfillment 6 h on (web only)
 *   missed_ship_by       TikTok / Shopee: ship-by time passed, the courier has not picked it up
 * No case is opened before Flexship has been read for the order at least once (otherwise every
 * order would look late while Flexship is not connected), nor for cancelled or test orders.
 * not_picked_up, stuck and late_delivery also wait until the courier page has been read at least
 * once (18 Dec 2026: the first live run opened 51 cases on November orders whose courier pages
 * had not been read yet, so they looked "not picked up" and "late"). For TikTok / Shopee orders
 * missed_ship_by, not_picked_up, stuck and late_delivery wait instead for the platform: its
 * status or tracking read at least once, or it says shipped / delivered (platformRead; 28 Dec
 * 2026: 30 missed ship-by + 30 late cases on month-old, delivered TikTok orders).
 */
export function expectedCases(o: CaseFacts, now: Date, t: Targets): ExpectedCase[] {
  if (o.shopify_cancelled || o.is_test || !o.flexship_read_at) return []
  const stage = computeStage(o, now, t)
  if (stage === 'cancelled' || stage === 'done') return []
  const n = now.getTime()
  const out: ExpectedCase[] = []
  const late = (due: Date | null) => (due && n > due.getTime() ? n - due.getTime() : 0)
  const hasLabel = !!(o.label_at || o.tracking_no)
  const delivered = !!o.delivered_at
  const lDue = labelDue(o, t)
  const byHand = sentByHand(o)
  // Courier cases wait for a first read: the courier page (web), the platform (TikTok / Shopee).
  const cRead = marketplaceOrder(o) ? platformRead(o) : courierRead(o)

  if (stage === 'refused') {
    out.push({ type: 'refused_by_flexship', summary: refusedSummary(o.flexship_refused_reason, o.shopify_skus, o.channel), lateMs: 0 })
  }
  if (o.flexship_stock_issue && !byHand && !hasLabel && !delivered) {
    out.push({ type: 'insufficient_stock', summary: `Flexship says insufficient stock${o.skus ? `: ${o.skus}` : ''}`, lateMs: 0 })
  }
  if (fulfilledNotShipped(o) && late(lDue) > 0) {
    out.push({ type: 'fulfilled_not_shipped', summary: `Fulfilled in Shopify but not shipped; label was due ${fmtDayTime(lDue!)}`, lateMs: late(lDue) })
  }
  if (!hasLabel && !delivered && stage !== 'refused' && late(lDue) > 0) {
    out.push({ type: 'not_shipped', summary: `No label yet; due ${fmtDayTime(lDue!)} (${fmtDuration(late(lDue))} late)`, lateMs: late(lDue) })
  }
  const pDue = pickupDue(o, t)
  if (hasLabel && cRead && !o.picked_up_at && !delivered && late(pDue) > 0) {
    out.push({ type: 'not_picked_up', summary: `Label made, no J&T pickup; due ${fmtDayTime(pDue!)} (${fmtDuration(late(pDue))} late)`, lateMs: late(pDue) })
  }
  const sDue = scanDue(o, t)
  if (o.picked_up_at && cRead && !delivered && late(sDue) > 0) {
    out.push({ type: 'stuck', summary: `No J&T scan since ${fmtDayTime(o.last_scan_at ?? o.picked_up_at)} (${fmtDuration(late(sDue))} over the ${t.scanGapHours} h target)`, lateMs: late(sDue) })
  }
  if (o.problem_scan_at && !delivered) {
    out.push({ type: 'problem_scan', summary: `J&T problem scan on ${fmtDayTime(o.problem_scan_at)}`, lateMs: 0 })
  }
  const dDue = deliveryDue(o, t)
  if (!delivered && cRead && late(dDue) > 0) {
    out.push({ type: 'late_delivery', summary: `Not delivered; due by ${fmtDay(dDue!)} (${o.region === 'east' ? 'East Malaysia' : 'Peninsula'})`, lateMs: late(dDue) })
  }
  const tDue = trackingNotInShopifyDue(o)
  if (tDue && late(tDue) > 0) {
    const what = o.tracking_no ? `tracking ${o.tracking_no}` : `status ${o.flexship_status}`
    out.push({ type: 'tracking_not_in_shopify', summary: `Flexship shipped it (${what}) but Shopify has no fulfillment after ${TRACKING_NOT_IN_SHOPIFY_HOURS} h: the customer got no shipping email`, lateMs: late(tDue) })
  }
  const mDue = missedShipByDue(o)
  if (mDue && cRead && late(mDue) > 0) {
    const platform = o.channel === 'tiktok' ? 'TikTok' : 'Shopee'
    const what = hasLabel ? 'label made, not picked up' : 'no label yet'
    out.push({ type: 'missed_ship_by', summary: `Missed ${platform} ship-by ${fmtDayTime(mDue)} (${fmtDuration(late(mDue))} late): ${what}`, lateMs: late(mDue) })
  }
  return out
}

// ── Where it is stuck, and who to chase ─────────────────────────────────────────────────────

export interface StuckInfo {
  stuckAt: StuckAt
  chase: ChaseWho
  /** When the parcel entered that stage (ISO), or null when not known. */
  since: string | null
}

export function chaseFor(stuckAt: StuckAt): ChaseWho {
  if (stuckAt.startsWith('Courier')) return 'Courier'
  if (stuckAt.startsWith('Office')) return 'Office'
  return 'Flexship'
}

/**
 * Where this order's parcel is stuck right now (null once delivered or cancelled). importedAt:
 * when the order first appeared in Flexship (its 'imported' event), if known.
 *   Office (sent by hand)        sent by hand, not picked up by the courier yet
 *   Courier (problem scan)       the latest courier scan is a problem scan
 *   Courier (in transit, no scan) picked up, not delivered
 *   Courier (not picked up)      label made and Flexship says Stock Out / Delivered (handed over)
 *   Flexship (packed, not handed to courier) label made (or Picking Completed and on), not Stock Out
 *   Flexship (not packed)        in Flexship, not picked yet (Pending, In Process, Insufficient Stock…)
 *   Shopify → Flexship           not in Flexship (or refused by it)
 */
export function orderStuckAt(o: StageFacts, facts: { importedAt?: string | null } = {}): StuckInfo | null {
  if (o.shopify_cancelled || o.delivered_at || sentByHandNoTracking(o)) return null
  const mk = (stuckAt: StuckAt, since: string | null | undefined): StuckInfo => ({ stuckAt, chase: chaseFor(stuckAt), since: since ?? null })
  const paid = paidOf(o)
  // Hand orders: Office (GDEX) until the courier picks it up; one placed by hand in Flexship
  // with a J&T number is with the courier (Flexship's manual order has no Delivery Order to read).
  const hand = handKind(o)
  if (hand === 'office' && !o.picked_up_at) return mk('Office (sent by hand)', o.label_at ?? o.shopify_fulfilled_at ?? paid)
  if (hand === 'flexship' && !o.picked_up_at) return mk('Courier (not picked up)', o.label_at ?? o.shopify_fulfilled_at ?? paid)
  if (o.problem_scan_at) return mk('Courier (problem scan)', o.problem_scan_at)
  if (o.picked_up_at) return mk('Courier (in transit, no scan)', o.last_scan_at ?? o.picked_up_at)
  const hasLabel = !!(o.label_at || o.tracking_no)
  if (hasLabel) {
    const handedOver = !o.flexship_status || flexshipRank(o.flexship_status) >= flexshipRank('Stock Out')
    return mk(handedOver ? 'Courier (not picked up)' : 'Flexship (packed, not handed to courier)', o.label_at ?? paid)
  }
  if (!o.flexship_status) return mk(toFlexshipStuckAt(o), paid)
  if (flexshipStartedPicking(o.flexship_status)) return mk('Flexship (packed, not handed to courier)', facts.importedAt ?? paid)
  return mk('Flexship (not packed)', facts.importedAt ?? paid)
}

/** Where a case's parcel is stuck: the order's stage, except for the cases about one hand-over. */
export function caseStuckAt(type: CaseType, o: StageFacts, facts: { importedAt?: string | null } = {}): StuckInfo | null {
  if (type === 'tracking_not_in_shopify') {
    return { stuckAt: 'Flexship → Shopify (tracking not updated)', chase: 'Flexship', since: o.label_at ?? paidOf(o) ?? null }
  }
  if (type === 'flexship_link_down' || type === 'refused_by_flexship') {
    return { stuckAt: toFlexshipStuckAt(o), chase: 'Flexship', since: paidOf(o) ?? null }
  }
  if (type === 'missed_ship_by') {
    // Always Flexship's to fix (pack and hand over before the platform's ship-by time).
    const at = orderStuckAt(o, facts)
    return at ? { ...at, chase: 'Flexship' } : null
  }
  if (type === 'insufficient_stock') {
    return { stuckAt: 'Flexship (not packed)', chase: 'Flexship', since: facts.importedAt ?? paidOf(o) ?? null }
  }
  return orderStuckAt(o, facts)
}

/** "1 d 6 h", "5 h", "40 min". */
export function fmtStuck(msDur: number): string {
  const mins = Math.max(0, Math.floor(msDur / 60_000))
  if (mins < 60) return `${mins} min`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} h`
  const d = Math.floor(hours / 24)
  const h = hours % 24
  return `${d} d${h ? ` ${h} h` : ''}`
}

/** The text added to a case summary: where, since when and how long, and who to chase. */
export function stuckText(info: StuckInfo | null, now: Date): string {
  if (!info) return ''
  const since = info.since ? ` since ${fmtDayTime(info.since)} (stuck ${fmtStuck(now.getTime() - ms(info.since))})` : ''
  return `Stuck at: ${info.stuckAt}${since} · Chase: ${info.chase}`
}

/** A case summary with its stuck line: "<what> · Stuck at: … since … (stuck 1 d 6 h) · Chase: …". */
export function caseSummary(base: string, info: StuckInfo | null, now: Date): string {
  const extra = stuckText(info, now)
  return extra ? `${base} · ${extra}` : base
}
