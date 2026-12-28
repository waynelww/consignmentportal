'use client'

// /admin/tiktok/[orderId] — one TikTok Shop order, read live (read-only). Only three buttons: Copy
// order id, Copy tracking no, Open in TikTok Seller Center (a link).
import { useCallback, useEffect, useState } from 'react'
import { TrackerLink } from '@/components/orders/tracker-link'
import Link from 'next/link'
import { ArrowLeft, Copy, ExternalLink, Loader2 } from 'lucide-react'
import { MASKED_NOTE, fmtMyt, fmtRm, statusLabel } from '@/lib/tiktok/status'
import { ErrorBox, StatusChip, api, btnLight, copyText, sellerCenterLink, type ApiError } from './shared'

interface Item { name: string; variation: string | null; sku: string | null; qty: number; price: number | null }
interface Order {
  order_id: string; status: string; create_time: number | null; buyer_name: string | null; items: Item[]; total: number | null; currency: string | null; tracking_no: string | null
  update_time: number | null; paid_time: number | null; payment_method: string | null; payment_status: string; is_cod: boolean
  items_subtotal: number | null; shipping_fee: number | null; discount: number | null
  shipping_provider: string | null; delivery_option: string | null; buyer_message: string | null; cancel_reason: string | null
  recipient: { name: string | null; phone: string | null; address: string | null; masked: boolean }
  tracking_events: { time: number | null; description: string }[]
  tracking_error: string | null
}

const Row = ({ k, v, id }: { k: string; v: React.ReactNode; id?: string }) => (
  <div className="flex gap-3 py-1 text-sm"><dt className="w-32 shrink-0 text-gray-500">{k}</dt><dd className="min-w-0 break-words" data-testid={id}>{v}</dd></div>
)

export function TikTokOrder({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<Order | null>(null)
  const [sellerUrl, setSellerUrl] = useState<string>('')
  const [err, setErr] = useState<ApiError | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const r = await api<{ order: Order; sellerUrl: string }>(`/api/admin/tiktok/orders/${encodeURIComponent(orderId)}`)
    setLoading(false)
    if (!r.ok) { setErr(r.data as ApiError); return }
    setErr(null); setOrder(r.data.order); setSellerUrl(r.data.sellerUrl)
  }, [orderId])
  useEffect(() => { void load() }, [load])

  const id = order?.order_id ?? orderId
  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-4xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/tiktok" className={btnLight} data-testid="tiktok-back"><ArrowLeft className="h-4 w-4" /> TikTok orders</Link>
        <h1 className="text-lg font-bold font-mono break-all">{id}</h1>
        {order && <StatusChip status={order.status} />}
        <TrackerLink channel="tiktok" id={id} />
      </div>

      {err ? <ErrorBox err={err} onRetry={() => void load()} /> : loading || !order ? (
        <div className="flex items-center gap-2 text-sm text-gray-500 p-4"><Loader2 className="h-4 w-4 animate-spin" /> Loading from TikTok…</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <button data-testid="tiktok-copy-id" className={btnLight} onClick={() => void copyText(order.order_id, 'Order id')}><Copy className="h-4 w-4" /> Copy order id</button>
            <button data-testid="tiktok-copy-tracking" className={btnLight} disabled={!order.tracking_no} onClick={() => order.tracking_no && void copyText(order.tracking_no, 'Tracking no')}><Copy className="h-4 w-4" /> Copy tracking no</button>
            <a data-testid="tiktok-seller-center" className={btnLight} href={sellerCenterLink(sellerUrl, order.order_id)} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" /> Open in TikTok Seller Center</a>
          </div>

          <section className="rounded-xl border bg-white p-3" data-testid="tiktok-items">
            <h2 className="font-semibold mb-2">Items</h2>
            <ul className="divide-y">
              {order.items.map((i, n) => (
                <li key={n} className="flex flex-wrap gap-x-3 gap-y-0.5 py-2 text-sm" data-testid="tiktok-item">
                  <span className="flex-1 min-w-[12rem] font-medium">{i.name}</span>
                  <span className="text-gray-600">{[i.variation, i.sku].filter(Boolean).join(' · ') || '—'}</span>
                  <span>×{i.qty}</span>
                  <span className="w-24 text-right">{fmtRm(i.price)}</span>
                </li>
              ))}
            </ul>
            <dl className="mt-2 border-t pt-2">
              <Row k="Items" v={fmtRm(order.items_subtotal)} />
              <Row k="Shipping fee" v={fmtRm(order.shipping_fee)} />
              {order.discount != null && <Row k="Discounts" v={`− ${fmtRm(order.discount)}`} />}
              <Row k="Total" v={<b>{fmtRm(order.total)}</b>} id="tiktok-total" />
            </dl>
          </section>

          <section className="rounded-xl border bg-white p-3">
            <h2 className="font-semibold mb-1">Order</h2>
            <dl>
              <Row k="Created" v={fmtMyt(order.create_time)} />
              <Row k="Status" v={statusLabel(order.status)} />
              <Row k="Payment" v={order.payment_status} id="tiktok-payment-status" />
              <Row k="Paid with" v={order.payment_method ?? '—'} id="tiktok-payment" />
              <Row k="Paid" v={fmtMyt(order.paid_time)} />
              {order.buyer_message && <Row k="Buyer note" v={order.buyer_message} />}
              {order.cancel_reason && <Row k="Cancel reason" v={order.cancel_reason} />}
              <Row k="Updated" v={fmtMyt(order.update_time)} />
            </dl>
          </section>

          <section className="rounded-xl border bg-white p-3" data-testid="tiktok-shipping">
            <h2 className="font-semibold mb-1">Shipping</h2>
            <dl>
              <Row k="Provider" v={order.shipping_provider ?? '—'} id="tiktok-carrier" />
              <Row k="Tracking no" v={<span className="font-mono">{order.tracking_no ?? '—'}</span>} id="tiktok-tracking-no" />
              {order.delivery_option && <Row k="Delivery" v={order.delivery_option} />}
            </dl>
            {order.tracking_error && <p className="text-sm text-gray-600 mt-1" data-testid="tiktok-tracking-error">{order.tracking_error}</p>}
            {order.tracking_events.length > 0 && (
              <ol className="mt-2 space-y-1 border-l-2 border-gray-200 pl-3" data-testid="tiktok-tracking-events">
                {order.tracking_events.map((e, n) => (
                  <li key={n} className="text-sm" data-testid="tiktok-tracking-event"><span className="text-gray-500">{fmtMyt(e.time)}</span> — {e.description}</li>
                ))}
              </ol>
            )}
          </section>

          <section className="rounded-xl border bg-white p-3" data-testid="tiktok-recipient">
            <h2 className="font-semibold mb-1">Recipient</h2>
            <dl>
              <Row k="Name" v={order.recipient.name || '—'} />
              <Row k="Phone" v={order.recipient.phone || '—'} />
              <Row k="Address" v={order.recipient.address || '—'} />
            </dl>
            {order.recipient.masked && <p className="text-xs text-gray-500 mt-1" data-testid="tiktok-masked-note">{MASKED_NOTE}</p>}
          </section>
        </>
      )}
    </div>
  )
}
