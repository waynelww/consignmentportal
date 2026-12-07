'use client'

// Void a sale from THIS open shift, with a reason. The server enforces the shift rule.
// The list is the sales recorded on this phone: the server has no list endpoint for
// today's sales yet, so sales rung on another device are not shown here.
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import type { QueueItem, SaleRecord, VoidPayload } from '@/lib/cm/client-types'
import type { Outcome } from './useCmSession'
import { Banner, FullScreen, Sheet, rm, timeLabel } from './ui'

const REASONS = ['Wrong item rung up', 'Customer changed mind', 'Duplicate entry', 'Price or discount error']

export function Void({ sales, queue, openShiftId, online, onBack, onVoid }: {
  sales: SaleRecord[]
  queue: QueueItem[]
  openShiftId: string
  online: boolean
  onBack: () => void
  onVoid: (sale: SaleRecord, reason: string) => Promise<Outcome>
}) {
  const [target, setTarget] = useState<SaleRecord | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rows = useMemo(() => sales.filter((s) => s.shiftId === openShiftId).sort((a, b) => b.createdAt - a.createdAt), [sales, openShiftId])
  const saleQueue = useMemo(() => new Map(queue.filter((q) => q.kind === 'sale').map((q) => [q.id, q])), [queue])
  const voidPending = useMemo(() => new Set(
    queue.filter((q) => q.kind === 'void' && q.status === 'pending').map((q) => (q.payload as VoidPayload).sale_id),
  ), [queue])

  function statusOf(s: SaleRecord): { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } {
    if (s.voided) return { label: 'Voided', tone: 'muted' }
    if (s.saleId && voidPending.has(s.saleId)) return { label: 'Void waiting to sync', tone: 'warn' }
    const q = saleQueue.get(s.client_id)
    if (q?.status === 'needs_attention') return { label: `Needs attention: ${q.message ?? ''}`, tone: 'bad' }
    if (q) return { label: 'Waiting to sync', tone: 'warn' }
    return { label: 'Synced', tone: 'ok' }
  }

  async function confirm() {
    if (!target || busy) return
    const r = reason.trim()
    if (!r) { setError('A reason is required.'); return }
    setBusy(true)
    setError(null)
    const out = await onVoid(target, r)
    setBusy(false)
    if (out.state === 'refused') { setError(out.message); return }
    toast.success(out.state === 'queued' ? 'Void saved on this phone. It sends when online.' : 'Sale voided')
    setTarget(null)
    setReason('')
  }

  return (
    <FullScreen title="Void a sale" onBack={onBack}>
      <div className="p-3 space-y-2 pb-10">
        <p className="text-xs text-gray-500 px-1">Only sales from the open shift can be voided here. Tap a sale to void it.</p>
        {!online && <Banner tone="info">Offline. The void is saved on this phone and sent when online.</Banner>}
        {rows.length === 0 && <p className="text-center text-sm text-gray-400 py-16">No sales on this phone in the open shift.</p>}
        {rows.map((s) => {
          const st = statusOf(s)
          const canVoid = Boolean(s.saleId) && !s.voided && !voidPending.has(s.saleId ?? '')
          return (
            <button key={s.client_id} disabled={!canVoid} onClick={() => { setTarget(s); setError(null) }}
              className={cn('w-full text-left bg-white rounded-xl border border-gray-200 p-3 active:bg-gray-50 disabled:opacity-60', s.voided && 'line-through')}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-bold text-gray-900">{s.saleNo ? `Sale #${s.saleNo}` : 'New sale'} · {timeLabel(s.createdAt)}</span>
                <span className="text-sm font-bold tabular-nums">{rm(s.total)}</span>
              </div>
              <p className="text-xs text-gray-500 truncate">{s.lines.map((l) => `${l.qty} × ${l.name}`).join(', ')} · {s.payment}</p>
              <p className={cn('text-xs font-semibold mt-1', st.tone === 'ok' ? 'text-emerald-700' : st.tone === 'warn' ? 'text-amber-700' : st.tone === 'bad' ? 'text-red-700' : 'text-gray-400')}>{st.label}</p>
            </button>
          )
        })}
      </div>

      {target && (
        <Sheet title={`Void ${target.saleNo ? `sale #${target.saleNo}` : 'this sale'}`} onClose={() => !busy && setTarget(null)}>
          <p className="text-sm text-gray-700 mb-3">{rm(target.total)} · {target.payment} · {target.lines.map((l) => `${l.qty} × ${l.name}`).join(', ')}</p>
          <p className="text-xs font-medium text-gray-500 mb-2">Reason (required)</p>
          <div className="flex flex-wrap gap-2 mb-3">
            {REASONS.map((r) => (
              <button key={r} onClick={() => setReason(r)} className={cn('h-10 px-3 rounded-full text-sm border', reason === r ? 'bg-gray-900 text-white border-gray-900' : 'bg-white border-gray-200')}>{r}</button>
            ))}
          </div>
          <input value={reason} onChange={(e) => setReason(e.target.value.slice(0, 200))} placeholder="Or type the reason"
            className="w-full h-12 rounded-lg border border-gray-300 px-3 text-[16px] focus:outline-none focus:ring-2 focus:ring-[#008060]" />
          {error && <p className="mt-3 text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
          <button onClick={confirm} disabled={busy || !reason.trim()}
            className="mt-4 w-full h-14 rounded-xl bg-red-600 active:bg-red-700 text-white font-semibold text-base disabled:opacity-40">
            {busy ? 'Voiding…' : 'Void this sale'}
          </button>
        </Sheet>
      )}
    </FullScreen>
  )
}
