// Pure rules: stage, due times and which cases should be open for one order.
// No database, no clock: `now` is passed in, so every rule is pinned by scripts/test-order-tracker.ts.
import { addHoursSkippingSundays, endOfMytDayPlus, fmtDay, fmtDayTime, fmtDuration } from './time'
import type { OrderRow, Region, Stage, Targets, TrackerCaseType } from './types'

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
  Partial<Pick<OrderRow, 'shopify_tracking_no'>>

/**
 * Sent by hand (Office): Shopify shows a fulfillment with a tracking number, but Flexship says
 * Insufficient Stock or has no Delivery Order for it (read at least once). Collab orders (BOOM)
 * are packed at Office (HQ) and sent with GDEX: the stock was never at Flexship, so Flexship stays
 * "Insufficient Stock" for ever. Such an order is tracked from the Shopify tracking number only
 * and never raises a stock or "fulfilled but not shipped" case.
 */
export function sentByHand(o: Pick<StageFacts, 'shopify_tracking_no' | 'shopify_cancelled' | 'flexship_status' | 'flexship_read_at'>): boolean {
  if (!o.shopify_tracking_no || o.shopify_cancelled) return false
  if (o.flexship_status === 'Insufficient Stock') return true
  return !o.flexship_status && !!o.flexship_read_at
}

/** Courier for a tracking number: GDEX numbers start "MY", everything else is J&T. */
export function courierFor(trackingNo: string | null | undefined): string | null {
  if (!trackingNo) return null
  return /^MY/i.test(trackingNo.trim()) ? 'GDEX' : 'J&T Express'
}

export function computeStage(o: StageFacts, now: Date, t: Targets): Stage {
  if (o.shopify_cancelled) return 'cancelled'
  if (o.delivered_at) {
    if (o.checked_in_at) return 'done'
    if (checkinSkipped(o, now, t)) return 'done'
    return now.getTime() >= checkinDue(o, t)!.getTime() ? 'check_in_due' : 'delivered'
  }
  if (o.out_for_delivery_at) return 'out_for_delivery'
  if (o.picked_up_at) return o.last_scan_at && ms(o.last_scan_at) > ms(o.picked_up_at) ? 'in_transit' : 'picked_up'
  if (o.label_at || o.tracking_no) return 'label'
  if (o.flexship_refused_reason && !o.flexship_status) return 'refused'
  if (o.flexship_status) return 'in_flexship'
  return 'placed_paid'
}

// ── Due times ───────────────────────────────────────────────────────────────────────────────

const paidOf = (o: StageFacts) => o.paid_at ?? o.placed_at

/** Label due: label hours after payment, Sundays skipped. */
export function labelDue(o: StageFacts, t: Targets): Date | null {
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
  if (!o.delivered_at || o.checked_in_at) return false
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
 * No case is opened before Flexship has been read for the order at least once (otherwise every
 * order would look late while Flexship is not connected), nor for cancelled or test orders.
 */
export function expectedCases(o: StageFacts & { order_name?: string }, now: Date, t: Targets): ExpectedCase[] {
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

  if (stage === 'refused') {
    out.push({ type: 'refused_by_flexship', summary: `Flexship refused the order: ${o.flexship_refused_reason}`, lateMs: 0 })
  }
  if (o.flexship_stock_issue && !byHand && !hasLabel && !delivered) {
    out.push({ type: 'insufficient_stock', summary: 'Flexship says insufficient stock', lateMs: 0 })
  }
  const flexshipShipped = flexshipRank(o.flexship_status) >= flexshipRank('Stock Out')
  if (o.shopify_fulfilled_at && !byHand && !o.picked_up_at && !flexshipShipped && !delivered && late(lDue) > 0) {
    out.push({ type: 'fulfilled_not_shipped', summary: `Fulfilled in Shopify but not shipped; label was due ${fmtDayTime(lDue!)}`, lateMs: late(lDue) })
  }
  if (!hasLabel && !delivered && stage !== 'refused' && late(lDue) > 0) {
    out.push({ type: 'not_shipped', summary: `No label yet; due ${fmtDayTime(lDue!)} (${fmtDuration(late(lDue))} late)`, lateMs: late(lDue) })
  }
  const pDue = pickupDue(o, t)
  if (hasLabel && !o.picked_up_at && !delivered && late(pDue) > 0) {
    out.push({ type: 'not_picked_up', summary: `Label made, no J&T pickup; due ${fmtDayTime(pDue!)} (${fmtDuration(late(pDue))} late)`, lateMs: late(pDue) })
  }
  const sDue = scanDue(o, t)
  if (o.picked_up_at && !delivered && late(sDue) > 0) {
    out.push({ type: 'stuck', summary: `No J&T scan since ${fmtDayTime(o.last_scan_at ?? o.picked_up_at)} (${fmtDuration(late(sDue))} over the ${t.scanGapHours} h target)`, lateMs: late(sDue) })
  }
  if (o.problem_scan_at && !delivered) {
    out.push({ type: 'problem_scan', summary: `J&T problem scan on ${fmtDayTime(o.problem_scan_at)}`, lateMs: 0 })
  }
  const dDue = deliveryDue(o, t)
  if (!delivered && late(dDue) > 0) {
    out.push({ type: 'late_delivery', summary: `Not delivered; due by ${fmtDay(dDue!)} (${o.region === 'east' ? 'East Malaysia' : 'Peninsula'})`, lateMs: late(dDue) })
  }
  return out
}
