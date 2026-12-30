'use client'

// Checkout: Cash (received + exact change, no rounding), Card terminal, Company QR.
// The client id is made once per checkout, so a double tap or a retry never records twice.
import { useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { Check, Clock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatRm, fromSen, toSen } from '@/lib/cm/money'
import type { CmPayment } from '@/lib/cm/client-types'
import { newId } from '@/lib/cm/sync'
import type { Outcome } from './useCmSession'
import { Sheet, parseMoney, rm, useWakeLock } from './ui'

export interface PaySummary {
  subtotal: number
  discountLabel: string | null
  discountAmount: number
  total: number
  /** Gift sets in the sale and the 3-for saving (0 when none). */
  giftSets?: number
  giftSaving?: number
}

const PAY_LABEL: Record<CmPayment, string> = { cash: 'Cash', card: 'Card terminal', qr: 'Company QR' }

export function PaymentSheet({ summary, onSubmit, onClose, onDone }: {
  summary: PaySummary
  onSubmit: (clientId: string, payment: CmPayment, cashReceived: number | null) => Promise<Outcome>
  onClose: () => void
  onDone: () => void
}) {
  const [method, setMethod] = useState<CmPayment>('cash')
  const [cashText, setCashText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [qrFull, setQrFull] = useState(false)
  const [done, setDone] = useState<{ queued: boolean; total: number; change: number | null; payment: CmPayment } | null>(null)
  const clientId = useRef(newId())
  useWakeLock(qrFull)

  const total = summary.total
  const received = parseMoney(cashText)
  const enough = received !== null && toSen(received) >= toSen(total)
  const change = enough && received !== null ? fromSen(toSen(received) - toSen(total)) : null

  const quick = useMemo(() => {
    const opts = [total]
    for (const note of [10, 20, 50, 100]) {
      if (note >= total && !opts.includes(note)) opts.push(note)
    }
    return opts.slice(0, 4)
  }, [total])

  async function complete() {
    if (busy) return
    if (method === 'cash' && !enough) return
    setBusy(true)
    setError(null)
    const out = await onSubmit(clientId.current, method, method === 'cash' && received !== null ? received : null)
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    const serverTotal = out.state === 'done' && typeof out.data.total === 'number' ? out.data.total : total
    const serverChange = method === 'cash' && received !== null ? fromSen(toSen(received) - toSen(serverTotal)) : null
    setDone({ queued: out.state === 'queued', total: serverTotal, change: serverChange, payment: method })
  }

  if (done) {
    return (
      <div className="fixed inset-0 z-50 bg-white flex flex-col items-center justify-center px-6 text-center">
        <span className={cn('w-20 h-20 rounded-full flex items-center justify-center', done.queued ? 'bg-amber-400' : 'bg-[#008060]')}>
          {done.queued ? <Clock className="w-10 h-10 text-white" /> : <Check className="w-10 h-10 text-white" strokeWidth={3} />}
        </span>
        <h2 className="text-2xl font-bold text-gray-900 mt-5">{done.queued ? 'Saved on this phone' : 'Sale complete'}</h2>
        <p className="text-gray-500 mt-1">{rm(done.total)} · {PAY_LABEL[done.payment]}</p>
        {done.queued && <p className="text-sm text-amber-700 mt-2 max-w-xs">It sends automatically when you are back online.</p>}
        {done.payment === 'cash' && done.change !== null && (
          <div className="mt-6 rounded-2xl bg-yellow-50 px-8 py-4">
            <p className="text-sm text-gray-600">Change to give</p>
            <p className="text-4xl font-extrabold text-gray-900 tabular-nums">{formatRm(done.change)}</p>
          </div>
        )}
        <button onClick={onDone} className="mt-10 w-full max-w-sm h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base">New sale</button>
      </div>
    )
  }

  return (
    <Sheet title="Payment" onClose={() => !busy && onClose()}>
      <div className="text-center py-2">
        <p className="text-sm text-gray-500">Total to pay</p>
        <p className="text-4xl font-extrabold text-gray-900 tabular-nums">{rm(total)}</p>
        {summary.discountLabel && (
          <p className="text-xs text-[#008060] mt-1">{summary.discountLabel} −{rm(summary.discountAmount)} (from {rm(summary.subtotal)})</p>
        )}
        {(summary.giftSets ?? 0) > 0 && (
          <p className="text-xs text-gray-500 mt-1">
            {summary.giftSets} gift set{summary.giftSets === 1 ? '' : 's'}{(summary.giftSaving ?? 0) > 0 ? ` · 3-for saving −${rm(summary.giftSaving ?? 0)}` : ''}
          </p>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 mt-3">
        {(['cash', 'card', 'qr'] as CmPayment[]).map((m) => (
          <button key={m} onClick={() => { setMethod(m); setError(null) }}
            className={cn('h-14 rounded-xl border-2 font-semibold text-sm', method === m ? 'border-[#008060] bg-green-50 text-[#008060]' : 'border-gray-200 bg-white text-gray-700')}>
            {PAY_LABEL[m]}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {method === 'cash' && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-2">
              {quick.map((v) => (
                <button key={v} onClick={() => setCashText(v.toFixed(2))} className="h-12 rounded-lg bg-white border border-gray-200 text-sm font-semibold active:bg-gray-100">
                  {v === total ? 'Exact' : `RM${v}`}
                </button>
              ))}
            </div>
            <label className="block">
              <span className="text-xs font-medium text-gray-500">Cash received (RM)</span>
              <input inputMode="decimal" value={cashText}
                onChange={(e) => setCashText(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00"
                className="mt-1 w-full h-14 rounded-lg border border-gray-300 px-3 text-2xl font-semibold text-[16px] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#008060]" />
            </label>
            <div className="flex justify-between items-baseline text-base bg-white rounded-lg border border-gray-200 px-3 py-3">
              <span className="text-gray-600">Change</span>
              <span className={cn('text-2xl font-bold tabular-nums', change !== null ? 'text-gray-900' : 'text-gray-300')}>
                {change !== null ? formatRm(change) : '—'}
              </span>
            </div>
            {received !== null && !enough && <p className="text-sm text-red-600">Cash received is less than the total.</p>}
          </div>
        )}

        {method === 'card' && (
          <p className="rounded-lg bg-white border border-gray-200 p-4 text-sm text-gray-700">
            Charge <b>{rm(total)}</b> on the card terminal, then tap <b>Payment received</b>.
          </p>
        )}

        {method === 'qr' && (
          <div className="space-y-3">
            <div className="flex flex-col items-center text-center rounded-lg bg-white border border-gray-200 p-4">
              <p className="text-3xl font-extrabold text-gray-900 tabular-nums">Pay {rm(total)}</p>
              <button type="button" onClick={() => setQrFull(true)} aria-label="Show QR full screen" className="mt-3 rounded-xl bg-white p-2 shadow-[0_0_0_1px_#e5e7eb] active:opacity-80">
                <Image src="/wayne-group-qr.jpg" alt="Wayne Group Holding DuitNow QR" width={260} height={260} className="w-[260px] max-w-full h-auto object-contain" priority />
              </button>
              <p className="mt-2 text-sm font-medium text-gray-700">DuitNow QR · Wayne Group Holding Sdn Bhd</p>
              <p className="text-xs text-gray-400">Tap the QR to show it full screen</p>
            </div>
            <p className="rounded-lg bg-white border border-gray-200 p-4 text-sm text-gray-700">
              Check <b>{rm(total)}</b> has arrived, then tap <b>Payment received</b>.
            </p>
          </div>
        )}
      </div>

      {error && <p className="mt-3 text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}

      <button onClick={complete} disabled={busy || (method === 'cash' && !enough)}
        className="mt-4 w-full h-14 rounded-xl bg-[#008060] active:bg-[#006e52] text-white font-semibold text-base disabled:opacity-40">
        {busy ? 'Recording…' : method === 'cash' ? 'Complete sale' : 'Payment received'}
      </button>

      {qrFull && <QrFullScreen total={total} onClose={() => setQrFull(false)} />}
    </Sheet>
  )
}

function QrFullScreen({ total, onClose }: { total: number; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] bg-white flex flex-col items-center justify-center px-6 text-center" onClick={onClose}>
      <p className="text-5xl font-extrabold text-gray-900 tabular-nums">Pay {rm(total)}</p>
      <Image src="/wayne-group-qr.jpg" alt="Wayne Group Holding DuitNow QR" width={600} height={600} className="mt-6 w-full max-w-[min(90vw,70dvh)] h-auto object-contain" priority />
      <p className="mt-4 text-base font-medium text-gray-700">DuitNow QR · Wayne Group Holding Sdn Bhd</p>
      <p className="mt-6 text-sm text-gray-400">Tap anywhere to close</p>
    </div>
  )
}
