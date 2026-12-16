'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Badge, Card, CmNav, CsvLink, Empty, ErrorBanner, cmFetch, fmtDay, fmtTime, qs, useCmData } from '@/components/admin/central-market/ui'
import { discardNoteOk } from '@/lib/cm/parked'
import { cn } from '@/lib/utils'

type ShiftRef = { business_day: string; status?: string; started_at: string; ended_at?: string | null; owner: string } | null
interface ParkedRow {
  id: string
  client_id: string
  kind: string
  kind_label: string
  can_apply: boolean
  payload: Record<string, unknown>
  summary: string
  staff: string | null
  original_shift_id: string | null
  original_shift: ShiftRef
  refusal_code: string
  refusal_label: string
  refusal_message: string
  device_label: string | null
  made_at: string
  parked_at: string
  status: 'parked' | 'applied' | 'discarded'
  resolved_at: string | null
  resolved_by: string | null
  resolve_note: string | null
  applied_shift_id: string | null
  applied_shift: ShiftRef
  photo_url: string | null
}
interface ParkedData {
  items: ParkedRow[]
  products: Record<string, { sku: string; name: string }>
  open_shift: { id: string; business_day: string; started_at: string; owner: string } | null
  counts: { parked: number }
}

// Parked sync: till actions a phone could never send (their shift closed or was wiped by
// Reset test data, or the PT / mode no longer fit). PTs never delete these; the admin decides.
export default function CmParkedPage() {
  const [test, setTest] = useState(false)
  const scope = test ? 'test' : undefined
  const { data, error, loading, reload } = useCmData<ParkedData>(`/api/admin/cm/parked${qs({ scope })}`)
  const open = data?.items.filter((r) => r.status === 'parked') ?? []
  const done = data?.items.filter((r) => r.status !== 'parked') ?? []

  return (
    <div className="space-y-6">
      <CmNav />
      {test && (
        <div role="status" className="rounded-xl border border-orange-300 bg-orange-50 px-5 py-3 text-sm text-orange-900">
          <span className="font-semibold">TEST DATA — not real.</span> Test PTs&apos; parked items. Applying one touches the test sandbox only. Cleared by Reset test data.
        </div>
      )}
      <Card title="Parked sync items" action={<CsvLink href={`/api/admin/cm/parked${qs({ scope, format: 'csv' })}`} />}>
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
          <p className="text-xs text-gray-500 max-w-2xl">
            Things a PT did on the till that could never reach the server: the shift they were made in had closed (or was wiped by
            Reset test data), or the PT or mode no longer fitted it. The phone sent each one here and let go of it only after it
            was saved. PTs cannot delete them. <strong>Apply</strong> records it on the shift open now (same mode), still stamped
            with the PT who did it; ledger rows say &ldquo;Parked item applied&rdquo;. <strong>Discard</strong> needs a note.
            Sales and end-of-shift counts cannot be applied: their money and counts belong to the shift that closed.
          </p>
          <button onClick={() => setTest((t) => !t)}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-medium', test ? 'bg-orange-500 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
            {test ? 'Showing test data' : 'Show test data'}
          </button>
        </div>
        <ErrorBanner message={error} />
        {loading && !data ? <div className="h-32 bg-gray-100 animate-pulse rounded-lg" /> : data && (
          <div className="space-y-4">
            <p className="text-sm text-gray-700">
              {data.open_shift
                ? <>Apply goes to the open {test ? 'test ' : ''}shift: <strong>{data.open_shift.owner}</strong>, started {fmtTime(data.open_shift.started_at)}.</>
                : <>No {test ? 'test ' : ''}shift is open, so nothing can be applied right now. Discard still works.</>}
            </p>
            {open.length === 0 ? <Empty>Nothing waiting for you.</Empty> : (
              <div className="space-y-3">
                {open.map((r) => <ParkedCard key={r.id} row={r} products={data.products} canApplyNow={Boolean(data.open_shift)} onDone={reload} />)}
              </div>
            )}
          </div>
        )}
      </Card>

      {data && done.length > 0 && (
        <Card title="Resolved">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500 border-b border-gray-100">
                  <th className="py-2 pr-3 font-medium">Made</th>
                  <th className="py-2 pr-3 font-medium">What</th>
                  <th className="py-2 pr-3 font-medium">PT</th>
                  <th className="py-2 pr-3 font-medium">Outcome</th>
                  <th className="py-2 pr-3 font-medium">By</th>
                  <th className="py-2 font-medium">Note</th>
                </tr>
              </thead>
              <tbody>
                {done.map((r) => (
                  <tr key={r.id} className="border-b border-gray-50 align-top">
                    <td className="py-2 pr-3 whitespace-nowrap tabular-nums">{fmtTime(r.made_at)}</td>
                    <td className="py-2 pr-3"><span className="font-medium">{r.kind_label}</span><div className="text-xs text-gray-500">{r.summary}</div></td>
                    <td className="py-2 pr-3">{r.staff ?? '—'}</td>
                    <td className="py-2 pr-3">
                      {r.status === 'applied'
                        ? <><Badge tone="ok">Applied</Badge>{r.applied_shift && <div className="text-xs text-gray-500 mt-1">to {r.applied_shift.owner}&apos;s shift, {fmtDay(r.applied_shift.business_day)}</div>}</>
                        : <Badge tone="neutral">Discarded</Badge>}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{r.resolved_by ?? '—'}<div className="text-xs text-gray-500">{fmtTime(r.resolved_at)}</div></td>
                    <td className="py-2 text-gray-700">{r.resolve_note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}

function ParkedCard({ row, products, canApplyNow, onDone }: {
  row: ParkedRow
  products: ParkedData['products']
  canApplyNow: boolean
  onDone: () => void
}) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'apply' | 'discard' | null>(null)
  const [err, setErr] = useState<string | null>(null)

  async function resolve(action: 'apply' | 'discard') {
    if (action === 'discard' && !discardNoteOk(note)) { setErr('Write a note (at least 3 letters) saying why it is discarded.'); return }
    const what = action === 'apply' ? 'Apply this to the open shift now?' : 'Discard this item? It stays on record with your note.'
    if (!window.confirm(what)) return
    setBusy(action)
    setErr(null)
    try {
      await cmFetch(`/api/admin/cm/parked/${row.id}`, { method: 'POST', body: JSON.stringify({ action, note: note.trim() || null }) })
      toast.success(action === 'apply' ? 'Applied to the open shift' : 'Discarded')
      onDone()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="text-sm font-semibold text-gray-900">{row.kind_label}</span>
          <span className="text-sm text-gray-700"> · {row.summary}</span>
        </div>
        <span className="text-xs text-gray-500">Made {fmtTime(row.made_at)} · parked {fmtTime(row.parked_at)}</span>
      </div>
      <div className="grid gap-1 text-xs text-gray-600 sm:grid-cols-2">
        <p>PT: <span className="text-gray-900">{row.staff ?? 'unknown'}</span></p>
        <p>Why: <span className="text-gray-900">{row.refusal_label}</span></p>
        <p>Original shift: <span className="text-gray-900">{row.original_shift
          ? `${row.original_shift.owner}, ${fmtDay(row.original_shift.business_day)} (${row.original_shift.status})`
          : row.original_shift_id ? 'no longer exists (wiped)' : '—'}</span></p>
        <p>Device: <span className="text-gray-900">{row.device_label ?? '—'}</span></p>
      </div>
      <Details row={row} products={products} />
      {row.photo_url && (
        <a href={row.photo_url} target="_blank" rel="noreferrer" className="inline-block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={row.photo_url} alt="Photo the PT took" className="h-24 w-24 object-cover rounded-lg border border-gray-200" />
        </a>
      )}
      {!row.can_apply && (
        <p className="text-xs text-gray-600">
          {row.kind === 'sale'
            ? 'A sale cannot be applied: its money belongs to the shift that closed. Check the drawer and that shift, then discard with a note (for example "cash already in drawer, recorded in shift note").'
            : 'An end-of-shift count cannot be applied to another shift. Discard it with a note.'}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-gray-500 flex-1 min-w-[200px]">Note {row.can_apply ? '(required to discard)' : '(required)'}
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
            placeholder={row.kind === 'sale' ? 'cash already in drawer, recorded in shift note' : 'Why'}
            className="block w-full mt-1 h-9 px-3 rounded-lg border border-gray-200 text-sm" />
        </label>
        {row.can_apply && (
          <button onClick={() => resolve('apply')} disabled={busy !== null || !canApplyNow}
            title={canApplyNow ? undefined : 'No shift is open'}
            className="h-9 px-4 rounded-lg bg-[#0A0A0A] text-white text-sm font-medium disabled:opacity-40">
            {busy === 'apply' ? 'Applying…' : 'Apply to open shift'}
          </button>
        )}
        <button onClick={() => resolve('discard')} disabled={busy !== null}
          className="h-9 px-4 rounded-lg border border-red-200 text-red-700 text-sm font-medium disabled:opacity-40">
          {busy === 'discard' ? 'Discarding…' : 'Discard'}
        </button>
      </div>
      <ErrorBanner message={err} />
    </div>
  )
}

/** What the PT did, line by line (admin view, so quantities are shown). */
function Details({ row, products }: { row: ParkedRow; products: ParkedData['products'] }) {
  const p = row.payload
  const name = (id: unknown) => {
    const pr = typeof id === 'string' ? products[id] : undefined
    return pr ? `${pr.sku} · ${pr.name}` : String(id ?? '?')
  }
  const lines = (key: string) => (Array.isArray(p[key]) ? (p[key] as { product_id?: string; qty?: number; zone?: string }[]) : [])
  const list = (rows: { product_id?: string; qty?: number; zone?: string }[]) => (
    <ul className="text-xs text-gray-700 list-disc pl-5">
      {rows.map((l, i) => <li key={i}>{name(l.product_id)} ×{l.qty ?? '?'}{l.zone ? ` (${l.zone})` : ''}</li>)}
    </ul>
  )
  switch (row.kind) {
    case 'refill':
      return <div><p className="text-xs font-medium text-gray-700">Back → Display</p>{list(lines('items'))}</div>
    case 'incoming':
      return <div><p className="text-xs font-medium text-gray-700">Into back stock ({String(p.source ?? '')})</p>{list(lines('items'))}</div>
    case 'writeoff':
      return <div>{list([{ product_id: p.product_id as string, qty: p.qty as number, zone: p.zone as string }])}
        <p className="text-xs text-gray-600">Reason: {String(p.reason ?? '')}{p.note ? ` — ${String(p.note)}` : ''}</p></div>
    case 'exchange':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <div><p className="text-xs font-medium text-gray-700">Customer: {String(p.customer_name ?? '')}</p><p className="text-xs text-gray-600">Returned</p>{list(lines('returned'))}</div>
          <div><p className="text-xs text-gray-600 mt-4">Given</p>{list(lines('given'))}</div>
        </div>
      )
    case 'void':
      return <p className="text-xs text-gray-700">Reason: {String(p.reason ?? '')}</p>
    case 'sale': {
      const cart = Array.isArray(p.lines) ? (p.lines as { key?: string; qty?: number }[]) : []
      return <p className="text-xs text-gray-700">Paid by {String(p.payment ?? '')} · {cart.reduce((s, l) => s + (l.qty ?? 0), 0)} item(s)</p>
    }
    default:
      return null
  }
}
