'use client'

// Event page → damaged-sock write-offs from the Event POS (admin / ops manager).
// Photos are short-lived signed URLs (private bucket pos-event-photos). Voided rows stay
// listed and are left out of totals and flags. Not sales: no money here, and none of
// this feeds POS sales, payments, bonus, profit or products-sold figures.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Download, RefreshCcw, X, AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'

interface Row {
  id: string; created_at: string; event_day: string; staff_id: string; staff: string; sku: string; name: string; qty: number
  reason_label: string; note: string | null; photo_url: string | null; flagged: boolean
  voided_at: string | null; void_reason: string | null; voided_by: string | null
}
interface Data {
  threshold: number
  rows: Row[]
  flags: { event_day: string; staff_id: string; staff: string; count: number }[]
  totals: { pairs: number; records: number; voided: number; by_pt: { key: string; records: number; pairs: number }[] }
}

const timeMY = (iso: string) => new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const dayMY = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-MY', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const TH = 'text-left px-3 py-2 text-xs font-semibold text-gray-500 whitespace-nowrap'
const TD = 'px-3 py-2 align-top'

function Thumb({ url }: { url: string | null }) {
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

function VoidForm({ eventId, id, onDone }: { eventId: string; id: string; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (reason.trim().length < 3) { toast.error('Write a reason (3+ letters)'); return }
    setBusy(true)
    const res = await fetch(`/api/events/${eventId}/writeoffs/${id}/void`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: reason.trim() }),
    })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(body.error ?? 'Void failed'); return }
    toast.success('Write-off voided. Pairs put back into event stock.')
    setOpen(false)
    onDone()
  }
  if (!open) return <button onClick={() => setOpen(true)} className="text-xs text-red-600 hover:underline">Void</button>
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5 min-w-[180px] sm:min-w-[200px]">
      <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the void"
        className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
      <p className="text-[11px] text-gray-500 whitespace-normal">Puts the pairs back into this event&apos;s stock.</p>
      <div className="flex gap-1.5">
        <button disabled={busy} className="px-3 py-1.5 rounded-lg bg-[#0A0A0A] text-white text-xs font-semibold">{busy ? 'Voiding…' : 'Void'}</button>
        <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs">Cancel</button>
      </div>
    </form>
  )
}

function ThresholdEditor({ value, onSaved }: { value: number; onSaved: () => void }) {
  const [v, setV] = useState(String(value))
  const [busy, setBusy] = useState(false)
  useEffect(() => { setV(String(value)) }, [value])
  async function save() {
    const n = Number(v)
    if (!Number.isInteger(n) || n < 0 || n > 99) { toast.error('Enter a whole number 0–99'); return }
    setBusy(true)
    const res = await fetch('/api/events/writeoff-settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ threshold: n }) })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(body.error ?? 'Could not save'); return }
    toast.success('Flag setting saved (all events)')
    onSaved()
  }
  return (
    <div className="flex items-center gap-2 text-xs text-gray-600">
      <span>Flag a part-timer with more than</span>
      <input value={v} onChange={(e) => setV(e.target.value)} inputMode="numeric" className="w-12 border border-gray-200 rounded px-1.5 py-1 text-center" />
      <span>write-offs in one event day</span>
      <button onClick={save} disabled={busy || v === String(value)} className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40">Save</button>
    </div>
  )
}

export function WriteoffsSection({ eventId, isActive, onChanged }: { eventId: string; isActive: boolean; onChanged?: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/events/${eventId}/writeoffs`, { cache: 'no-store' })
    const body = await res.json().catch(() => ({}))
    if (res.ok) setData(body)
    else toast.error(body.error ?? 'Could not load write-offs')
    setLoading(false)
  }, [eventId])
  useEffect(() => { load() }, [load])

  const rows = data?.rows ?? []
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-gray-900">Write-offs (damaged socks)</h2>
          <p className="text-xs text-gray-500">Recorded by part-timers on the POS with a photo. Not sales — no money, not in any sales or bonus figure.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="p-2 rounded-lg border border-gray-200 text-gray-500" aria-label="Refresh"><RefreshCcw size={14} /></button>
          <a href={`/api/events/${eventId}/writeoffs?format=csv`} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-medium"><Download size={14} /> CSV</a>
        </div>
      </div>

      {data && <ThresholdEditor value={data.threshold} onSaved={load} />}

      {loading && !data ? <p className="text-sm text-gray-400">Loading…</p> : rows.length === 0 ? (
        <p className="text-sm text-gray-400">No write-offs for this event.</p>
      ) : data && (
        <>
          <div className="flex flex-wrap gap-4 text-sm">
            <span><b>{data.totals.pairs}</b> pairs written off</span>
            <span><b>{data.totals.records}</b> records</span>
            {data.totals.voided > 0 && <span className="text-gray-500">{data.totals.voided} voided</span>}
          </div>

          {data.flags.length > 0 && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-sm text-amber-900 space-y-0.5">
              {data.flags.map((f) => (
                <p key={`${f.event_day}|${f.staff_id}`} className="flex items-center gap-1.5">
                  <AlertTriangle size={14} /> {f.staff}: {f.count} write-offs on {dayMY(f.event_day)} (more than {data.threshold})
                </p>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="text-sm">
              <thead><tr><th className={TH}>Part-timer</th><th className={TH}>Records</th><th className={TH}>Pairs</th></tr></thead>
              <tbody>
                {data.totals.by_pt.map((t) => (
                  <tr key={t.key} className="border-t border-gray-100"><td className={TD}>{t.key}</td><td className={TD}>{t.records}</td><td className={TD}>{t.pairs}</td></tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto border border-gray-100 rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className={TH}>Photo</th><th className={TH}>Date / time</th><th className={TH}>Part-timer</th><th className={TH}>Event day</th>
                  <th className={TH}>SKU</th><th className={TH}>Qty</th><th className={TH}>Reason / note</th><th className={TH}></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={`border-t border-gray-100 ${r.voided_at ? 'opacity-50' : ''}`}>
                    <td className={TD}><Thumb url={r.photo_url} /></td>
                    <td className={`${TD} whitespace-nowrap`}>{timeMY(r.created_at)}</td>
                    <td className={TD}>{r.staff}{r.flagged && !r.voided_at && <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">Flagged</span>}</td>
                    <td className={`${TD} whitespace-nowrap`}>{dayMY(r.event_day)}</td>
                    <td className={TD}><span className="font-mono text-xs">{r.sku}</span><span className="block text-xs text-gray-500">{r.name}</span></td>
                    <td className={TD}>{r.qty}</td>
                    <td className={TD}>
                      {r.reason_label}{r.note && <span className="block text-xs text-gray-500">{r.note}</span>}
                      {r.voided_at && <span className="block text-xs text-red-600">Voided {timeMY(r.voided_at)}{r.voided_by ? ` by ${r.voided_by}` : ''}: {r.void_reason}</span>}
                    </td>
                    <td className={TD}>{!r.voided_at && isActive && <VoidForm eventId={eventId} id={r.id} onDone={() => { load(); onChanged?.() }} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
