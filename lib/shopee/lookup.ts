// For the future Shopee/TikTok chat CS (NOT wired into the email CS yet): one order's status in a
// few fields plus a short customer-facing line. Read-only, same Shopee calls as the order page.
import type { ShopeeClient } from './client'
import { orderPage, type ShopeeItem, type TrackingEvent } from './orders'
import { fmtMyt, statusLabel, tabOf } from './status'

export interface ShopeeOrderStatus {
  order_sn: string
  status: string
  status_label: string
  items: ShopeeItem[]
  paid_at: number | null
  tracking_no: string | null
  carrier: string | null
  latest_event: TrackingEvent | null
  /** One plain sentence we could say to the buyer. No address, phone or payment details. */
  customer_line: string
}

export function customerLine(s: Omit<ShopeeOrderStatus, 'customer_line'>): string {
  const t = tabOf(s.status)
  const ev = s.latest_event ? ` Latest update (${fmtMyt(s.latest_event.time)}): ${s.latest_event.description}.` : ''
  const track = s.tracking_no ? `${s.carrier ? ` with ${s.carrier}` : ''}, tracking number ${s.tracking_no}` : ''
  if (s.status === 'UNPAID') return `Your order ${s.order_sn} is waiting for payment.`
  if (t === 'to_ship') return `Your order ${s.order_sn} is paid and being packed${s.tracking_no ? track : ''}.${ev}`
  if (t === 'shipped') return `Your order ${s.order_sn} has been shipped${track}.${ev}`
  if (t === 'completed') return `Your order ${s.order_sn} has been delivered and completed.${ev}`
  if (t === 'cancelled') return `Your order ${s.order_sn} is ${s.status === 'IN_CANCEL' ? 'being cancelled' : 'cancelled'}.`
  if (t === 'return') return `Your order ${s.order_sn} has a return/refund in progress.`
  return `Your order ${s.order_sn} status: ${s.status_label}.`
}

/** deps.client: shopeeClientFor(serviceDb) in the app; a mocked client in tests. */
export async function shopeeOrderStatus(orderSn: string, deps: { client: ShopeeClient }): Promise<ShopeeOrderStatus> {
  const d = await orderPage(deps.client, orderSn)
  const base = {
    order_sn: d.order_sn,
    status: d.status,
    status_label: statusLabel(d.status),
    items: d.items,
    paid_at: d.pay_time,
    tracking_no: d.tracking_no,
    carrier: d.shipping_carrier,
    latest_event: d.tracking_events[0] ?? null,
  }
  return { ...base, customer_line: customerLine(base) }
}
