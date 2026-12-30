'use client'

// Central Market admin: damaged-sock write-offs and online exchanges. Used by the
// Write-offs and Exchanges tabs and by the shift detail page (one shift).
// Photos are short-lived signed URLs from the admin API (private bucket).
// Neither is a sale: no money is shown here and none of this feeds a sales figure.
import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { X } from 'lucide-react'
import {
  BTN_DARK, BTN_LINE, Badge, Card, CsvLink, Empty, ErrorBanner, INPUT, TABLE_WRAP, TD, TH, cmFetch, fmtDay, fmtTime, qs, useCmData, KLink,
} from './ui'
import { ResponsiveTable } from '@/components/shared/mobile'

export interface WriteoffRow {
  id: string; created_at: string; business_day: string; shift_id: string; staff_id: string; staff: string
  sku: string; name: string; qty: number; qty_taken: number; zone: 'display' | 'back'; reason: string; reason_label: string
  note: string | null; photo_url: string | null; offline: boolean; flagged: boolean
  voided_at: string | null; void_reason: string | null; voided_by: string | null
}
export interface ExchangeRow {
  id: string; created_at: string; business_day: string; shift_id: string; staff_id: string; staff: string
  customer_name: string; customer_phone: string | null; note: string | null; photo_url: string | null; offline: boolean; flagged: boolean
  returned: { sku: string; name: string; qty: number }[]
  given: { sku: string; name: string; qty: number; zone: string | null; qty_taken: number }[]
  pairs: number; voided_at: string | null; void_reason: string | null; voided_by: string | null
}
interface Flag { shift_id: string; staff_id: string; staff: string; business_day: string; count: number }
type Totals = { key: string; records: number; pairs: number }
export interface WriteoffData { threshold: number; rows: WriteoffRow[]; flags: Flag[]; totals: { pairs: number; records: number; voided: number; by_pt: Totals[]; by_reason: Totals[] } }
export interface ExchangeData { threshold: number; rows: ExchangeRow[]; flags: Flag[]; totals: { pairs: number; records: number; voided: number; by_pt: Totals[] } }

/** Thumbnail that opens the full photo. */
export function PhotoThumb({ url }: { url: string | null }) {
  const [open, setOpen] = useState(false)
  if (!url) return <span className="text-xs text-gray-400">No photo</span>
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="block w-12 h-12 rounded-lg overflow-hidden border border-gray-200 bg-gray-50" aria-label="Open photo">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" className="w-full h-full object-cover" />
      </button>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setOpen(false)}>
          <button className="absolute top-4 right-4 text-white" aria-label="Close"><X size={24} /></button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="" className="max-w-full max-h-full object-contain rounded-lg" />
        </div>
      )}
    </>
  )
}

/** Void with a reason. By default the stock goes back to the zone it came from (write-offs, exchanges). */
export function VoidButton({ url, what, onDone, doneText, help }: {
  url: string; what: string; onDone: () => void
  /** Toast after a void. Default: "<what> voided. Stock put back." */
  doneText?: string
  /** Line under the reason box. */
  help?: string
}) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (reason.trim().length < 3) { toast.error('Write a reason (3+ letters)'); return }
    setBusy(true)
    try {
      await cmFetch(url, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) })
      toast.success(doneText ?? `${what} voided. Stock put back.`)
      setOpen(false)
      onDone()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Void failed')
    } finally {
      setBusy(false)
    }
  }
  if (!open) return <button onClick={() => setOpen(true)} className="text-xs text-red-600 hover:underline">Void</button>
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5 min-w-[220px]">
      <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the void" className={INPUT} />
      <p className="text-[11px] text-gray-500 whitespace-normal">{help ?? "Puts the pairs back into the zone they came from. If a count has run since, check that shift's variance first."}</p>
      <div className="flex gap-1.5">
        <button disabled={busy} className={BTN_DARK}>{busy ? 'Voiding…' : 'Void'}</button>
        <button type="button" onClick={() => setOpen(false)} className={BTN_LINE}>Cancel</button>
      </div>
    </form>
  )
}

function FlagList({ flags, threshold, what }: { flags: Flag[]; threshold: number; what: string }) {
  if (flags.length === 0) return null
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="font-medium">Flagged: more than {threshold} {what} by one PT in one shift</p>
      <ul className="mt-1 list-disc pl-5">
        {flags.map((f) => <li key={`${f.shift_id}${f.staff_id}`}>{f.staff} · {fmtDay(f.business_day)} · {f.count} {what}</li>)}
      </ul>
    </div>
  )
}

function TotalsTable({ title, rows, keyLabel }: { title: string; rows: Totals[]; keyLabel: string }) {
  return (
    <div>
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-gray-400">None</p> : (
        <div className={TABLE_WRAP}>
          <ResponsiveTable stickyFirstColumn><table className="w-full">
            <thead className="bg-gray-50"><tr><th className={TH}>{keyLabel}</th><th className={TH}>Records</th><th className={TH}>Pairs</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.key} className="border-t border-gray-100"><td className={TD}>{r.key || '—'}</td><td className={TD}>{r.records}</td><td className={TD}>{r.pairs}</td></tr>)}</tbody>
          </table></ResponsiveTable>
        </div>
      )}
    </div>
  )
}

export function WriteoffTable({ data, onChanged, showShift = true }: { data: WriteoffData; onChanged: () => void; showShift?: boolean }) {
  return (
    <div className="space-y-4">
      <FlagList flags={data.flags} threshold={data.threshold} what="write-offs" />
      {data.rows.length === 0 ? <Empty>No write-offs.</Empty> : (
        <div className={TABLE_WRAP}>
          <ResponsiveTable stickyFirstColumn><table className="w-full">
            <thead className="bg-gray-50">
              <tr>
                <th className={TH}>Photo</th><th className={TH}>When</th><th className={TH}>PT</th>{showShift && <th className={TH}>Shift</th>}
                <th className={TH}>SKU</th><th className={TH}>Pairs</th><th className={TH}>Zone</th><th className={TH}>Reason</th><th className={TH}></th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className={`border-t border-gray-100 align-top ${r.voided_at ? 'opacity-60' : ''}`}>
                  <td className={TD}><PhotoThumb url={r.photo_url} /></td>
                  <td className={TD}>{fmtTime(r.created_at)}{r.offline && <span className="block text-[11px] text-gray-400">sent offline</span>}</td>
                  <td className={TD}>{r.staff}{r.flagged && !r.voided_at && <span className="ml-1"><Badge tone="warn">Flagged</Badge></span>}</td>
                  {showShift && <td className={TD}><KLink className="underline text-xs" href={`/admin/central-market/shifts/${r.shift_id}`}>{fmtDay(r.business_day)}</KLink></td>}
                  <td className={TD}><span className="font-mono">{r.sku}</span><span className="block text-[11px] text-gray-400 max-w-[220px] truncate">{r.name}</span></td>
                  <td className={TD}>{r.qty}{r.qty_taken < r.qty && <span className="block text-[11px] text-amber-700">{r.qty - r.qty_taken} not in stock on sync</span>}</td>
                  <td className={TD}>{r.zone === 'display' ? 'Display' : 'Back'}</td>
                  <td className={`${TD} whitespace-normal min-w-[160px]`}>{r.reason_label}{r.note && <span className="block text-xs text-gray-500">{r.note}</span>}</td>
                  <td className={TD}>
                    {r.voided_at
                      ? <span className="text-xs text-gray-500 whitespace-normal block min-w-[140px]"><Badge tone="neutral">Voided</Badge> {r.void_reason}{r.voided_by ? ` · ${r.voided_by}` : ''}</span>
                      : <VoidButton url={`/api/admin/cm/writeoffs/${r.id}/void`} what="Write-off" onDone={onChanged} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></ResponsiveTable>
        </div>
      )}
    </div>
  )
}

export function ExchangeTable({ data, onChanged, showShift = true }: { data: ExchangeData; onChanged: () => void; showShift?: boolean }) {
  const list = (ls: { sku: string; qty: number; zone?: string | null }[]) => ls.map((l) => `${l.sku} ×${l.qty}${l.zone ? ` (${l.zone})` : ''}`).join(', ')
  return (
    <div className="space-y-4">
      <FlagList flags={data.flags} threshold={data.threshold} what="exchanges" />
      {data.rows.length === 0 ? <Empty>No online exchanges.</Empty> : (
        <div className={TABLE_WRAP}>
          <ResponsiveTable stickyFirstColumn><table className="w-full">
            <thead className="bg-gray-50">
              <tr>
                <th className={TH}>Photo</th><th className={TH}>When</th><th className={TH}>PT</th>{showShift && <th className={TH}>Shift</th>}
                <th className={TH}>Customer</th><th className={TH}>Returned</th><th className={TH}>Given</th><th className={TH}>Note</th><th className={TH}></th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className={`border-t border-gray-100 align-top ${r.voided_at ? 'opacity-60' : ''}`}>
                  <td className={TD}><PhotoThumb url={r.photo_url} /></td>
                  <td className={TD}>{fmtTime(r.created_at)}{r.offline && <span className="block text-[11px] text-gray-400">sent offline</span>}</td>
                  <td className={TD}>{r.staff}{r.flagged && !r.voided_at && <span className="ml-1"><Badge tone="warn">Flagged</Badge></span>}</td>
                  {showShift && <td className={TD}><KLink className="underline text-xs" href={`/admin/central-market/shifts/${r.shift_id}`}>{fmtDay(r.business_day)}</KLink></td>}
                  <td className={TD}>{r.customer_name}{r.customer_phone && <span className="block text-xs text-gray-500">{r.customer_phone}</span>}</td>
                  <td className={`${TD} whitespace-normal min-w-[140px] font-mono text-xs`}>{list(r.returned)}</td>
                  <td className={`${TD} whitespace-normal min-w-[160px] font-mono text-xs`}>
                    {list(r.given)}
                    {r.given.some((g) => g.qty_taken < g.qty) && <span className="block font-sans text-[11px] text-amber-700">Some pairs were not in stock on sync</span>}
                  </td>
                  <td className={`${TD} whitespace-normal min-w-[140px] text-xs`}>{r.note ?? ''}</td>
                  <td className={TD}>
                    {r.voided_at
                      ? <span className="text-xs text-gray-500 whitespace-normal block min-w-[140px]"><Badge tone="neutral">Voided</Badge> {r.void_reason}{r.voided_by ? ` · ${r.voided_by}` : ''}</span>
                      : <VoidButton url={`/api/admin/cm/exchanges/${r.id}/void`} what="Exchange" onDone={onChanged} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></ResponsiveTable>
        </div>
      )}
    </div>
  )
}

export function WriteoffTotals({ data }: { data: WriteoffData }) {
  return (
    <div className="grid md:grid-cols-2 gap-4">
      <TotalsTable title="By PT" rows={data.totals.by_pt} keyLabel="PT" />
      <TotalsTable title="By reason" rows={data.totals.by_reason} keyLabel="Reason" />
    </div>
  )
}

export function ExchangeTotals({ data }: { data: ExchangeData }) {
  return <TotalsTable title="By PT" rows={data.totals.by_pt} keyLabel="PT" />
}

/** Edit one flag threshold ("more than N in one shift"). */
export function ThresholdEditor({ field, value, onSaved }: { field: 'writeoff_flag_threshold' | 'exchange_flag_threshold'; value: number; onSaved: () => void }) {
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = text ?? String(value)
  async function save(e: FormEvent) {
    e.preventDefault()
    const n = Number(shown)
    if (!Number.isInteger(n) || n < 0 || n > 99) { toast.error('Enter a whole number 0–99'); return }
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/settings', { method: 'PUT', body: JSON.stringify({ [field]: n }) })
      toast.success('Saved')
      setText(null)
      onSaved()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={save} className="flex items-end gap-2">
      <label className="text-xs text-gray-500">Flag a PT with more than
        <input inputMode="numeric" value={shown} onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 2))} className={`${INPUT} block mt-1 w-20`} />
      </label>
      <span className="text-xs text-gray-500 pb-2">in one shift</span>
      <button disabled={busy || text === null} className={BTN_LINE}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  )
}

/** Write-offs and exchanges for one shift (shift detail page). */
export function ShiftWriteoffsExchanges({ shiftId, test }: { shiftId: string; test: boolean }) {
  const scope = test ? 'test' : undefined
  const w = useCmData<WriteoffData>(`/api/admin/cm/writeoffs${qs({ shift_id: shiftId, scope })}`)
  const x = useCmData<ExchangeData>(`/api/admin/cm/exchanges${qs({ shift_id: shiftId, scope })}`)
  return (
    <>
      <Card title={`Damaged-sock write-offs${w.data ? ` · ${w.data.totals.pairs} pair${w.data.totals.pairs === 1 ? '' : 's'}` : ''}`}
        action={<CsvLink href={`/api/admin/cm/writeoffs${qs({ shift_id: shiftId, scope, format: 'csv' })}`} />}>
        <p className="text-xs text-gray-500 mb-3">Not sales: no money, and already in this shift&apos;s expected count.</p>
        <ErrorBanner message={w.error} />
        {w.data ? <WriteoffTable data={w.data} onChanged={w.reload} showShift={false} /> : !w.error && <div className="h-16 bg-gray-100 animate-pulse rounded-lg" />}
      </Card>
      <Card title={`Online exchanges${x.data ? ` · ${x.data.totals.pairs} pair${x.data.totals.pairs === 1 ? '' : 's'} given` : ''}`}
        action={<CsvLink href={`/api/admin/cm/exchanges${qs({ shift_id: shiftId, scope, format: 'csv' })}`} />}>
        <p className="text-xs text-gray-500 mb-3">Not sales: no money. Given pairs are in the expected count; returned pairs are not put back into stock.</p>
        <ErrorBanner message={x.error} />
        {x.data ? <ExchangeTable data={x.data} onChanged={x.reload} showShift={false} /> : !x.error && <div className="h-16 bg-gray-100 animate-pulse rounded-lg" />}
      </Card>
    </>
  )
}
