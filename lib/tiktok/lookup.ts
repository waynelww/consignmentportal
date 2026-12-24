// For the future TikTok/Shopee chat CS on the Mac mini (NOT wired into the email CS): one order's status
// in a few fields plus a short customer-facing line. Read-only, same TikTok calls as the order page.
// Same shape as shopeeOrderStatus (order_sn → order_id).
import type { TikTokClient } from './client'
import { orderPage, type TikTokItem, type TrackingEvent } from './orders'
import { fmtMyt, statusLabel, tabOf } from './status'

export interface TikTokOrderStatus {
  order_id: string
  status: string
  status_label: string
  items: TikTokItem[]
  paid_at: number | null
  tracking_no: string | null
  carrier: string | null
  latest_event: TrackingEvent | null
  /** One plain sentence we could say to the buyer. No address, phone or payment details. */
  customer_line: string
}

export function customerLine(s: Omit<TikTokOrderStatus, 'customer_line'>): string {
  const t = tabOf(s.status)
  const id = s.order_id
  const ev = s.latest_event ? ` Latest update (${fmtMyt(s.latest_event.time)}): ${s.latest_event.description}.` : ''
  const track = s.tracking_no ? `${s.carrier ? ` with ${s.carrier}` : ''}, tracking number ${s.tracking_no}` : ''
  if (t === 'unpaid') return `Your order ${id} is waiting for payment.`
  if (t === 'awaiting_shipment') return `Your order ${id} is paid and being packed.`
  if (t === 'awaiting_collection') return `Your order ${id} is packed and waiting for the courier to collect it${track}.${ev}`
  if (t === 'in_transit') return `Your order ${id} is on the way${track}.${ev}`
  if (t === 'delivered') return `Your order ${id} has been delivered${track}.${ev}`
  if (t === 'completed') return `Your order ${id} has been delivered and completed.${ev}`
  if (t === 'cancelled') return `Your order ${id} is cancelled.`
  return `Your order ${id} status: ${s.status_label}.`
}

/** deps.client: tiktokClientFor(serviceDb) in the app; a mocked client in tests. */
export async function tiktokOrderStatus(orderId: string, deps: { client: TikTokClient }): Promise<TikTokOrderStatus> {
  const d = await orderPage(deps.client, orderId)
  const base = {
    order_id: d.order_id,
    status: d.status,
    status_label: statusLabel(d.status),
    items: d.items,
    paid_at: d.paid_time,
    tracking_no: d.tracking_no,
    carrier: d.shipping_provider,
    latest_event: d.tracking_events[0] ?? null,
  }
  return { ...base, customer_line: customerLine(base) }
}
