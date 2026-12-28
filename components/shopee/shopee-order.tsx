'use client'

// /admin/shopee/[orderSn] — one Shopee order, read live (read-only). Only three buttons: Copy order
// SN, Copy tracking no, Open in Seller Centre (a link).
import { useCallback, useEffect, useState } from 'react'
import { TrackerLink } from '@/components/orders/tracker-link'
import Link from 'next/link'
import { ArrowLeft, Copy, ExternalLink, Loader2 } from 'lucide-react'
import { MASKED_NOTE, fmtMyt, fmtRm, statusLabel } from '@/lib/shopee/status'
import { ErrorBox, StatusChip, TestBanner, api, btnLight, copyText, sellerCentreLink, type ApiError } from './shared'

interface Item { name: string; variation: string | null; sku: string | null; qty: number; price: number | null }
interface Order {
  order_sn: string; status: string; create_time: number | null; buyer_username: string | null; items: Item[]; total: number | null; currency: string | null; tracking_no: string | null
  pay_time: number | null; payment_method: string | null; shipping_carrier: string | null; shipping_fee: number | null; items_subtotal: number | null
  status_history: { status: string; time: number | null }[]
  recipient: { name: string | null; phone: string | null; address: string | null; masked: boolean }
  tracking_events: { time: number | null; description: string; status: string | null }[]
  logistics_status: string | null; tracking_error: string | null
}

const Row = ({ k, v, id }: { k: string; v: React.ReactNode; id?: string }) => (
  <div className="flex gap-3 py-1 text-sm"><dt className="w-32 shrink-0 text-gray-500">{k}</dt><dd className="min-w-0 break-words" data-testid={id}>{v}</dd></div>
)

export function ShopeeOrder({ orderSn }: { orderSn: string }) {
  const [order, setOrder] = useState<Order | null>(null)
  const [env, setEnv] = useState<string | null>(null)
  const [sellerUrl, setSellerUrl] = useState<string>('')
  const [err, setErr] = useState<ApiError | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const r = await api<{ order: Order; env: string; sellerUrl: string }>(`/api/admin/shopee/orders/${encodeURIComponent(orderSn)}`)
    setLoading(false)
    if (r.data.env) setEnv(r.data.env)
    if (!r.ok) { setErr(r.data as ApiError); return }
    setErr(null); setOrder(r.data.order); setSellerUrl(r.data.sellerUrl)
  }, [orderSn])
  useEffect(() => { void load() }, [load])

  const sn = order?.order_sn ?? orderSn.toUpperCase()
  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-4xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/shopee" className={btnLight} data-testid="shopee-back"><ArrowLeft className="h-4 w-4" /> Shopee orders</Link>
        <h1 className="text-lg font-bold font-mono break-all">{sn}</h1>
        {order && <StatusChip status={order.status} />}
        <TrackerLink channel="shopee" id={sn} />
      </div>
      <TestBanner env={env} />

      {err ? <ErrorBox err={err} onRetry={() => void load()} /> : loading || !order ? (
        <div className="flex items-center gap-2 text-sm text-gray-500 p-4"><Loader2 className="h-4 w-4 animate-spin" /> Loading from Shopee…</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <button data-testid="shopee-copy-sn" className={btnLight} onClick={() => void copyText(order.order_sn, 'Order SN')}><Copy className="h-4 w-4" /> Copy order SN</button>
            <button data-testid="shopee-copy-tracking" className={btnLight} disabled={!order.tracking_no} onClick={() => order.tracking_no && void copyText(order.tracking_no, 'Tracking no')}><Copy className="h-4 w-4" /> Copy tracking no</button>
            <a data-testid="shopee-seller-centre" className={btnLight} href={sellerCentreLink(sellerUrl, order.order_sn)} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" /> Open in Seller Centre</a>
          </div>

          <section className="rounded-xl border bg-white p-3" data-testid="shopee-items">
            <h2 className="font-semibold mb-2">Items</h2>
            <ul className="divide-y">
              {order.items.map((i, n) => (
                <li key={n} className="flex flex-wrap gap-x-3 gap-y-0.5 py-2 text-sm" data-testid="shopee-item">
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
              <Row k="Total" v={<b>{fmtRm(order.total)}</b>} id="shopee-total" />
            </dl>
          </section>

          <section className="rounded-xl border bg-white p-3">
            <h2 className="font-semibold mb-1">Order</h2>
            <dl>
              <Row k="Created" v={fmtMyt(order.create_time)} />
              <Row k="Buyer" v={order.buyer_username ?? '—'} />
              <Row k="Payment" v={order.payment_method ?? '—'} id="shopee-payment" />
              <Row k="Paid" v={fmtMyt(order.pay_time)} />
              <Row k="Status" v={statusLabel(order.status)} />
            </dl>
            {order.status_history.length > 0 && (
              <div className="mt-2" data-testid="shopee-history">
                <h3 className="text-sm font-medium text-gray-700">Status history</h3>
                <ul className="text-sm">{order.status_history.map((h, n) => <li key={n}>{fmtMyt(h.time)} — {statusLabel(h.status)}</li>)}</ul>
              </div>
            )}
          </section>

          <section className="rounded-xl border bg-white p-3" data-testid="shopee-shipping">
            <h2 className="font-semibold mb-1">Shipping</h2>
            <dl>
              <Row k="Carrier" v={order.shipping_carrier ?? '—'} id="shopee-carrier" />
              <Row k="Tracking no" v={<span className="font-mono">{order.tracking_no ?? '—'}</span>} id="shopee-tracking-no" />
              {order.logistics_status && <Row k="Logistics" v={order.logistics_status.replace(/^LOGISTICS_/, '').replace(/_/g, ' ').toLowerCase()} />}
            </dl>
            {order.tracking_error && <p className="text-sm text-gray-600 mt-1">{order.tracking_error}</p>}
            {order.tracking_events.length > 0 && (
              <ol className="mt-2 space-y-1 border-l-2 border-gray-200 pl-3" data-testid="shopee-tracking-events">
                {order.tracking_events.map((e, n) => (
                  <li key={n} className="text-sm" data-testid="shopee-tracking-event"><span className="text-gray-500">{fmtMyt(e.time)}</span> — {e.description}</li>
                ))}
              </ol>
            )}
          </section>

          <section className="rounded-xl border bg-white p-3" data-testid="shopee-recipient">
            <h2 className="font-semibold mb-1">Recipient</h2>
            <dl>
              <Row k="Name" v={order.recipient.name || '—'} />
              <Row k="Phone" v={order.recipient.phone || '—'} />
              <Row k="Address" v={order.recipient.address || '—'} />
            </dl>
            {order.recipient.masked && <p className="text-xs text-gray-500 mt-1" data-testid="shopee-masked-note">{MASKED_NOTE}</p>}
          </section>
        </>
      )}
    </div>
  )
}
