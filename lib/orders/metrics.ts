// Tracker numbers (pure). "Shipped on time" = label made within the label target (the first
// thing the warehouse controls); "delivered on time" = delivered by the delivery target.
// Orders whose target time has passed without the step count as not on time. Test and
// cancelled orders are left out.
import { deliveryDue, labelDue } from './stages'
import { channelOf, type CaseRow, type Channel, type OrderRow, type Targets } from './types'

export interface TrackerMetrics {
  orders: number
  shippedOnTimePct: number | null
  shippedCounted: number
  avgOrderToLabelMs: number | null
  deliveredOnTimePct: number | null
  deliveredCounted: number
  avgOrderToDeliveredMs: number | null
  openCases: number
  casesOpened: number
  casesResolved: number
  avgResolveMs: number | null
  /** Orders paid in the window, per sales channel (web / tiktok / shopee). */
  ordersByChannel: Record<Channel, number>
}

const t0 = (iso: string | null) => (iso ? new Date(iso).getTime() : NaN)
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const pct = (num: number, den: number) => (den ? Math.round((num / den) * 1000) / 10 : null)

/**
 * Numbers for orders paid in [from, to), and cases opened / resolved in [from, to).
 * `openCases` counts all cases open now.
 */
export function computeMetrics(orders: OrderRow[], cases: CaseRow[], from: Date, to: Date, now: Date, t: Targets): TrackerMetrics {
  const inWindow = orders.filter((o) => {
    const paid = t0(o.paid_at ?? o.placed_at)
    return !o.is_test && !o.shopify_cancelled && paid >= from.getTime() && paid < to.getTime()
  })
  let shippedOnTime = 0
  let shippedCounted = 0
  const toLabel: number[] = []
  let deliveredOnTime = 0
  let deliveredCounted = 0
  const toDelivered: number[] = []
  for (const o of inWindow) {
    const paid = t0(o.paid_at ?? o.placed_at)
    const lDue = labelDue(o, t)!.getTime()
    const label = t0(o.label_at)
    if (!Number.isNaN(label)) {
      shippedCounted++
      if (label <= lDue) shippedOnTime++
      toLabel.push(label - paid)
    } else if (now.getTime() > lDue) {
      shippedCounted++
    }
    const dDue = deliveryDue(o, t)!.getTime()
    const delivered = t0(o.delivered_at)
    if (!Number.isNaN(delivered)) {
      deliveredCounted++
      if (delivered <= dDue) deliveredOnTime++
      toDelivered.push(delivered - paid)
    } else if (now.getTime() > dDue) {
      deliveredCounted++
    }
  }
  const ordersByChannel: Record<Channel, number> = { web: 0, tiktok: 0, shopee: 0 }
  for (const o of inWindow) ordersByChannel[channelOf(o.channel)]++
  const opened = cases.filter((c) => t0(c.opened_at) >= from.getTime() && t0(c.opened_at) < to.getTime())
  const resolved = cases.filter((c) => c.resolved_at && t0(c.resolved_at) >= from.getTime() && t0(c.resolved_at) < to.getTime())
  return {
    orders: inWindow.length,
    shippedOnTimePct: pct(shippedOnTime, shippedCounted),
    shippedCounted,
    avgOrderToLabelMs: avg(toLabel),
    deliveredOnTimePct: pct(deliveredOnTime, deliveredCounted),
    deliveredCounted,
    avgOrderToDeliveredMs: avg(toDelivered),
    openCases: cases.filter((c) => c.status === 'open' || c.status === 'acknowledged').length,
    casesOpened: opened.length,
    casesResolved: resolved.length,
    avgResolveMs: avg(resolved.map((c) => t0(c.resolved_at) - t0(c.opened_at))),
    ordersByChannel,
  }
}
