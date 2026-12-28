'use client'

// /admin/gdex — every GDEX return pickup: status, Refresh status, Cancel (booked only, reason
// required), the conversation and GDEX tracking. No customer address or phone on this page.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ExternalLink, FileText, Loader2, RefreshCw, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import type { PublicPickup } from '@/lib/gdex/pickups'
import { Modal } from '@/components/shared/mobile'
import { api, btnLight, btnRed, dayLabel, GdexBanner, input, PickupChip } from './shared'

type Row = PublicPickup & { tracking_link: string | null }
interface ListData { env: 'test' | 'live' | null; banner: string | null; missing: string[]; host: string | null; pickups: Row[] }

const FILTERS: [string, string][] = [['open', 'Open'], ['picked_up', 'Picked up'], ['cancelled', 'Cancelled'], ['all', 'All']]
const REASONS: Record<string, string> = { change_design: 'Change design', return_refund: 'Return / refund', other: 'Other' }

export function GdexPickups() {
  const [filter, setFilter] = useState('open')
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [data, setData] = useState<ListData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [cancel, setCancel] = useState<Row | null>(null)
  const [reason, setReason] = useState('')

  const load = useCallback(async () => {
    const r = await api<ListData>(`/api/gdex?filter=${filter}&q=${encodeURIComponent(query)}`)
    if (!r.ok) { setErr(r.data.error ?? 'Could not load GDEX pickups'); return }
    setErr(null); setData(r.data)
  }, [filter, query])
  useEffect(() => { void load() }, [load])

  const op = async (row: Row, name: string, body: Record<string, unknown> = {}) => {
    setBusy(`${name}:${row.id}`)
    try {
      const r = await api<{ ok: boolean; message?: string }>(`/api/gdex/${row.id}`, { method: 'POST', body: JSON.stringify({ op: name, ...body }) })
      if (!r.ok || !r.data.ok) toast.error(r.data.error ?? `${name} failed`)
      else if (/call GDEX/i.test(r.data.message ?? '')) toast.warning(r.data.message!, { duration: 20_000 }) // stays: the person must phone GDEX
      else toast.success(r.data.message ?? 'Done')
      await load()
      return r.ok && r.data.ok
    } finally { setBusy(null) }
  }

  return (
    <div className="space-y-3 max-w-5xl" data-testid="gdex-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">GDEX return pickups</h1>
        <Link data-testid="gdex-test-report-link" className={btnLight} href="/admin/gdex/test-report">Test report</Link>
      </div>
      {data && <GdexBanner env={data.env} banner={data.banner} missing={data.missing} />}
      <p className="text-sm text-gray-600">Pickups are prepared and booked from the customer&apos;s conversation (GDEX return pickup card). Status refreshes every 30 minutes for open pickups.</p>
      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex flex-wrap gap-1" role="tablist">
          {FILTERS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={filter === k} data-testid={`gdex-filter-${k}`}
              className={cn(btnLight, filter === k && 'border-black bg-gray-900 text-white hover:bg-gray-900')} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
        <form className="flex gap-1 flex-1 min-w-[14rem]" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()) }}>
          <input data-testid="gdex-search" className={input} placeholder="Order no or CN" value={q} onChange={(e) => setQ(e.target.value)} />
          <button data-testid="gdex-search-go" className={btnLight} type="submit" aria-label="Search"><Search className="h-4 w-4" /></button>
        </form>
      </div>
      {err && <p className="text-sm text-red-700" data-testid="gdex-error">{err}</p>}
      {!data && !err && <p className="text-sm text-gray-500">Loading…</p>}
      {data && data.pickups.length === 0 && <p className="text-sm text-gray-600 rounded-lg border bg-white p-4" data-testid="gdex-empty">No pickups here.</p>}
      <ul className="space-y-2">
        {data?.pickups.map((p) => (
          <li key={p.id} className="rounded-xl border bg-white p-3 space-y-2" data-testid="gdex-row" data-cn={p.consignment_no ?? ''}>
            <div className="flex flex-wrap items-center gap-2">
              <PickupChip status={p.status} label={p.status_label} />
              <b>{p.order_no}</b>
              <span className="text-sm text-gray-600">{REASONS[p.reason] ?? p.reason} · {p.sender_name} · {p.sender_city}</span>
              {p.env === 'test' && <span className="text-xs rounded bg-amber-100 text-amber-900 px-1.5">TEST</span>}
            </div>
            <div className="text-sm text-gray-700 space-y-0.5">
              {p.consignment_no && <p>CN <b data-testid="gdex-row-cn">{p.consignment_no}</b> · pickup {dayLabel(p.pickup_date)}</p>}
              {p.last_status_text && <p className="break-words">GDEX: {p.last_status_text}{p.last_checked_at ? ` (${fmtDayTime(p.last_checked_at)})` : ''}</p>}
              {p.booking_unclear && <p className="text-orange-800">Booking unclear: open the conversation and press Look up booking.</p>}
              {p.status === 'cancelled' && p.cancel_reason && <p className="text-gray-500">Cancelled by {p.cancelled_by}: {p.cancel_reason}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {p.cs_conversation_id && <Link data-testid="gdex-row-conv" className={btnLight} href={`/admin/cs/${p.cs_conversation_id}`}>Conversation</Link>}
              {p.tracking_link && <a data-testid="gdex-row-tracking" className={btnLight} href={p.tracking_link} target="_blank" rel="noreferrer">GDEX tracking <ExternalLink className="h-3 w-3" /></a>}
              {p.has_pdf && <a data-testid="gdex-row-pdf" className={btnLight} href={`/api/gdex/${p.id}/pdf`} target="_blank" rel="noreferrer"><FileText className="h-4 w-4" /> Note</a>}
              {p.consignment_no && !['cancelled', 'delivered'].includes(p.status) && (
                <button data-testid="gdex-row-refresh" className={btnLight} disabled={!!busy} onClick={() => void op(p, 'refresh')}>
                  {busy === `refresh:${p.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Refresh status</button>
              )}
              {p.status === 'booked' && !p.booking_unclear && (
                <button data-testid="gdex-row-cancel" className={btnRed} disabled={!!busy} onClick={() => { setReason(''); setCancel(p) }}>Cancel</button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {cancel && (
        <Modal label="Cancel GDEX pickup" className="max-w-md p-4 space-y-3" onBackdrop={() => setCancel(null)}>
          <h3 className="font-semibold">Cancel GDEX pickup {cancel.consignment_no} ({cancel.order_no})?</h3>
          <label className="block text-sm">Why? (required)
            <textarea data-testid="gdex-row-cancel-reason" className={cn(input, 'mt-1 min-h-20')} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2 justify-end">
            <button data-testid="gdex-row-cancel-back" className={btnLight} onClick={() => setCancel(null)}>Back</button>
            <button data-testid="gdex-row-cancel-ok" className={btnRed} disabled={!!busy || reason.trim().length < 3}
              onClick={async () => { const row = cancel; setCancel(null); await op(row, 'cancel', { reason }) }}>Cancel pickup</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
