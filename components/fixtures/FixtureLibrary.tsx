'use client'

// Fixture library (Operations → Fixtures). Any admin or ops manager can add and
// edit. Nothing is seeded: the team enters the real fixtures. Fixtures are
// switched off rather than deleted, so layouts that use them keep working.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Plus, Pencil, X, Loader2, Image as ImageIcon, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatMeasure } from '@/lib/layout/format'
import { defaultHeightInUnit, defaultFor } from '@/lib/layout/heights'
import { LAYOUT_UNITS, LAYOUT_UNIT_LABELS, type FixtureDef, type LayoutUnit } from '@/lib/layout/types'

interface FormState {
  id: string | null
  name: string
  width: string
  depth: string
  unit: LayoutUnit
  /** Empty = use the default height for the name (see lib/layout/heights.ts). */
  height: string
  quantity_owned: string
  display_capacity: string
  color: string | null
  notes: string
  active: boolean
  accessories: { item: string; qty: string }[]
  photo_url: string | null
}

const EMPTY: FormState = {
  id: null, name: '', width: '', depth: '', unit: 'ft', height: '', quantity_owned: '0', display_capacity: '0',
  color: null, notes: '', active: true, accessories: [], photo_url: null,
}

function toForm(f: FixtureDef): FormState {
  return {
    id: f.id, name: f.name, width: String(f.width), depth: String(f.depth), unit: f.unit,
    height: f.height == null ? '' : String(f.height),
    quantity_owned: String(f.quantity_owned), display_capacity: String(f.display_capacity),
    color: f.color, notes: f.notes ?? '', active: f.active,
    accessories: f.accessories.map((a) => ({ item: a.item, qty: String(a.qty) })),
    photo_url: f.photo_url,
  }
}

export function FixtureLibrary() {
  const [fixtures, setFixtures] = useState<FixtureDef[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/fixtures')
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setError(body.error ?? 'Could not load fixtures'); return }
      setError(null)
      setFixtures(body.fixtures as FixtureDef[])
    } catch {
      setError('Could not reach the server. Check the connection and reload.')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const sorted = useMemo(() => (fixtures ?? []).slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)), [fixtures])

  function set<K extends keyof FormState>(k: K, v: FormState[K]) {
    setForm((f) => (f ? { ...f, [k]: v } : f))
  }

  async function uploadPhoto(file: File) {
    if (file.size > 4 * 1024 * 1024) { toast.error('Photo is over 4 MB. Use a smaller photo.'); return }
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/fixtures/photo', { method: 'POST', body: fd })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not upload the photo'); return }
      set('photo_url', body.url as string)
    } catch {
      toast.error('Could not upload the photo. Check the connection.')
    } finally {
      setUploading(false)
    }
  }

  async function save() {
    if (!form) return
    const payload = {
      name: form.name.trim(),
      width: Number(form.width),
      depth: Number(form.depth),
      unit: form.unit,
      // Empty clears the height, so the name default applies.
      height: form.height.trim() === '' ? null : Number(form.height),
      quantity_owned: Math.round(Number(form.quantity_owned) || 0),
      display_capacity: Math.round(Number(form.display_capacity) || 0),
      color: form.color,
      notes: form.notes.trim() || null,
      active: form.active,
      accessories: form.accessories
        .filter((a) => a.item.trim())
        .map((a) => ({ item: a.item.trim(), qty: Math.round(Number(a.qty) || 0) })),
      photo_url: form.photo_url,
    }
    setSaving(true)
    try {
      const url = form.id ? `/api/fixtures/${form.id}` : '/api/fixtures'
      const res = await fetch(url, {
        method: form.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not save the fixture'); return }
      // A new fixture gets its photo in a second step, once its id exists.
      if (!form.id && form.photo_url && body.id) {
        await fetch(`/api/fixtures/${body.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      }
      toast.success(form.id ? 'Fixture saved' : 'Fixture added')
      setForm(null)
      void load()
    } catch {
      toast.error('Could not reach the server. Try again.')
    } finally {
      setSaving(false)
    }
  }

  async function toggleActive(f: FixtureDef) {
    const res = await fetch(`/api/fixtures/${f.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: f.name, width: f.width, depth: f.depth, unit: f.unit, height: f.height, quantity_owned: f.quantity_owned,
        display_capacity: f.display_capacity, color: f.color, notes: f.notes, active: !f.active, accessories: f.accessories,
      }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(body.error ?? 'Could not change the fixture'); return }
    void load()
  }

  return (
    <div className="fixture-library space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Fixtures</h2>
          <p className="text-xs text-gray-500">The booth fixtures we own. Each event layout places them on a grid.</p>
        </div>
        <button type="button" onClick={() => setForm({ ...EMPTY, accessories: [] })}
          className="flex items-center gap-1.5 rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] hover:opacity-90">
          <Plus size={14} /> Add fixture
        </button>
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!fixtures && !error && <div className="flex items-center gap-2 py-10 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading…</div>}

      {fixtures && fixtures.length === 0 && (
        <div className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">
          No fixtures yet. Add the first one with <strong>Add fixture</strong>.
        </div>
      )}

      {sorted.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {sorted.map((f) => (
            <div key={f.id} className={cn('flex gap-3 rounded-xl border bg-white p-3 shadow-sm', f.active ? 'border-gray-100' : 'border-gray-200 opacity-60')}>
              {f.photo_url
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={f.photo_url} alt="" className="h-20 w-20 shrink-0 rounded-lg object-cover border border-gray-200" loading="lazy" />
                : <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-300" style={{ background: f.color ?? '#F9FAFB' }}><ImageIcon size={18} /></div>}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-gray-900 truncate">{f.name}</p>
                  {!f.active && <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">Off</span>}
                </div>
                <p className="text-[11px] text-gray-600">{formatMeasure(f.width, f.unit)} × {formatMeasure(f.depth, f.unit)}</p>
                <p className="text-[11px] text-gray-600">Height {f.height != null ? formatMeasure(f.height, f.unit) : `${formatMeasure(defaultHeightInUnit(f.name, f.unit).value, defaultHeightInUnit(f.name, f.unit).unit)} (default)`}</p>
                <p className="text-[11px] text-gray-600">Owned {f.quantity_owned} · {f.display_capacity} pairs display</p>
                {f.accessories.length > 0 && (
                  <p className="text-[11px] text-gray-500 truncate">{f.accessories.map((a) => `${a.qty} ${a.item}`).join(', ')}</p>
                )}
                <div className="mt-2 flex gap-3 text-xs font-semibold">
                  <button type="button" onClick={() => setForm(toForm(f))} className="flex items-center gap-1 text-gray-800 hover:underline"><Pencil size={12} /> Edit</button>
                  <button type="button" onClick={() => toggleActive(f)} className="text-gray-500 hover:underline">{f.active ? 'Switch off' : 'Switch on'}</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {form && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-gray-900">{form.id ? 'Edit fixture' : 'Add fixture'}</h3>
              <button type="button" onClick={() => setForm(null)} aria-label="Close" className="p-1 text-gray-500 hover:text-gray-900"><X size={18} /></button>
            </div>

            <div className="space-y-4">
              <Field label="Name">
                <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Grid wall panel" maxLength={80}
                  className="input" />
              </Field>

              <div className="grid grid-cols-3 gap-2">
                <Field label="Width">
                  <input type="number" min={0} step="any" value={form.width} onChange={(e) => set('width', e.target.value)} className="input" />
                </Field>
                <Field label="Depth">
                  <input type="number" min={0} step="any" value={form.depth} onChange={(e) => set('depth', e.target.value)} className="input" />
                </Field>
                <Field label="Unit">
                  <select value={form.unit} onChange={(e) => set('unit', e.target.value as LayoutUnit)} className="input bg-white">
                    {LAYOUT_UNITS.map((u) => <option key={u} value={u}>{LAYOUT_UNIT_LABELS[u]}</option>)}
                  </select>
                </Field>
              </div>

              <Field label={`Height (${LAYOUT_UNIT_LABELS[form.unit]}, optional)`}>
                <input type="number" min={0} step="any" value={form.height} onChange={(e) => set('height', e.target.value)}
                  placeholder={`${defaultHeightInUnit(form.name, form.unit).value.toFixed(2).replace(/\.?0+$/, '')} (default)`} className="input" />
                <span className="text-[10px] text-gray-500">
                  {form.height.trim() === ''
                    ? `Empty uses the default ${formatMeasure(defaultHeightInUnit(form.name, form.unit).value, defaultHeightInUnit(form.name, form.unit).unit)} (${defaultFor(form.name).label}). Used in the 3D view only.`
                    : 'Used in the 3D view only. Clear it to go back to the default.'}
                </span>
              </Field>

              <div className="grid grid-cols-2 gap-2">
                <Field label="Quantity owned">
                  <input type="number" min={0} step={1} value={form.quantity_owned} onChange={(e) => set('quantity_owned', e.target.value)} className="input" />
                </Field>
                <Field label="Display capacity (pairs)">
                  <input type="number" min={0} step={1} value={form.display_capacity} onChange={(e) => set('display_capacity', e.target.value)} className="input" />
                  <span className="text-[10px] text-gray-500">0 is fine for a POS counter or banner.</span>
                </Field>
              </div>

              <div>
                <p className="mb-1 text-xs font-semibold text-gray-700">Accessories needed per fixture</p>
                <div className="space-y-2">
                  {form.accessories.map((a, i) => (
                    <div key={i} className="flex gap-2">
                      <input value={a.item} placeholder="e.g. Hooks" maxLength={60}
                        onChange={(e) => set('accessories', form.accessories.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))}
                        className="input flex-1" />
                      <input type="number" min={1} step={1} value={a.qty}
                        onChange={(e) => set('accessories', form.accessories.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                        className="input w-20" />
                      <button type="button" onClick={() => set('accessories', form.accessories.filter((_, j) => j !== i))} aria-label="Remove accessory"
                        className="px-2 text-gray-400 hover:text-red-600"><Trash2 size={14} /></button>
                    </div>
                  ))}
                  <button type="button" onClick={() => set('accessories', [...form.accessories, { item: '', qty: '1' }])}
                    className="text-xs font-semibold text-[#B45309] hover:underline">+ Add accessory</button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Field label="Grid colour">
                  <div className="flex items-center gap-2">
                    <input type="color" value={form.color ?? '#e5e7eb'} onChange={(e) => set('color', e.target.value)} className="h-9 w-12 rounded border border-gray-200" />
                    {form.color && <button type="button" onClick={() => set('color', null)} className="text-xs text-gray-500 hover:underline">Clear</button>}
                  </div>
                </Field>
                <Field label="Active">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} /> On (can be placed)
                  </label>
                </Field>
              </div>

              <Field label="Photo (optional, up to 4 MB)">
                <div className="flex items-center gap-3">
                  {form.photo_url
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={form.photo_url} alt="" className="h-14 w-14 rounded-lg object-cover border border-gray-200" />
                    : <div className="h-14 w-14 rounded-lg border border-dashed border-gray-300" />}
                  <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadPhoto(f); e.target.value = '' }}
                    className="text-xs" />
                  {uploading && <Loader2 size={14} className="animate-spin text-gray-500" />}
                </div>
              </Field>

              <Field label="Notes">
                <textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={2} maxLength={500} className="input" />
              </Field>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setForm(null)} className="px-4 py-2 text-xs font-semibold text-gray-600">Cancel</button>
              <button type="button" disabled={saving || uploading || !form.name.trim()} onClick={save}
                className="rounded-lg bg-[#0A0A0A] px-4 py-2 text-xs font-semibold text-[#FFD700] disabled:opacity-40">
                {saving ? 'Saving…' : 'Save fixture'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Scoped to this page's form inputs only. */}
      <style>{`.fixture-library .input { width: 100%; padding: 0.5rem 0.625rem; font-size: 0.875rem; border: 1px solid #e5e7eb; border-radius: 0.5rem; }`}</style>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-gray-700">{label}</span>
      {children}
    </label>
  )
}
