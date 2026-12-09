'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, input, btn, btnLine, Banner, fmtDate, useAction } from './shared'

interface Winner {
  id: string; position: number; contacted_at: string | null; contacted_note: string | null; gift_handed_at: string | null; gift_note: string | null
  crm_members: { first_name: string; whatsapp: string | null; email: string | null; anonymised_at: string | null } | { first_name: string; whatsapp: string | null; email: string | null; anonymised_at: string | null }[] | null
}
interface Attempt {
  id: string; attempt: number; entrant_count: number; winners_requested: number; pairs_per_winner: number; reason: string | null
  ran_by: string | null; ran_at: string; superseded_at: string | null; crm_draw_winners: Winner[]
}
interface Data { month: string; entrants: number; settings: { winners: number; pairs: number }; attempts: Attempt[]; has_active: boolean }

const monthNow = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).slice(0, 7)
type Person = { first_name: string; whatsapp: string | null; email: string | null; anonymised_at: string | null }
const person = (w: Winner): Person | undefined => (Array.isArray(w.crm_members) ? w.crm_members[0] : w.crm_members) ?? undefined

export function DrawTab() {
  const [month, setMonth] = useState(monthNow())
  const [data, setData] = useState<Data | null>(null)
  const [reason, setReason] = useState('')
  const { error, notice, busy, run, setError } = useAction()

  const load = useCallback(async (m: string) => {
    try { setData(await api<Data>(`/api/admin/crm/draws?month=${m}`)) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load') }
  }, [setError])
  useEffect(() => { load(month) }, [load, month])

  const active = data?.attempts.find((a) => !a.superseded_at)
  const history = data?.attempts.filter((a) => a.superseded_at) ?? []

  async function draw() {
    const redraw = Boolean(active)
    if (redraw && !reason.trim()) { setError('A redraw needs a reason. It is written on record.'); return }
    const msg = redraw
      ? `Redraw ${month}? The current result is kept on record as superseded. Reason: ${reason.trim()}`
      : `Draw ${month}? This picks ${data?.settings.winners} winners at random from ${data?.entrants} entrants and cannot be undone except by a logged redraw.`
    if (!window.confirm(msg)) return
    const ok = await run('draw', () => api('/api/admin/crm/draws', { method: 'POST', body: { month, reason: redraw ? reason.trim() : null } }), redraw ? 'Redrawn. The old result is kept on record.' : 'Draw done.')
    if (ok !== undefined) { setReason(''); load(month) }
  }

  return (
    <div className="space-y-6">
      <Banner error={error} notice={notice} />
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm">Month (MYT)
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={`${input} max-w-[180px]`} />
        </label>
        {data && <p className="text-sm text-gray-600 pb-2">{data.entrants} entrant{data.entrants === 1 ? '' : 's'} · {data.settings.winners} winner{data.settings.winners === 1 ? '' : 's'} · {data.settings.pairs} pairs each</p>}
      </div>
      <p className="text-xs text-gray-500 max-w-2xl">Entrants: joined in this calendar month, opted into the lucky draw, not anonymised, and never a winner before. Winners are picked with a cryptographic random generator. Gift socks are recorded here only; nothing is taken from stock.</p>

      {!data ? <p className="text-sm text-gray-500">Loading…</p> : (
        <>
          {!active ? (
            <div className="space-y-3">
              <p className="text-sm">Not drawn yet for {month}.</p>
              <button onClick={draw} disabled={busy === 'draw' || !data.entrants} className={btn}>{busy === 'draw' ? 'Drawing…' : 'Draw winners'}</button>
              {!data.entrants && <p className="text-xs text-gray-500">No eligible entrants for this month.</p>}
            </div>
          ) : (
            <section className="space-y-3">
              <h2 className="font-semibold">Result · attempt {active.attempt} · drawn {fmtDate(active.ran_at)}</h2>
              <p className="text-sm text-gray-600">{active.entrant_count} entrants{active.entrant_count < active.winners_requested ? ` (fewer than the ${active.winners_requested} winners asked for)` : ''} · {active.pairs_per_winner} pairs of plain socks per winner</p>
              {active.reason && <p className="text-sm text-gray-600">Reason for this attempt: {active.reason}</p>}
              <ul className="space-y-2">
                {[...active.crm_draw_winners].sort((a, b) => a.position - b.position).map((w) => (
                  <WinnerRow key={w.id} w={w} person={person(w)} onSaved={() => load(month)} run={run} />
                ))}
              </ul>
              <div className="border-t border-gray-200 pt-4 space-y-2">
                <p className="text-sm font-medium">Redraw this month</p>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="Why are you drawing again? (required)" className={input} />
                <button onClick={draw} disabled={busy === 'draw'} className={btnLine}>Redraw (keeps the old result)</button>
              </div>
            </section>
          )}

          {history.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-semibold text-sm">Earlier attempts (kept on record)</h2>
              {history.map((a) => (
                <div key={a.id} className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm">
                  <p>Attempt {a.attempt} · drawn {fmtDate(a.ran_at)} · superseded</p>
                  {a.reason && <p className="text-gray-600">Reason for redraw: {a.reason}</p>}
                  <p className="text-gray-600">Winners: {[...a.crm_draw_winners].sort((x, y) => x.position - y.position).map((w) => person(w)?.first_name ?? '?').join(', ') || '—'}</p>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  )
}

function WinnerRow({ w, person, onSaved, run }: {
  w: Winner; person: Person | undefined; onSaved: () => void; run: ReturnType<typeof useAction>['run']
}) {
  const [cNote, setCNote] = useState(w.contacted_note ?? '')
  const [gNote, setGNote] = useState(w.gift_note ?? '')
  const save = async (body: Record<string, unknown>, key: string) => {
    const ok = await run(`${w.id}-${key}`, () => api(`/api/admin/crm/draws/winners/${w.id}`, { method: 'PATCH', body }), 'Saved.')
    if (ok !== undefined) onSaved()
  }
  return (
    <li className="rounded-xl border border-gray-200 bg-white p-4 text-sm space-y-2">
      <p className="font-semibold">{w.position}. {person?.first_name ?? '?'} {person?.anonymised_at ? <span className="text-xs text-gray-400">(anonymised)</span> : <span className="font-mono text-xs text-gray-500">{person?.whatsapp}</span>}</p>
      <div className="grid md:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={Boolean(w.contacted_at)} onChange={(e) => save({ contacted: e.target.checked, contacted_note: cNote || null }, 'c')} />
            Contacted{w.contacted_at ? ` · ${fmtDate(w.contacted_at)}` : ''}
          </label>
          <div className="flex gap-2"><input value={cNote} onChange={(e) => setCNote(e.target.value)} placeholder="Note (e.g. WhatsApp sent)" className={input} />
            <button onClick={() => save({ contacted_note: cNote || null }, 'cn')} className={btnLine}>Save note</button></div>
        </div>
        <div className="space-y-1">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={Boolean(w.gift_handed_at)} onChange={(e) => save({ gift_handed: e.target.checked, gift_note: gNote || null }, 'g')} />
            Gift handed over (3 pairs plain socks){w.gift_handed_at ? ` · ${fmtDate(w.gift_handed_at)}` : ''}
          </label>
          <div className="flex gap-2"><input value={gNote} onChange={(e) => setGNote(e.target.value)} placeholder="Note (e.g. collected at kiosk)" className={input} />
            <button onClick={() => save({ gift_note: gNote || null }, 'gn')} className={btnLine}>Save note</button></div>
        </div>
      </div>
    </li>
  )
}
