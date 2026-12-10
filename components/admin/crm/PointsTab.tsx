'use client'

import { useRef, useState } from 'react'
import { api, input, btn, btnLine, Banner, useAction } from './shared'

export interface Point { id: string; name: string; type: 'official' | 'consignment' | 'pop_up' | 'gym'; active: boolean; sort: number }

const TYPE_LABEL: Record<Point['type'], string> = { official: 'Official', consignment: 'Consignment', pop_up: 'Pop-up', gym: 'Gym' }

export function PointsTab({ points, onChanged }: { points: Point[]; onChanged: () => void }) {
  const [name, setName] = useState('')
  const [type, setType] = useState<Point['type']>('consignment')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const { busy, error, notice, run, setError, setNotice } = useAction()
  const nameRef = useRef<HTMLInputElement>(null)

  /** Empty name: say so in the banner and put the cursor in the name box. */
  function needName() {
    setNotice(null)
    setError('Type a location name first.')
    nameRef.current?.focus()
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) { needName(); return }
    const ok = await run('add', () => api('/api/admin/crm/stores', { method: 'POST', body: { name: name.trim(), type } }), 'Location added.')
    if (ok !== undefined) { setName(''); onChanged() }
  }

  async function patch(p: Point, body: Partial<Pick<Point, 'type' | 'active'>>) {
    const ok = await run(p.id, () => api('/api/admin/crm/stores', { method: 'PATCH', body: { id: p.id, ...body } }), 'Saved.')
    if (ok !== undefined) onChanged()
  }

  function startEdit(p: Point) {
    setEditingId(p.id)
    setDraft(p.name)
    setError(null)
  }

  async function rename(p: Point) {
    const next = draft.trim()
    if (!next) { setError('Enter a name for the location.'); return }
    if (next === p.name) { setEditingId(null); return }
    const ok = await run(p.id, () => api('/api/admin/crm/stores', { method: 'PATCH', body: { id: p.id, name: next } }), 'Name saved.')
    if (ok !== undefined) { setEditingId(null); onChanged() }
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <p className="text-sm text-gray-500">The locations where a customer can say they got the card. Only active ones are offered on /card. Retired ones keep their history. Renaming keeps the same location, so its members and history stay linked. The first seed copies active consignment stores from XCMS; later XCMS edits do not change this list.</p>
      {/* Sits directly above the add form so the result is visible without scrolling. While a rename is open, its error shows beside that row instead. */}
      <Banner error={editingId ? null : error} notice={notice} />
      <form onSubmit={add} className="flex flex-wrap gap-2">
        <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !name.trim()) { e.preventDefault(); needName() } }} maxLength={60} placeholder="New location, e.g. Pasar Malam Jalan Ipoh" className={`${input} flex-1 min-w-[200px]`} />
        <select value={type} onChange={(e) => setType(e.target.value as Point['type'])} className={`${input} max-w-[160px]`}>
          {(Object.keys(TYPE_LABEL) as Point['type'][]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <button disabled={busy === 'add' || !name.trim()} title={name.trim() ? undefined : 'Type a location name first'} className={btn}>Add</button>
      </form>
      <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
        {points.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            {editingId === p.id ? (
              <form onSubmit={(e) => { e.preventDefault(); rename(p) }} className="flex flex-1 flex-wrap items-center gap-2 min-w-[240px]">
                <input autoFocus value={draft} maxLength={60} onChange={(e) => setDraft(e.target.value)} aria-label="Location name" className={`${input} flex-1 min-w-[160px]`} />
                <button disabled={busy === p.id} className={btn}>{busy === p.id ? 'Saving…' : 'Save'}</button>
                <button type="button" disabled={busy === p.id} onClick={() => setEditingId(null)} className={btnLine}>Cancel</button>
                {error && <p role="alert" className="w-full text-xs text-red-700">{error}</p>}
              </form>
            ) : (
              <span className={p.active ? '' : 'text-gray-400 line-through'}>{p.name}</span>
            )}
            <div className="flex items-center gap-2">
              <select value={p.type} disabled={busy === p.id} onChange={(e) => patch(p, { type: e.target.value as Point['type'] })} className="rounded-lg border border-gray-300 px-2 py-1 text-xs">
                {(Object.keys(TYPE_LABEL) as Point['type'][]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
              <button disabled={busy === p.id || editingId === p.id} onClick={() => startEdit(p)} className={btnLine}>Edit name</button>
              <button disabled={busy === p.id} onClick={() => patch(p, { active: !p.active })} className={btnLine}>{p.active ? 'Retire' : 'Restore'}</button>
            </div>
          </li>
        ))}
        {points.length === 0 && <li className="px-4 py-3 text-sm text-gray-500">No locations yet. Add one before the card goes live, or /card cannot register anyone.</li>}
      </ul>
    </div>
  )
}
