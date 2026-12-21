// The two one-line statuses. team_line may name J&T and Flexship. customer_line never mentions
// the warehouse, Flexship, the courier, the system or staff (pinned by scripts/test-order-tracker.ts).
import { checkinSkipped, courierFor, deliveryDue, HAND_LABELS, handKind, labelDue, sentByHandNoTracking, type StageFacts } from './stages'
import { fmtDay, fmtDayTime, fmtDuration, nextBatch } from './time'
import type { Stage, Targets } from './types'

/** Words customer_line must never contain. */
export const CUSTOMER_FORBIDDEN = /warehouse|flexship|courier|j\s*&\s*t|\bjnt\b|j&t|\bsystem\b|\bstaff\b|\bteam\b|\bhub\b|\bgateway\b|\bdepot\b|sorting|\bagent\b|\bbranch\b/i

/**
 * A scan place made safe for customers: a town name only. Drops courier and depot words
 * ("J&T Shah Alam Hub" -> "Shah Alam"). Null when nothing sensible is left.
 */
export function customerPlace(place: string | null | undefined): string | null {
  let p = String(place ?? '')
    .replace(/[【】[\]()]/g, ' ')
    .replace(/j\s*&\s*t(\s*express)?|\bjnt\b/gi, ' ')
    .replace(/\b(hub|gateway|depot|dc|sorting( centre| center)?|centre|center|warehouse|branch|agent|station|dp|sp|outlet)\b/gi, ' ')
    .replace(/[-_/|,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!p || p.length < 2 || /\d{3,}/.test(p)) return null
  if (CUSTOMER_FORBIDDEN.test(p)) return null
  // Title case for shouty place names ("SHAH ALAM" -> "Shah Alam").
  if (p === p.toUpperCase()) p = p.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
  return p
}

export interface LineFacts extends StageFacts {
  last_scan_place: string | null
}

export function teamLine(o: LineFacts, stage: Stage, now: Date, t: Targets): string {
  // No tracking number: placed by hand in Flexship (patch SKUs Flexship refuses, 18 Dec 2026).
  if (stage !== 'cancelled' && sentByHandNoTracking(o)) {
    return `${HAND_LABELS[handKind(o) ?? 'flexship']}, no tracking.${o.shopify_fulfilled_at ? ` Fulfilled in Shopify on ${fmtDay(o.shopify_fulfilled_at)}.` : ''}`
  }
  const line = teamLineBody(o, stage, now, t)
  const hand = handKind(o)
  if (stage === 'cancelled' || !hand) return line
  // Say who did it by hand, and name the right courier.
  const courier = courierFor(o.tracking_no ?? o.shopify_tracking_no) === 'GDEX' ? 'GDEX' : 'J&T'
  return `${HAND_LABELS[hand]}. ${courier === 'GDEX' ? line.replace(/J&T/g, 'GDEX') : line}`
}

function teamLineBody(o: LineFacts, stage: Stage, now: Date, t: Targets): string {
  const lDue = labelDue(o, t)
  const dDue = deliveryDue(o, t)
  const dueTxt = dDue ? `, due by ${fmtDay(dDue)}` : ''
  const lateTxt = dDue && now.getTime() > dDue.getTime() && !o.delivered_at ? ` (LATE by ${fmtDuration(now.getTime() - dDue.getTime())})` : ''
  const place = o.last_scan_place ? `, now in ${o.last_scan_place}` : ''
  switch (stage) {
    case 'placed_paid':
      return `Paid ${o.paid_at ? fmtDayTime(o.paid_at) : ''}, not in Flexship yet. Label due ${lDue ? fmtDayTime(lDue) : 'n/a'}.`
    case 'in_flexship':
      return `In Flexship (${o.flexship_status}${o.flexship_stock_issue ? ', insufficient stock' : ''}). Label due ${lDue ? fmtDayTime(lDue) : 'n/a'}.`
    case 'refused':
      return `Flexship refused it: ${o.flexship_refused_reason}.`
    case 'label': {
      const nb = nextBatch(new Date(Math.max(now.getTime(), new Date(o.label_at ?? now).getTime())), t.dispatchBatches)
      return `Label made${o.label_at ? ` ${fmtDayTime(o.label_at)}` : ''}, waiting for J&T pickup${nb ? ` (next batch ${fmtDayTime(nb)})` : ''}${dueTxt}.${lateTxt}`
    }
    case 'picked_up':
    case 'in_transit':
      return `Picked up by J&T on ${fmtDay(o.picked_up_at!)}${place}${dueTxt}.${lateTxt}`
    case 'out_for_delivery':
      return `Out for delivery with J&T since ${fmtDayTime(o.out_for_delivery_at!)}${dueTxt}.${lateTxt}`
    case 'delivered':
      return `Delivered on ${fmtDay(o.delivered_at!)}. Check-in due ${fmtDay(new Date(new Date(o.delivered_at!).getTime() + t.checkinDays * 86400_000))}.`
    case 'check_in_due':
      return `Delivered on ${fmtDay(o.delivered_at!)}. Check-in is due now.`
    case 'done':
      if (!o.delivered_at) return 'Done.'
      if (!t.checkinEnabled) return `Delivered on ${fmtDay(o.delivered_at!)}.`
      if (checkinSkipped(o, now, t)) return `Delivered on ${fmtDay(o.delivered_at!)}. No check-in (delivered more than ${t.checkinWindowDays} days ago).`
      return `Delivered on ${fmtDay(o.delivered_at!)}, check-in done.`
    case 'cancelled':
      return 'Cancelled or refunded in Shopify.'
  }
}

export function customerLine(o: LineFacts, stage: Stage, now: Date, t: Targets): string {
  const dDue = deliveryDue(o, t)
  const late = dDue ? now.getTime() > dDue.getTime() : false
  const arriving = dDue && !late ? `, arriving by ${fmtDay(dDue)}` : ''
  const lateTxt = late ? " It's taking a little longer than usual, and it's being followed up." : ''
  const place = customerPlace(o.last_scan_place)
  switch (stage) {
    case 'placed_paid':
    case 'in_flexship':
    case 'refused':
    case 'label': {
      const ship = nextBatch(new Date(Math.max(now.getTime(), new Date(o.label_at ?? o.paid_at ?? now).getTime())), t.dispatchBatches)
      const packed = stage === 'label' ? 'Your socks are packed' : "We've got your order and are getting it ready"
      const shipTxt = ship && !late ? ` and should be on the way on ${fmtDay(ship)}` : ''
      return `${packed}${shipTxt}${arriving}.${lateTxt}`
    }
    case 'picked_up':
    case 'in_transit':
      return `Your socks are on the way${place ? `, now in ${place}` : ''}${arriving}.${lateTxt}`
    case 'out_for_delivery':
      return 'Your socks are out for delivery and should reach you today.'
    case 'delivered':
    case 'check_in_due':
    case 'done':
      // Sent by hand with no tracking number: done, but no delivery date to give.
      if (!o.delivered_at) return `Your socks were sent${o.shopify_fulfilled_at ? ` on ${fmtDay(o.shopify_fulfilled_at)}` : ''}.`
      return `Your socks were delivered on ${fmtDay(o.delivered_at)}.`
    case 'cancelled':
      return 'This order was cancelled.'
  }
}
