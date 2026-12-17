'use client'

// Fixture library (Operations → Fixtures). Any admin or ops manager can add and
// edit. Nothing is seeded: the team enters the real fixtures. Fixtures are
// switched off rather than deleted, so layouts that use them keep working.
// Recipes (the parts for one copy of a fixture) are saved with their own button,
// separately from the fixture's own Save.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Plus, Pencil, X, Loader2, Image as ImageIcon, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatMeasure } from '@/lib/layout/format'
import { defaultHeightInUnit, defaultFor } from '@/lib/layout/heights'
import {
  LAYOUT_UNITS, LAYOUT_UNIT_LABELS, RECIPE_ROLES,
  type FixtureDef, type FixtureStyle, type LayoutUnit, type RecipeLine, type RecipeRole,
} from '@/lib/layout/types'
import { PART_VARIANTS, PART_VARIANT_LABELS, type PartDef } from '@/lib/layout/parts'
import { checkRecipe } from '@/lib/layout/recipes'
import { defaultStockPanels, MAX_STOCK_PANELS } from '@/lib/layout/rack-hooks'
import { StickyActionBar } from '@/components/shared/mobile'

type Body = Record<string, unknown>

/** A recipe line while it is being edited. qty is text so the field can be empty while typing. */
interface RecipeDraft {
  part_id: string
  qty: string
  role: RecipeRole
  /** Optional line: left out of a placed fixture when its option is off (Table: patch machines). */
  optional: boolean
}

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
  style: FixtureStyle
  top_image_url: string | null
  recipe: RecipeDraft[]
}

interface StarterResult {
  set: string[]
  skipped: { fixture: string; reason: string }[]
}

const EMPTY: FormState = {
  id: null, name: '', width: '', depth: '', unit: 'ft', height: '', quantity_owned: '0', display_capacity: '0',
  color: null, notes: '', active: true, accessories: [], photo_url: null, style: 'box', top_image_url: null, recipe: [],
}

const STYLE_LABELS: Record<FixtureStyle, string> = {
  box: 'Box (plain)', pegboard: 'Pegboard rack', counter: 'Counter (Table)', wheel: 'Spinning wheel', dropball: 'Drop ball',
}
/** Short badge text on the library list. A prop that holds no stock says so. */
function styleBadge(f: FixtureDef): string {
  if (f.style === 'pegboard') return 'Pegboard rack'
  if (f.style === 'counter') return 'Counter'
  if (f.style === 'wheel') return 'Spinning wheel'
  if (f.style === 'dropball') return 'Drop ball'
  return f.no_stock ? 'Box · no stock' : 'Box'
}
const ROLE_LABELS: Record<RecipeRole, string> = { stand: 'Stand', pegboard: 'Pegboard panel', other: 'Other' }
const STARTER_CONFIRM = 'This sets the recipe on Regular rack, Wide rack, Short regular rack and Short wide rack, if they have no recipe yet. It also sets Table to Counter with display capacity 0 (its recipe is added if it has none). It needs the starter parts loaded first (Parts page).'

/** Reads a JSON body without throwing (a killed function returns an empty body). */
async function readBody(res: Response): Promise<Body> {
  try {
    const v: unknown = await res.json()
    return v && typeof v === 'object' ? (v as Body) : {}
  } catch {
    return {}
  }
}

/** The server's { error } text, or the fallback. Never raw JSON. */
function errorFrom(body: Body, fallback: string): string {
  return typeof body.error === 'string' && body.error.trim() ? body.error : fallback
}

function toForm(f: FixtureDef): FormState {
  return {
    id: f.id, name: f.name, width: String(f.width), depth: String(f.depth), unit: f.unit,
    height: f.height == null ? '' : String(f.height),
    quantity_owned: String(f.quantity_owned), display_capacity: String(f.display_capacity),
    color: f.color, notes: f.notes ?? '', active: f.active,
    accessories: f.accessories.map((a) => ({ item: a.item, qty: String(a.qty) })),
    photo_url: f.photo_url,
    style: f.style ?? 'box',
    top_image_url: f.top_image_url ?? null,
    recipe: (f.recipe ?? []).map((l) => ({ part_id: l.part_id, qty: String(l.qty), role: l.role, optional: l.optional === true })),
  }
}

/** Recipe draft → lines for the server (lines without a part are left out). */
function draftToLines(draft: RecipeDraft[]): RecipeLine[] {
  return draft
    .filter((l) => l.part_id)
    .map((l) => ({ part_id: l.part_id, qty: Number(l.qty), role: l.role, ...(l.optional ? { optional: true } : {}) }))
}

/** Rule messages shown in place. Empty = the recipe can be saved. */
function draftErrors(draft: RecipeDraft[], partsById: Map<string, PartDef>): string[] {
  const errs: string[] = []
  if (draft.some((l) => !l.part_id)) errs.push('Choose a part on every line.')
  if (draft.some((l) => { const q = Number(l.qty); return !Number.isInteger(q) || q < 1 || q > 999 })) {
    errs.push('Quantity must be a whole number from 1 to 999.')
  }
  const names = new Map<string, string>()
  partsById.forEach((p, id) => names.set(id, p.name))
  errs.push(...checkRecipe(draftToLines(draft), names))
  return Array.from(new Set(errs))
}

/** Summary shown as the user edits. */
function draftSummary(draft: RecipeDraft[], partsById: Map<string, PartDef>): string[] {
  const nameOf = (id: string) => partsById.get(id)?.name ?? 'Missing part'
  const out: string[] = []
  for (const l of draft) {
    if (!l.part_id) continue
    if (l.role === 'stand') out.push(`Stand ${l.qty} × ${nameOf(l.part_id)}`)
  }
  for (const l of draft) {
    if (!l.part_id) continue
    if (l.role !== 'pegboard') continue
    // Socks hang on the top 3 panels by default; a 4th is optional per rack (rack-hooks.ts rackPanels).
    const qty = Number(l.qty) || 0
    const stock = defaultStockPanels(qty)
    const bare = qty - stock
    const optional = qty >= MAX_STOCK_PANELS ? ` (4th optional per rack: Stock panels 3 | 4)` : ''
    out.push(`Pegboard panels ${l.qty} → hooks = ${stock} × hooks per board (set on the layout)${optional}${bare > 0 ? `; bottom ${bare} ${bare === 1 ? 'panel' : 'panels'} left empty by default` : ''}`)
  }
  for (const l of draft) {
    if (!l.part_id) continue
    if (l.role === 'other') out.push(`${l.qty} × ${nameOf(l.part_id)}`)
  }
  return out
}

/** Short recipe line for the fixture card, e.g. "2 stands · 4 pegboard panels · 1 base board". */
function cardSummary(recipe: RecipeLine[], partsById: Map<string, PartDef>): string {
  return recipe.map((l) => {
    if (l.role === 'stand') return `${l.qty} ${l.qty === 1 ? 'stand' : 'stands'}`
    if (l.role === 'pegboard') return `${l.qty} pegboard ${l.qty === 1 ? 'panel' : 'panels'}`
    const name = partsById.get(l.part_id)?.name.replace(/\s+[–-]\s+(regular|wide)$/i, '') ?? 'missing part'
    return `${l.qty} × ${name}`
  }).join(' · ')
}

export function FixtureLibrary() {
  const [fixtures, setFixtures] = useState<FixtureDef[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [parts, setParts] = useState<PartDef[] | null>(null)
  const [partsError, setPartsError] = useState<string | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [savingRecipe, setSavingRecipe] = useState(false)
  const [starting, setStarting] = useState(false)
  const [starterResult, setStarterResult] = useState<StarterResult | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/fixtures')
      const body = await readBody(res)
      if (!res.ok) { setError(errorFrom(body, 'Could not load fixtures')); return }
      setError(null)
      setFixtures(Array.isArray(body.fixtures) ? (body.fixtures as FixtureDef[]) : [])
    } catch {
      setError('Could not reach the server. Check the connection and reload.')
    }
  }, [])

  const loadParts = useCallback(async () => {
    try {
      const res = await fetch('/api/parts')
      const body = await readBody(res)
      if (!res.ok) { setPartsError(errorFrom(body, 'Could not load parts')); return }
      setPartsError(null)
      setParts(Array.isArray(body.parts) ? (body.parts as PartDef[]) : [])
    } catch {
      setPartsError('Could not reach the server to load parts.')
    }
  }, [])

  useEffect(() => { void load(); void loadParts() }, [load, loadParts])

  const sorted = useMemo(() => (fixtures ?? []).slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)), [fixtures])
  const partsById = useMemo(() => new Map((parts ?? []).map((p) => [p.id, p] as const)), [parts])

  function set<K extends keyof FormState>(k: K, v: FormState[K]) {
    setForm((f) => (f ? { ...f, [k]: v } : f))
  }

  async function uploadImage(file: File, field: 'photo_url' | 'top_image_url') {
    if (file.size > 4 * 1024 * 1024) { toast.error('Photo is over 4 MB. Use a smaller photo.'); return }
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/fixtures/photo', { method: 'POST', body: fd })
      const body = await readBody(res)
      if (!res.ok) { toast.error(errorFrom(body, 'Could not upload the photo')); return }
      const url = typeof body.url === 'string' ? body.url : ''
      if (!url) { toast.error('Could not upload the photo. Try again.'); return }
      set(field, url)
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
      style: form.style,
      top_image_url: form.top_image_url,
    }
    setSaving(true)
    try {
      const url = form.id ? `/api/fixtures/${form.id}` : '/api/fixtures'
      const res = await fetch(url, {
        method: form.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await readBody(res)
      if (!res.ok) { toast.error(errorFrom(body, 'Could not save the fixture')); return }
      // A new fixture gets its photo in a second step, once its id exists.
      const newId = typeof body.id === 'string' ? body.id : null
      if (!form.id && form.photo_url && newId) {
        await fetch(`/api/fixtures/${newId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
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

  async function saveRecipe() {
    if (!form?.id) return
    setSavingRecipe(true)
    try {
      const res = await fetch(`/api/fixtures/${form.id}/recipe`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: draftToLines(form.recipe) }),
      })
      const body = await readBody(res)
      if (!res.ok) { toast.error(errorFrom(body, 'Could not save the recipe')); return }
      toast.success(form.recipe.length === 0 ? 'Recipe cleared' : 'Recipe saved')
      void load()
    } catch {
      toast.error('Could not reach the server. Try again.')
    } finally {
      setSavingRecipe(false)
    }
  }

  async function loadStarterRecipes() {
    if (!window.confirm(STARTER_CONFIRM)) return
    setStarting(true)
    try {
      const res = await fetch('/api/fixtures/starter-recipes', { method: 'POST' })
      const body = await readBody(res)
      if (!res.ok) { toast.error(errorFrom(body, 'Could not load the starter recipes')); return }
      const setList = Array.isArray(body.set) ? (body.set as { fixture?: unknown }[]) : []
      const skippedList = Array.isArray(body.skipped) ? (body.skipped as { fixture?: unknown; reason?: unknown }[]) : []
      setStarterResult({
        set: setList.map((s) => String(s.fixture ?? '')),
        skipped: skippedList.map((s) => ({ fixture: String(s.fixture ?? ''), reason: String(s.reason ?? 'Skipped') })),
      })
      void load()
      void loadParts()
    } catch {
      toast.error('Could not reach the server. Try again.')
    } finally {
      setStarting(false)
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
    const body = await readBody(res)
    if (!res.ok) { toast.error(errorFrom(body, 'Could not change the fixture')); return }
    void load()
  }

  return (
    <div className="fixture-library space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Fixtures</h2>
          <p className="text-xs text-gray-500">The booth fixtures we own. Each event layout places them on a grid.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={loadStarterRecipes} disabled={starting}
            className="flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-40">
            {starting && <Loader2 size={14} className="animate-spin" />} Load starter recipes
          </button>
          <button type="button" onClick={() => setForm({ ...EMPTY, accessories: [], recipe: [] })}
            className="flex items-center gap-1.5 rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] hover:opacity-90">
            <Plus size={14} /> Add fixture
          </button>
        </div>
      </div>

      {starterResult && (
        <div className="rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-800">
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">
              {starterResult.set.length === 1 ? 'Set on 1 fixture' : `Set on ${starterResult.set.length} fixtures`}
              {starterResult.set.length > 0 && <span className="font-normal text-gray-600">: {starterResult.set.join(', ')}</span>}
            </p>
            <button type="button" onClick={() => setStarterResult(null)} aria-label="Dismiss" className="p-0.5 text-gray-400 hover:text-gray-900"><X size={14} /></button>
          </div>
          {starterResult.skipped.length > 0 && (
            <div className="mt-2">
              <p className="font-semibold text-amber-800">Skipped</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-amber-900">
                {starterResult.skipped.map((s, i) => <li key={`${s.fixture}-${i}`}>{s.fixture ? `${s.fixture}: ` : ''}{s.reason}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!fixtures && !error && <div className="flex items-center gap-2 py-10 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading…</div>}

      {fixtures && fixtures.length === 0 && (
        <div className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">
          No fixtures yet. Add the first one with <strong>Add fixture</strong>.
        </div>
      )}

      {sorted.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {sorted.map((f) => {
            const recipe = f.recipe ?? []
            const recipeProblems = recipe.length > 0 && parts ? checkRecipe(recipe, new Map(Array.from(partsById, ([id, p]) => [id, p.name] as const))) : []
            return (
              <div key={f.id} className={cn('flex gap-3 rounded-xl border bg-white p-3 shadow-sm', f.active ? 'border-gray-100' : 'border-gray-200 opacity-60')}>
                {f.photo_url
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={f.photo_url} alt="" className="h-20 w-20 shrink-0 rounded-lg object-cover border border-gray-200" loading="lazy" />
                  : <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-300" style={{ background: f.color ?? '#F9FAFB' }}><ImageIcon size={18} /></div>}
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold text-gray-900 truncate">{f.name}</p>
                    <div className="flex shrink-0 gap-1">
                      <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold', f.style === 'pegboard' ? 'bg-amber-100 text-amber-900' : 'bg-gray-100 text-gray-700')}>
                        {styleBadge(f)}
                      </span>
                      {!f.active && <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">Off</span>}
                    </div>
                  </div>
                  <p className="text-[11px] text-gray-600">{formatMeasure(f.width, f.unit)} × {formatMeasure(f.depth, f.unit)}</p>
                  <p className="text-[11px] text-gray-600">Height {f.height != null ? formatMeasure(f.height, f.unit) : `${formatMeasure(defaultHeightInUnit(f.name, f.unit).value, defaultHeightInUnit(f.name, f.unit).unit)} (default)`}</p>
                  <p className="text-[11px] text-gray-600">Owned {f.quantity_owned} · {f.display_capacity} pairs display</p>
                  {recipe.length > 0
                    ? <p className="text-[11px] text-gray-700 truncate" title={parts ? cardSummary(recipe, partsById) : undefined}>{parts ? cardSummary(recipe, partsById) : 'Loading recipe…'}</p>
                    : <p className="text-[11px] text-gray-500">No recipe yet — uses the display capacity</p>}
                  {recipeProblems.length > 0 && <p className="text-[11px] font-semibold text-amber-800">Recipe needs a fix: open Edit</p>}
                  {f.accessories.length > 0 && (
                    <p className="text-[11px] text-gray-500 truncate">{f.accessories.map((a) => `${a.qty} ${a.item}`).join(', ')}</p>
                  )}
                  <div className="mt-2 flex gap-3 text-xs font-semibold">
                    <button type="button" onClick={() => setForm(toForm(f))} className="flex items-center gap-1 text-gray-800 hover:underline"><Pencil size={12} /> Edit</button>
                    <button type="button" onClick={() => toggleActive(f)} className="text-gray-500 hover:underline">{f.active ? 'Switch off' : 'Switch on'}</button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {form && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="max-h-[92vh] max-sm:max-h-[calc(100dvh-0.75rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-2xl bg-white p-5 pb-[max(env(safe-area-inset-bottom),1.25rem)] shadow-xl sm:rounded-2xl">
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

              <Field label="3D style">
                <select value={form.style} onChange={(e) => set('style', e.target.value as FixtureStyle)} className="input bg-white">
                  {(Object.keys(STYLE_LABELS) as FixtureStyle[]).map((s) => <option key={s} value={s}>{STYLE_LABELS[s]}</option>)}
                </select>
                <span className="text-[10px] text-gray-500">Pegboard rack draws the rack from its recipe in the 3D view. Counter draws the event Table (a counter that holds no stock: display capacity is ignored). Spinning wheel and Drop ball are display props on a stand: they hold no stock, so they never reach the stock list.</span>
              </Field>

              {(form.style === 'pegboard' || form.style === 'counter') && (
                <div>
                  <p className="mb-1 text-xs font-semibold text-gray-700">{form.style === 'counter' ? 'Logo image on the front sticker (optional, up to 4 MB; empty = XOCKS logo)' : 'Top board image (optional, up to 4 MB)'}</p>
                  <div className="flex items-center gap-3">
                    {form.top_image_url
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={form.top_image_url} alt="" className="h-14 w-24 rounded-lg object-contain bg-black border border-gray-200" />
                      : <div className="flex h-14 w-24 items-center justify-center rounded-lg border border-dashed border-gray-300 bg-black text-[10px] text-gray-400">{form.name.trim() || 'Fixture name'}</div>}
                    <div className="flex flex-col gap-1">
                      <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading}
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadImage(f, 'top_image_url'); e.target.value = '' }}
                        className="text-xs" />
                      {form.top_image_url && (
                        <button type="button" onClick={() => set('top_image_url', null)} className="self-start text-xs font-semibold text-gray-600 hover:underline">Remove</button>
                      )}
                    </div>
                    {uploading && <Loader2 size={14} className="animate-spin text-gray-500" />}
                  </div>
                  <span className="text-[10px] text-gray-500">Shown on the top logo board of a 2 m rack. Leave empty for black with the fixture name.</span>
                </div>
              )}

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
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadImage(f, 'photo_url'); e.target.value = '' }}
                    className="text-xs" />
                  {uploading && <Loader2 size={14} className="animate-spin text-gray-500" />}
                </div>
              </Field>

              <Field label="Notes">
                <textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={2} maxLength={500} className="input" />
              </Field>

              <RecipeEditor
                saved={!!form.id}
                draft={form.recipe}
                parts={parts}
                partsError={partsError}
                partsById={partsById}
                saving={savingRecipe}
                onChange={(recipe) => set('recipe', recipe)}
                onSave={saveRecipe}
              />
            </div>

            <StickyActionBar className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setForm(null)} className="px-4 py-2 text-xs font-semibold text-gray-600">Cancel</button>
              <button type="button" disabled={saving || uploading || !form.name.trim()} onClick={save}
                className="rounded-lg bg-[#0A0A0A] px-4 py-2 text-xs font-semibold text-[#FFD700] disabled:opacity-40">
                {saving ? 'Saving…' : 'Save fixture'}
              </button>
            </StickyActionBar>
          </div>
        </div>
      )}
      {/* Scoped to this page's form inputs only. */}
      <style>{`.fixture-library .input { width: 100%; padding: 0.5rem 0.625rem; font-size: 0.875rem; border: 1px solid #e5e7eb; border-radius: 0.5rem; }`}</style>
    </div>
  )
}

function RecipeEditor({ saved, draft, parts, partsError, partsById, saving, onChange, onSave }: {
  saved: boolean
  draft: RecipeDraft[]
  parts: PartDef[] | null
  partsError: string | null
  partsById: Map<string, PartDef>
  saving: boolean
  onChange: (draft: RecipeDraft[]) => void
  onSave: () => void
}) {
  const activeIds = useMemo(() => new Set((parts ?? []).filter((p) => p.active).map((p) => p.id)), [parts])

  if (!saved) {
    return (
      <div className="rounded-lg border border-dashed border-gray-300 p-3">
        <p className="text-xs font-semibold text-gray-700">Recipe</p>
        <p className="mt-1 text-[11px] text-gray-500">Save the fixture first, then add its recipe (the parts for one copy).</p>
      </div>
    )
  }

  const errors = parts ? draftErrors(draft, partsById) : []
  const summary = parts ? draftSummary(draft, partsById) : []

  function setLine(i: number, patch: Partial<RecipeDraft>) {
    onChange(draft.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  }

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 p-3">
      <div>
        <p className="text-xs font-semibold text-gray-700">Recipe (parts for one copy)</p>
        <p className="text-[10px] text-gray-500">Recipes are saved with <strong>Save recipe</strong>, separately from the fixture&apos;s own Save.</p>
      </div>

      {partsError && <p className="rounded border border-red-200 bg-red-50 p-2 text-[11px] text-red-800">{partsError}</p>}
      {!parts && !partsError && <p className="flex items-center gap-2 text-[11px] text-gray-500"><Loader2 size={12} className="animate-spin" /> Loading parts…</p>}

      {parts && (
        <>
          {draft.length === 0 && <p className="text-[11px] text-gray-500">No recipe yet. This fixture uses its display capacity. Saving with no lines clears the recipe.</p>}

          <div className="space-y-2">
            {draft.map((l, i) => {
              const part = l.part_id ? partsById.get(l.part_id) : undefined
              const warn = !l.part_id
                ? null
                : !part
                  ? 'This part is no longer in the parts library. Pick another part.'
                  : !activeIds.has(part.id)
                    ? 'This part is switched off. Switch it on in Parts or pick another part.'
                    : null
              return (
                <div key={i} className="space-y-2 rounded-lg border border-gray-200 p-2">
                  <div className="flex gap-2">
                    <select value={l.part_id} onChange={(e) => setLine(i, { part_id: e.target.value })} aria-label="Part"
                      className="input min-w-0 flex-1 bg-white">
                      <option value="">Choose a part…</option>
                      {PART_VARIANTS.map((v) => {
                        const group = (parts ?? []).filter((p) => p.active && p.size_variant === v)
                        if (group.length === 0) return null
                        return (
                          <optgroup key={v} label={PART_VARIANT_LABELS[v]}>
                            {group.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                          </optgroup>
                        )
                      })}
                      {l.part_id && !activeIds.has(l.part_id) && (
                        <option value={l.part_id}>{part ? `${part.name} (switched off)` : 'Missing part'}</option>
                      )}
                    </select>
                    <button type="button" onClick={() => onChange(draft.filter((_, j) => j !== i))} aria-label="Remove line"
                      className="px-2 text-gray-400 hover:text-red-600"><Trash2 size={14} /></button>
                  </div>
                  <div className="flex gap-2">
                    <div className="w-24 shrink-0" title="Quantity (1–999)">
                      <input type="number" min={1} max={999} step={1} value={l.qty} aria-label="Quantity"
                        onChange={(e) => setLine(i, { qty: e.target.value })} className="input" />
                    </div>
                    <label className="flex shrink-0 items-center gap-1 text-[11px] text-gray-700" title="Left out of a placed fixture when its option is off (Bring patch machines)">
                      <input type="checkbox" checked={l.optional} onChange={(e) => setLine(i, { optional: e.target.checked })} />
                      Optional
                    </label>
                    <select value={l.role} onChange={(e) => setLine(i, { role: e.target.value as RecipeRole })} aria-label="Role"
                      className="input min-w-0 flex-1 bg-white">
                      {RECIPE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                    </select>
                  </div>
                  {warn && <p className="text-[11px] font-semibold text-amber-800">{warn}</p>}
                </div>
              )
            })}
          </div>

          <button type="button" onClick={() => onChange([...draft, { part_id: '', qty: '1', role: 'other', optional: false }])}
            className="text-xs font-semibold text-[#B45309] hover:underline">+ Add line</button>

          {summary.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-gray-700">
              {summary.map((s, i) => <li key={i}>{s}</li>)}
            </ul>
          )}

          {errors.length > 0 && (
            <ul className="space-y-0.5 rounded border border-red-200 bg-red-50 p-2 text-[11px] text-red-800">
              {errors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}

          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] text-gray-500">Rules: exactly 2 stands (one each side), at most one stand part, at most one pegboard panel part, no duplicate parts.</p>
            <button type="button" disabled={saving || errors.length > 0} onClick={onSave}
              className="shrink-0 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-40">
              {saving ? 'Saving…' : 'Save recipe'}
            </button>
          </div>
        </>
      )}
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
