'use client'

// Event Layout Builder — the packing checklist (admin tab). Parts list (needed,
// owned, short, and where each count comes from), three stages (packed at the
// office, set up at the booth, packed back), losses (super admin only) and the
// history. Every write goes through the pack API; after a write the layout is
// reloaded so progress and lines refresh. Times are Malaysia time.

import { useEffect, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronUp, Download, Loader2, Printer } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { PACK_STAGE_LABELS, type PackStage } from '@/lib/layout/pack'
import { PART_VARIANT_LABELS, type PartVariant } from '@/lib/layout/parts'
import type { AdminLayoutView } from '@/lib/layout/view-types'
import type { LineView, StageView } from '@/lib/layout/pack-server'
import { checklistWhen, partsListCsv, postJson } from '@/lib/layout/checklist-format'

type Props = { view: AdminLayoutView; eventId: string; onChanged: () => void }

function download(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function viaLabel(via: 'xcms' | 'share'): string {
  return via === 'share' ? 'Share link' : 'XCMS'
}

export function LayoutChecklist({ view, eventId, onChanged }: Props) {
  const cl = view.checklist
  const list = view.parts_list
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [isSuper, setIsSuper] = useState<boolean | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [confirmStep, setConfirmStep] = useState(false)
  const [lossBusy, setLossBusy] = useState(false)

  // Same profile lookup as the admin shell. Only super admins see the loss button.
  useEffect(() => {
    let alive = true
    const supabase = createClient()
    type UserRes = { data: { user: { id: string } | null } }
    type RoleRes = { data: { role?: string } | null }
    supabase.auth.getUser().then((res: UserRes) => {
      const user = res.data.user
      if (!user) { if (alive) setIsSuper(false); return }
      supabase
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single()
        .then((r: RoleRes) => { if (alive) setIsSuper(r.data?.role === 'super_admin') })
    }).catch(() => { if (alive) setIsSuper(false) })
    return () => { alive = false }
  }, [])

  async function write(key: string, url: string, body: unknown): Promise<boolean> {
    setBusy(key)
    setError(null)
    const r = await postJson(url, body)
    setBusy(null)
    if (!r.ok) {
      setError(r.error)
      if (r.status === 409) onChanged()
      return false
    }
    onChanged()
    return true
  }

  function setCount(stage: PackStage, line: LineView, qty: number) {
    return write(`${stage}|${line.part_id}`, `/api/events/${eventId}/pack`, { stage, part_id: line.part_id, qty })
  }

  async function confirmLosses() {
    setLossBusy(true)
    setError(null)
    const r = await postJson(`/api/events/${eventId}/pack/losses`, { reason: reason.trim() })
    setLossBusy(false)
    if (!r.ok) { setError(r.error); return }
    setReason('')
    setConfirmStep(false)
    onChanged()
  }

  const outLines = cl.lines.filter((l) => l.outstanding > 0)
  const outQty = cl.losses.outstanding_qty
  const warnings = [...list.warnings, ...cl.warnings]

  return (
    <div className="space-y-5">
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #layout-checklist-parts, #layout-checklist-parts * { visibility: visible !important; }
          #layout-checklist-parts { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none !important; border: 0 !important; }
        }
      `}</style>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      )}
      {warnings.length > 0 && (
        <div className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-3 print:hidden">
          {warnings.map((w, i) => (
            <p key={`${i}-${w}`} className="flex items-start gap-2 text-xs text-amber-900"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> {w}</p>
          ))}
        </div>
      )}

      {/* Parts list */}
      <section id="layout-checklist-parts" className="overflow-x-auto rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-gray-900">Parts list</h3>
            <p className="text-[11px] text-gray-500">{view.event.name}. Needed for this layout (version {view.layout.version}) against what we own.</p>
          </div>
          <div className="flex gap-2 print:hidden">
            <button type="button" onClick={() => download(`${view.event.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-parts.csv`, partsListCsv(list))}
              className="flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold hover:bg-gray-200"><Download size={14} /> Parts CSV</button>
            <button type="button" onClick={() => window.print()}
              className="flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold hover:bg-gray-200"><Printer size={14} /> Print</button>
          </div>
        </div>

        {(list.stand_runs.length > 0 || list.hook_notes.length > 0) && (
          <div className="mb-3 grid gap-3 sm:grid-cols-2">
            {list.stand_runs.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-gray-700">Stands</p>
                <ul className="mt-1 space-y-0.5 text-xs text-gray-600">{list.stand_runs.map((n, i) => <li key={`s${i}`}>{n.text}</li>)}</ul>
              </div>
            )}
            {list.hook_notes.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-gray-700">Hooks</p>
                <ul className="mt-1 space-y-0.5 text-xs text-gray-600">{list.hook_notes.map((n, i) => <li key={`h${i}`}>{n.text}</li>)}</ul>
              </div>
            )}
          </div>
        )}

        {list.lines.length === 0 ? (
          <p className="py-4 text-center text-xs text-gray-400">No parts needed yet. Place fixtures or add extras on the Plan tab.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-500">
                <th className="py-2 text-left font-semibold">Part</th>
                <th className="py-2 text-right font-semibold">Needed</th>
                <th className="py-2 text-right font-semibold">Owned</th>
                <th className="py-2 text-left font-semibold">Short</th>
                <th className="py-2 text-left font-semibold">From</th>
              </tr>
            </thead>
            <tbody>
              {list.lines.map((l) => (
                <tr key={l.part_id} className="border-b border-gray-50 align-top">
                  <td className="py-2">
                    <span className="font-medium text-gray-900">{l.name}</span>{' '}
                    <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">{PART_VARIANT_LABELS[l.size_variant as PartVariant]}</span>
                  </td>
                  <td className="py-2 text-right font-semibold">{l.needed}</td>
                  <td className="py-2 text-right">{l.owned}</td>
                  <td className="py-2">
                    {l.short > 0
                      ? <span className="flex items-center gap-1 text-xs font-bold text-red-700"><AlertTriangle size={12} /> Short {l.short}</span>
                      : <span className="text-xs text-gray-400">—</span>}
                  </td>
                  <td className="py-2 text-xs text-gray-600">{fromText(l.from)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* Stages */}
      <div className="grid gap-4 md:grid-cols-3">
        {cl.stages.map((s) => (
          <StageCard key={s.stage} s={s} />
        ))}
      </div>

      {cl.stages.map((s) => (
        <section key={`lines-${s.stage}`} className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">{PACK_STAGE_LABELS[s.stage]}</h3>
          <p className="mb-2 text-[11px] text-gray-500">
            {s.stage === 'packed_back'
              ? 'Enter how many came back for each line. Missing = needed − returned.'
              : 'Tick a line when it is all done, or type a partial count (0 to needed). Tapping a ticked line unticks it.'}
          </p>
          {cl.lines.length === 0 && <p className="py-4 text-center text-xs text-gray-400">No lines.</p>}
          <ul>
            {cl.lines.map((line) => s.stage === 'packed_back'
              ? <ReturnLine key={line.part_id} line={line} busy={busy === `${s.stage}|${line.part_id}`} disabled={busy !== null} onSave={(n) => setCount(s.stage, line, n)} />
              : <TickLine key={line.part_id} stage={s.stage} line={line} busy={busy === `${s.stage}|${line.part_id}`} disabled={busy !== null} onSet={(n) => setCount(s.stage, line, n)} />)}
          </ul>
        </section>
      ))}

      {/* Confirm losses */}
      <section className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-gray-900">Confirm losses</h3>
        <p className="mb-3 text-[11px] text-gray-500">
          Lines still outstanding after packing back (needed − returned, less losses already confirmed). Confirming reduces the owned quantity of each part.
        </p>
        {outLines.length === 0 ? (
          <p className="text-xs text-gray-500">Nothing outstanding. There is no loss to confirm.</p>
        ) : (
          <>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-xs text-gray-500">
                  <th className="py-2 text-left font-semibold">Part</th>
                  <th className="py-2 text-right font-semibold">Needed</th>
                  <th className="py-2 text-right font-semibold">Returned</th>
                  <th className="py-2 text-right font-semibold">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {outLines.map((l) => (
                  <tr key={l.part_id} className="border-b border-gray-50">
                    <td className="py-2">{l.name}</td>
                    <td className="py-2 text-right">{l.needed}</td>
                    <td className="py-2 text-right">{l.counts.packed_back?.qty ?? '—'}</td>
                    <td className="py-2 text-right font-semibold text-red-700">{l.outstanding}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs font-semibold text-gray-800">{outLines.length} part{outLines.length === 1 ? '' : 's'}, {outQty} in total outstanding.</p>
          </>
        )}

        {isSuper === null && <p className="mt-3 text-xs text-gray-500">Checking your access…</p>}
        {isSuper === false && outLines.length > 0 && (
          <p className="mt-3 text-xs text-gray-600">Only the super admin can confirm losses. Ask them to confirm once the lines are counted.</p>
        )}
        {isSuper === true && outLines.length > 0 && (
          <div className="mt-3 space-y-2">
            <label className="block text-xs font-semibold text-gray-700" htmlFor="loss-reason">Reason (required, at least 3 letters)</label>
            <input id="loss-reason" value={reason} onChange={(e) => { setReason(e.target.value); setConfirmStep(false) }} maxLength={200}
              placeholder="e.g. Two hooks left at the mall car park"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            {!confirmStep ? (
              <button type="button" disabled={reason.trim().length < 3 || lossBusy} onClick={() => setConfirmStep(true)}
                className="rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] disabled:opacity-40">Confirm losses…</button>
            ) : (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
                <p className="text-xs font-semibold text-amber-900">This reduces the owned quantity of {outLines.length} part{outLines.length === 1 ? '' : 's'} by {outQty} in total. Continue?</p>
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" disabled={lossBusy} onClick={() => setConfirmStep(false)} className="px-3 py-2 text-xs font-semibold text-gray-600">Back</button>
                  <button type="button" disabled={lossBusy} onClick={confirmLosses}
                    className="flex items-center gap-1.5 rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] disabled:opacity-40">
                    {lossBusy && <Loader2 size={12} className="animate-spin" />} Yes, confirm losses
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {cl.losses.confirmed.length > 0 && (
          <div className="mt-4 border-t border-gray-100 pt-3">
            <p className="text-xs font-semibold text-gray-700">Confirmed losses</p>
            <ul className="mt-1 space-y-1 text-xs text-gray-700">
              {cl.losses.confirmed.map((c, i) => (
                <li key={`${c.at}-${i}`}>
                  <span className="font-semibold">{checklistWhen(c.at)}</span> · {c.name} × {c.qty}
                  <span className="italic text-gray-600"> — {c.reason}</span>
                  {c.by && <span className="text-gray-500"> ({c.by})</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* History (admins) */}
      <section className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
        <button type="button" onClick={() => setHistoryOpen((o) => !o)} className="flex w-full items-center justify-between text-left">
          <span className="text-sm font-semibold text-gray-900">History ({cl.history.length})</span>
          {historyOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {historyOpen && (
          cl.history.length === 0 ? (
            <p className="mt-3 text-xs text-gray-400">No counts recorded yet.</p>
          ) : (
            <ul className="mt-3 max-h-96 space-y-1 overflow-y-auto text-xs text-gray-700">
              {cl.history.map((h, i) => (
                <li key={`${h.at}-${i}`} className="flex flex-wrap gap-x-2 border-b border-gray-50 py-1">
                  <span className="font-semibold">{checklistWhen(h.at)}</span>
                  <span>{h.by}</span>
                  <span>{PACK_STAGE_LABELS[h.stage]}</span>
                  <span className="font-medium">{h.part_name}</span>
                  <span>{h.prev_qty} → {h.qty}</span>
                  <span className="text-gray-500">via {viaLabel(h.via)}</span>
                </li>
              ))}
            </ul>
          )
        )}
      </section>
    </div>
  )
}

function fromText(from: { fixtures: number; hooks: number; stands: number; extras: number }): string {
  const parts: string[] = []
  if (from.fixtures) parts.push(`Fixtures ${from.fixtures}`)
  if (from.hooks) parts.push(`Hooks ${from.hooks}`)
  if (from.stands) parts.push(`Stands ${from.stands}`)
  if (from.extras) parts.push(`Extras ${from.extras}`)
  return parts.join(' · ') || '—'
}

function StageCard({ s }: { s: StageView }) {
  const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0
  const done = s.total > 0 && s.done === s.total
  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900">{s.label}</h3>
        <span className={cn('text-lg font-bold tabular-nums', done ? 'text-green-700' : 'text-gray-900')}>{s.done}/{s.total}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded bg-gray-100">
        <div className="h-2 rounded bg-[#0A0A0A]" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-[11px] text-gray-500">
        {s.started && s.started_at
          ? `Started ${checklistWhen(s.started_at)}${s.started_by ? ` by ${s.started_by}` : ''}`
          : 'Not started yet'}
      </p>
      <div className="mt-2">
        {s.layout.note === 'changed' && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
            <p className="font-semibold">Layout changed since packing started</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {s.layout.changes.added.map((a, i) => <li key={`a${i}`}>Added: {a}</li>)}
              {s.layout.changes.removed.map((r, i) => <li key={`r${i}`}>Removed: {r}</li>)}
              {s.layout.changes.changed.map((c, i) => <li key={`c${i}`}>Changed: {c}</li>)}
            </ul>
          </div>
        )}
        {s.layout.note === 'saved' && (
          <p className="rounded-lg bg-gray-100 px-2 py-1.5 text-xs text-gray-600">Layout saved since, parts list the same</p>
        )}
      </div>
    </div>
  )
}

function countNote(line: LineView, stage: PackStage): string {
  const c = line.counts[stage]
  if (!c || c.qty === 0) return 'Not packed'
  const when = checklistWhen(c.at)
  const who = c.by ?? 'Someone'
  const via = c.via === 'share' ? ' · via share link' : ''
  if (c.qty >= line.needed) return `Ticked by ${who} at ${when}${via}`
  return `Partial: ${c.qty} by ${who} at ${when}${via}`
}

function TickLine({ stage, line, busy, disabled, onSet }: { stage: PackStage; line: LineView; busy: boolean; disabled: boolean; onSet: (qty: number) => void }) {
  const qty = line.counts[stage]?.qty ?? 0
  const done = qty >= line.needed
  return (
    <li className="flex flex-col gap-2 border-b border-gray-100 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium text-gray-900">
          {line.name} <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">{PART_VARIANT_LABELS[line.size_variant as PartVariant]}</span>
        </p>
        <p className="text-xs text-gray-500">Needed {line.needed}</p>
        <p className="text-[11px] text-gray-600">{countNote(line, stage)}</p>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" disabled={disabled} aria-pressed={done} onClick={() => onSet(done ? 0 : line.needed)}
          className={cn('flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40',
            done ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-800 hover:bg-gray-200')}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : done ? <Check size={13} /> : null}
          {done ? 'Ticked' : 'Tick'}
        </button>
        <CountInput label={`${line.name} count`} value={qty} max={line.needed} disabled={disabled} onSave={onSet} />
      </div>
    </li>
  )
}

function ReturnLine({ line, busy, disabled, onSave }: { line: LineView; busy: boolean; disabled: boolean; onSave: (qty: number) => void }) {
  const c = line.counts.packed_back
  const returned = c?.qty ?? 0
  const missing = line.missing
  return (
    <li className="flex flex-col gap-2 border-b border-gray-100 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium text-gray-900">
          {line.name} <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">{PART_VARIANT_LABELS[line.size_variant as PartVariant]}</span>
          {line.kind === 'consumable' && <span className="ml-1 rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold text-orange-900" title="Used up at events. A short return is never a loss.">Used up at events</span>}
        </p>
        <p className="text-xs text-gray-500">Needed {line.needed}</p>
        {line.kind === 'consumable'
          ? (c ? <p className="text-xs text-gray-600">{Math.max(0, line.needed - c.qty)} used up (not a loss)</p> : <p className="text-xs text-gray-400">Count what is left back. Not a loss.</p>)
          : (
            <>
              {missing === null && <p className="text-xs text-gray-400">Not counted back yet</p>}
              {missing !== null && missing > 0 && <p className="text-xs font-bold text-red-700">Missing {missing}</p>}
              {missing === 0 && <p className="text-xs font-semibold text-green-700">All back</p>}
            </>
          )}
        {c && (
          <p className="text-[11px] text-gray-600">Returned {c.qty} by {c.by ?? 'someone'} at {checklistWhen(c.at)}{c.via === 'share' ? ' · via share link' : ''}</p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {busy && <Loader2 size={14} className="animate-spin text-gray-500" />}
        <CountInput label={`${line.name} returned`} value={returned} max={line.needed} disabled={disabled} onSave={onSave} />
      </div>
    </li>
  )
}

/** A whole-number input 0..max. Saves on blur or Enter when the number changed. */
function CountInput({ label, value, max, disabled, onSave }: { label: string; value: number; max: number; disabled: boolean; onSave: (qty: number) => void }) {
  const [text, setText] = useState(String(value))
  const [bad, setBad] = useState(false)
  useEffect(() => { setText(String(value)); setBad(false) }, [value])

  function commit() {
    const t = text.trim()
    const n = t === '' ? NaN : Number(t)
    if (!Number.isInteger(n) || n < 0 || n > max) {
      setBad(true)
      setText(String(value))
      return
    }
    setBad(false)
    if (n !== value) onSave(n)
  }

  return (
    <div className="flex flex-col items-end">
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        aria-label={label}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        className="w-20 rounded-lg border border-gray-300 px-2 py-2 text-right text-sm disabled:opacity-40"
      />
      {bad && <span className="mt-0.5 text-[10px] text-red-600">Enter 0 to {max}</span>}
    </div>
  )
}
