'use client'

// Parts (Operations → Parts, /admin/parts). Display equipment for event booths.
// Super admins and ops managers only: the API enforces this, the page shows its
// errors. Parts never touch products, location stock, Office (HQ) stock or event
// stock, and this page reads or changes none of them.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ChevronDown, ChevronUp, Image as ImageIcon, Loader2, Pencil, Plus, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PART_KINDS, PART_KIND_LABELS, PART_VARIANTS, PART_VARIANT_LABELS, type PartDef, type PartKind, type PartVariant } from '@/lib/layout/parts'
import { DEFAULT_HOOK_PAIRS, type HookPairs } from '@/lib/layout/hooks'
import { StickyActionBar } from '@/components/shared/mobile'

interface PartAdjustmentRow {
  id: string
  part_id: string
  part_name: string
  delta: number
  owned_before: number
  owned_after: number
  reason: string
  source: 'manual' | 'loss_confirm'
  event_id: string | null
  event_name: string | null
  adjusted_by_name: string | null
  adjusted_at: string
}

interface PartsData {
  parts: PartDef[]
  adjustments: PartAdjustmentRow[]
  hookPairs: HookPairs
}

interface StarterResult {
  added: string[]
  skipped: string[]
}

interface PartForm {
  id: string | null
  name: string
  size_variant: PartVariant
  kind: PartKind
  photo_url: string | null
  notes: string
  active: boolean
}

interface ApiOk { ok: true; body: Record<string, unknown> }
interface ApiFail { ok: false; message: string }
type ApiResult = ApiOk | ApiFail

const LOG_LIMIT = 300
const INPUT = 'w-full rounded-lg border border-gray-200 bg-white px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FFD700]'
const BUTTON_DARK = 'rounded-lg bg-[#0A0A0A] px-4 py-2.5 text-xs font-semibold text-[#FFD700] hover:opacity-90 disabled:opacity-40'
const BUTTON_LIGHT = 'rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-40'

const MYT_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** Calls the API and never throws. Returns the server's { error } text when there is one. */
async function callApi(url: string, init?: RequestInit): Promise<ApiResult> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    return { ok: false, message: 'Could not reach the server. Check the connection and try again.' }
  }
  let body: Record<string, unknown> = {}
  try {
    const parsed: unknown = await res.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
  } catch {
    // Empty or non-JSON body, for example when the host stopped the function.
  }
  if (!res.ok) {
    const serverMessage = typeof body.error === 'string' ? body.error.trim() : ''
    if (serverMessage) return { ok: false, message: serverMessage }
    return {
      ok: false,
      message: res.status >= 500
        ? 'The server did not finish the request. Reload the page and check the log before trying again.'
        : 'The request failed. Try again.',
    }
  }
  return { ok: true, body }
}

function jsonInit(method: string, data: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
}

function parseWhole(text: string): number | null {
  const t = text.trim()
  const n = Number(t)
  return t !== '' && Number.isInteger(n) && n >= 1 && n <= 50 ? n : null
}

function readHookPairs(raw: unknown): HookPairs {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pick = (k: keyof HookPairs): number => {
    const n = Number(src[k])
    return Number.isInteger(n) && n >= 1 && n <= 50 ? n : DEFAULT_HOOK_PAIRS[k]
  }
  return { medium_crew_half: pick('medium_crew_half'), medium_ankle: pick('medium_ankle'), short: pick('short') }
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : MYT_FORMAT.format(d)
}

function formatDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`
}

function sourceLabel(a: PartAdjustmentRow): string {
  if (a.source === 'loss_confirm') return `Confirmed loss at ${a.event_name?.trim() || 'an event'}`
  return 'Manual'
}

const VARIANT_CHIP: Record<PartVariant, string> = {
  none: 'bg-gray-100 text-gray-700',
  regular: 'bg-sky-50 text-sky-800',
  wide: 'bg-amber-50 text-amber-800',
}

export function PartsPage() {
  const [data, setData] = useState<PartsData | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'active'>('all')
  const [form, setForm] = useState<PartForm | null>(null)
  const [adjusting, setAdjusting] = useState<PartDef | null>(null)
  const [starting, setStarting] = useState(false)
  const [starterResult, setStarterResult] = useState<StarterResult | null>(null)
  const [logOpen, setLogOpen] = useState(false)

  const load = useCallback(async () => {
    const r = await callApi('/api/parts')
    if (!r.ok) { setPageError(r.message); return }
    setPageError(null)
    setData({
      parts: Array.isArray(r.body.parts) ? (r.body.parts as PartDef[]) : [],
      adjustments: Array.isArray(r.body.adjustments) ? (r.body.adjustments as PartAdjustmentRow[]) : [],
      hookPairs: readHookPairs(r.body.hook_pairs),
    })
  }, [])

  useEffect(() => { void load() }, [load])

  const visibleParts = useMemo(() => {
    if (!data) return []
    const q = query.trim().toLowerCase()
    return data.parts
      .filter((p) => (filter === 'all' || p.active) && (!q || p.name.toLowerCase().includes(q) || (p.notes ?? '').toLowerCase().includes(q)))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
  }, [data, query, filter])

  const logRows = useMemo(() => {
    if (!data) return []
    return data.adjustments
      .slice()
      .sort((a, b) => (Date.parse(b.adjusted_at) || 0) - (Date.parse(a.adjusted_at) || 0))
      .slice(0, LOG_LIMIT)
  }, [data])

  async function loadStarter() {
    if (!window.confirm('Load the starter parts? Each one not there yet is added with 0 owned. Names that already exist are skipped.')) return
    setStarting(true)
    const r = await callApi('/api/parts/starter', { method: 'POST' })
    setStarting(false)
    if (!r.ok) { setPageError(r.message); return }
    setStarterResult({ added: stringList(r.body.added), skipped: stringList(r.body.skipped) })
    toast.success('Starter parts loaded')
    void load()
  }

  return (
    <div className="parts-page space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Parts</h2>
          <p className="text-xs text-gray-500">Display equipment for event booths. Separate from products and stock.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={loadStarter} disabled={starting || !data} className={BUTTON_LIGHT}>
            {starting ? 'Loading…' : 'Load starter parts'}
          </button>
          <button type="button" onClick={() => setForm({ id: null, name: '', size_variant: 'none', kind: 'equipment', photo_url: null, notes: '', active: true })}
            disabled={!data} className={cn(BUTTON_DARK, 'flex items-center gap-1.5')}>
            <Plus size={14} /> Add part
          </button>
        </div>
      </div>

      {pageError && <ErrorBox message={pageError} />}

      {starterResult && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">Added {starterResult.added.length}, already there {starterResult.skipped.length}</p>
            <button type="button" onClick={() => setStarterResult(null)} aria-label="Dismiss" className="p-1 text-emerald-800 hover:text-emerald-950"><X size={16} /></button>
          </div>
          <p className="mt-1 text-xs"><span className="font-semibold">Added:</span> {starterResult.added.length ? starterResult.added.join(', ') : '—'}</p>
          <p className="mt-1 text-xs"><span className="font-semibold">Already there:</span> {starterResult.skipped.length ? starterResult.skipped.join(', ') : '—'}</p>
        </div>
      )}

      {!data && !pageError && <div className="flex items-center gap-2 py-10 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading…</div>}

      {data && (
        <>
          <HookPairsCard
            key={`${data.hookPairs.medium_crew_half}-${data.hookPairs.medium_ankle}-${data.hookPairs.short}`}
            value={data.hookPairs}
            onSaved={(hp) => setData((d) => (d ? { ...d, hookPairs: hp } : d))}
          />

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[200px] flex-1">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search parts or notes"
                className={cn(INPUT, 'py-2.5 pl-9')} aria-label="Search parts" />
            </div>
            <div className="inline-flex overflow-hidden rounded-lg border border-gray-200 bg-white text-xs font-semibold">
              {(['all', 'active'] as const).map((f) => (
                <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
                  className={cn('px-4 py-2.5', filter === f ? 'bg-[#0A0A0A] text-[#FFD700]' : 'text-gray-600 hover:bg-gray-50')}>
                  {f === 'all' ? 'All' : 'Active'}
                </button>
              ))}
            </div>
          </div>

          {data.parts.length === 0 && (
            <div className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">
              No parts yet. Use <strong>Load starter parts</strong> or <strong>Add part</strong>.
            </div>
          )}
          {data.parts.length > 0 && visibleParts.length === 0 && (
            <p className="rounded-xl border border-gray-100 bg-white p-6 text-center text-sm text-gray-500">No parts match.</p>
          )}

          {visibleParts.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {visibleParts.map((p) => (
                <li key={p.id} className={cn('flex flex-col gap-3 rounded-xl border bg-white p-3 shadow-sm sm:flex-row', p.active ? 'border-gray-100' : 'border-gray-200 opacity-70')}>
                  <div className="flex gap-3">
                    {p.photo_url
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={p.photo_url} alt="" className="h-16 w-16 shrink-0 rounded-lg border border-gray-200 object-cover" loading="lazy" />
                      : <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 text-gray-300"><ImageIcon size={18} /></div>}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-gray-900">{p.name}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold', VARIANT_CHIP[p.size_variant])}>{PART_VARIANT_LABELS[p.size_variant]}</span>
                        {p.kind === 'consumable' && <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold text-orange-900" title="Used up at events. Never a loss.">Consumable</span>}
                        {!p.active && <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">Inactive</span>}
                      </div>
                      {p.notes && <p className="mt-1 line-clamp-2 text-[11px] text-gray-500">{p.notes}</p>}
                    </div>
                  </div>
                  <div className="flex flex-1 items-center justify-between gap-2 sm:flex-col sm:items-end sm:justify-between">
                    <p className="text-xs text-gray-600">Owned <span className="text-lg font-bold text-gray-900">{p.qty_owned}</span></p>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => setForm({ id: p.id, name: p.name, size_variant: p.size_variant, kind: p.kind, photo_url: p.photo_url, notes: p.notes ?? '', active: p.active })}
                        className="flex min-h-[40px] items-center gap-1 rounded-lg px-3 text-xs font-semibold text-gray-700 hover:bg-gray-100">
                        <Pencil size={12} /> Edit
                      </button>
                      <button type="button" onClick={() => setAdjusting(p)}
                        className="min-h-[40px] rounded-lg bg-[#0A0A0A] px-3 text-xs font-semibold text-[#FFD700] hover:opacity-90">
                        Adjust owned
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <section className="rounded-xl border border-gray-100 bg-white shadow-sm">
            <button type="button" onClick={() => setLogOpen((o) => !o)} aria-expanded={logOpen}
              className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left">
              <span>
                <span className="block text-sm font-semibold text-gray-900">Adjustment log</span>
                <span className="block text-[11px] text-gray-500">Newest first, last {LOG_LIMIT}. Read only.</span>
              </span>
              {logOpen ? <ChevronUp size={18} className="text-gray-500" /> : <ChevronDown size={18} className="text-gray-500" />}
            </button>
            {logOpen && (
              logRows.length === 0
                ? <p className="border-t border-gray-100 px-4 py-6 text-center text-sm text-gray-500">No adjustments yet.</p>
                : (
                  <ul className="divide-y divide-gray-100 border-t border-gray-100">
                    {logRows.map((a) => (
                      <li key={a.id} className="px-4 py-2.5 text-xs">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                          <span className="font-semibold text-gray-900">{a.part_name || '—'}</span>
                          <span className="text-gray-500">{formatWhen(a.adjusted_at)}</span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-gray-600">
                          <span className={cn('font-semibold', Number(a.delta) > 0 ? 'text-emerald-700' : 'text-red-700')}>{formatDelta(Number(a.delta))}</span>
                          <span>{a.owned_before} → {a.owned_after}</span>
                          <span>By {a.adjusted_by_name?.trim() || '—'}</span>
                          <span>{sourceLabel(a)}</span>
                        </div>
                        <p className="mt-0.5 text-gray-700">{a.reason}</p>
                      </li>
                    ))}
                  </ul>
                )
            )}
          </section>
        </>
      )}

      {form && (
        <PartFormDialog
          initial={form}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); void load() }}
        />
      )}

      {adjusting && (
        <AdjustDialog
          part={adjusting}
          onClose={() => setAdjusting(null)}
          onSaved={() => { setAdjusting(null); void load() }}
        />
      )}
    </div>
  )
}

function ErrorBox({ message }: { message: string }) {
  return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</div>
}

function ModalShell({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[92vh] max-sm:max-h-[calc(100dvh-0.75rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl bg-white p-5 pb-[max(env(safe-area-inset-bottom),1.25rem)] shadow-xl sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-900">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-gray-500 hover:text-gray-900"><X size={18} /></button>
        </div>
        <div className="space-y-4">{children}</div>
        <StickyActionBar className="mt-5 flex justify-end gap-2">{footer}</StickyActionBar>
      </div>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-gray-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-gray-500">{hint}</span>}
    </label>
  )
}

function PartFormDialog({ initial, onClose, onSaved }: { initial: PartForm; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<PartForm>(initial)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function set<K extends keyof PartForm>(k: K, v: PartForm[K]) {
    setForm((f) => ({ ...f, [k]: v }))
  }

  async function uploadPhoto(file: File) {
    if (file.size > 4 * 1024 * 1024) { setError('Photo is over 4 MB. Use a smaller photo.'); return }
    setUploading(true)
    setError(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/fixtures/photo', { method: 'POST', body: fd })
      let body: Record<string, unknown> = {}
      try {
        const parsed: unknown = await res.json()
        if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
      } catch {
        // Empty body.
      }
      if (!res.ok) {
        setError(typeof body.error === 'string' && body.error.trim() ? body.error : 'Could not upload the photo. Try again.')
        return
      }
      if (typeof body.url === 'string' && body.url.startsWith('https://')) set('photo_url', body.url)
      else setError('Could not upload the photo. Try again.')
    } catch {
      setError('Could not upload the photo. Check the connection.')
    } finally {
      setUploading(false)
    }
  }

  async function save() {
    const payload = {
      name: form.name.trim(),
      size_variant: form.size_variant,
      kind: form.kind,
      photo_url: form.photo_url,
      notes: form.notes.trim() || null,
      active: form.active,
    }
    setSaving(true)
    setError(null)
    const r = form.id
      ? await callApi(`/api/parts/${form.id}`, jsonInit('PATCH', payload))
      : await callApi('/api/parts', jsonInit('POST', payload))
    setSaving(false)
    if (!r.ok) { setError(r.message); return }
    toast.success(form.id ? 'Part saved' : 'Part added')
    onSaved()
  }

  return (
    <ModalShell
      title={form.id ? 'Edit part' : 'Add part'}
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold text-gray-600">Cancel</button>
          <button type="button" disabled={saving || uploading || !form.name.trim()} onClick={save} className={BUTTON_DARK}>
            {saving ? 'Saving…' : 'Save part'}
          </button>
        </>
      )}
    >
      {error && <ErrorBox message={error} />}

      <Field label="Name">
        <input value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={120} placeholder="e.g. Pegboard panel – regular"
          className={INPUT} />
      </Field>

      <div>
        <span className="mb-1 block text-xs font-semibold text-gray-700">Size</span>
        <div className="grid grid-cols-3 gap-2">
          {PART_VARIANTS.map((v) => (
            <button key={v} type="button" onClick={() => set('size_variant', v)} aria-pressed={form.size_variant === v}
              className={cn('min-h-[44px] rounded-lg border px-2 text-xs font-semibold',
                form.size_variant === v ? 'border-[#0A0A0A] bg-[#0A0A0A] text-[#FFD700]' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50')}>
              {PART_VARIANT_LABELS[v]}
            </button>
          ))}
        </div>
        <span className="mt-1 block text-[11px] text-gray-500">Regular and Wide are separate parts, even when the names are close.</span>
      </div>

      <div>
        <span className="mb-1 block text-xs font-semibold text-gray-700">Kind</span>
        <div className="grid grid-cols-2 gap-2">
          {PART_KINDS.map((k) => (
            <button key={k} type="button" onClick={() => set('kind', k)} aria-pressed={form.kind === k}
              className={cn('min-h-[44px] rounded-lg border px-2 text-xs font-semibold',
                form.kind === k ? 'border-[#0A0A0A] bg-[#0A0A0A] text-[#FFD700]' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50')}>
              {PART_KIND_LABELS[k]}
            </button>
          ))}
        </div>
        <span className="mt-1 block text-[11px] text-gray-500">Consumables are used up at events (ziplock bags, patches, free socks). They stay on the checklist, but a short return is never a loss and Confirm losses never reduces them.</span>
      </div>

      <Field label="Photo (optional, up to 4 MB)">
        <div className="flex items-center gap-3">
          {form.photo_url
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={form.photo_url} alt="" className="h-14 w-14 rounded-lg border border-gray-200 object-cover" />
            : <div className="h-14 w-14 rounded-lg border border-dashed border-gray-300" />}
          <input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadPhoto(f); e.target.value = '' }}
            className="text-xs" />
          {uploading && <Loader2 size={14} className="animate-spin text-gray-500" />}
          {form.photo_url && !uploading && (
            <button type="button" onClick={() => set('photo_url', null)} className="text-xs text-gray-500 hover:underline">Remove</button>
          )}
        </div>
      </Field>

      <Field label="Notes">
        <textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={2} maxLength={500} className={INPUT} />
      </Field>

      <label className="flex items-center gap-2 text-sm text-gray-800">
        <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} className="h-4 w-4" />
        Active (can be used on layouts)
      </label>
      <p className="text-[11px] text-gray-500">Owned quantity is changed with <strong>Adjust owned</strong>, not here.</p>
    </ModalShell>
  )
}

function AdjustDialog({ part, onClose, onSaved }: { part: PartDef; onClose: () => void; onSaved: () => void }) {
  const [sign, setSign] = useState<1 | -1>(1)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const magnitude = Number(amount)
  const amountOk = amount.trim() !== '' && Number.isInteger(magnitude) && magnitude > 0 && magnitude <= 9999
  const delta = amountOk ? sign * magnitude : 0
  const newTotal = part.qty_owned + delta
  const belowZero = amountOk && newTotal < 0
  const reasonOk = reason.trim().length >= 3
  const canSave = amountOk && !belowZero && reasonOk && !saving

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError(null)
    const r = await callApi(`/api/parts/${part.id}/adjust`, jsonInit('POST', { delta, reason: reason.trim() }))
    setSaving(false)
    if (!r.ok) { setError(r.message); return }
    const owned = typeof r.body.owned === 'number' ? r.body.owned : newTotal
    toast.success(`${part.name}: owned is now ${owned}`)
    onSaved()
  }

  return (
    <ModalShell
      title="Adjust owned"
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold text-gray-600">Cancel</button>
          <button type="button" disabled={!canSave} onClick={save} className={BUTTON_DARK}>
            {saving ? 'Saving…' : 'Save adjustment'}
          </button>
        </>
      )}
    >
      {error && <ErrorBox message={error} />}

      <div>
        <p className="text-sm font-semibold text-gray-900">{part.name}</p>
        <p className="text-xs text-gray-500">Owned now: {part.qty_owned}</p>
      </div>

      <div>
        <span className="mb-1 block text-xs font-semibold text-gray-700">Change</span>
        <div className="flex items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border border-gray-200 text-xs font-semibold">
            <button type="button" onClick={() => setSign(1)} aria-pressed={sign === 1}
              className={cn('min-h-[44px] px-4', sign === 1 ? 'bg-emerald-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50')}>+ Add</button>
            <button type="button" onClick={() => setSign(-1)} aria-pressed={sign === -1}
              className={cn('min-h-[44px] px-4', sign === -1 ? 'bg-red-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50')}>− Take away</button>
          </div>
          <input type="number" inputMode="numeric" min={1} max={9999} step={1} value={amount}
            onChange={(e) => setAmount(e.target.value)} placeholder="0" aria-label="Number of parts"
            className={cn(INPUT, 'min-h-[44px] w-28 text-base')} />
        </div>
      </div>

      <div className="rounded-lg bg-gray-50 p-3 text-sm">
        <p className="text-gray-600">New total</p>
        <p className={cn('text-xl font-bold', belowZero ? 'text-red-700' : 'text-gray-900')}>
          {amountOk ? newTotal : part.qty_owned}
        </p>
        {belowZero && <p className="mt-1 text-xs font-semibold text-red-700">That would take owned below 0. Change the number.</p>}
      </div>

      <Field label="Reason" hint="Say why, e.g. “Bought 4 more” or “Damaged at Mid Valley”. At least 3 letters.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className={cn(INPUT, 'min-h-[44px]')} />
      </Field>
    </ModalShell>
  )
}

function HookPairsCard({ value, onSaved }: { value: HookPairs; onSaved: (hp: HookPairs) => void }) {
  const [crew, setCrew] = useState(String(value.medium_crew_half))
  const [ankle, setAnkle] = useState(String(value.medium_ankle))
  const [short, setShort] = useState(String(value.short))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    const parsed = { medium_crew_half: parseWhole(crew), medium_ankle: parseWhole(ankle), short: parseWhole(short) }
    if (parsed.medium_crew_half === null || parsed.medium_ankle === null || parsed.short === null) {
      setError('Each number must be a whole number from 1 to 50.')
      return
    }
    const values: HookPairs = { medium_crew_half: parsed.medium_crew_half, medium_ankle: parsed.medium_ankle, short: parsed.short }
    setSaving(true)
    setError(null)
    const r = await callApi('/api/parts/hook-pairs', jsonInit('PUT', values))
    setSaving(false)
    if (!r.ok) { setError(r.message); return }
    toast.success('Pairs per hook saved')
    onSaved(r.body.hook_pairs && typeof r.body.hook_pairs === 'object' ? readHookPairs(r.body.hook_pairs) : values)
  }

  const rows: { label: string; def: number; value: string; set: (v: string) => void }[] = [
    { label: 'Medium – crew & half', def: DEFAULT_HOOK_PAIRS.medium_crew_half, value: crew, set: setCrew },
    { label: 'Medium – ankle', def: DEFAULT_HOOK_PAIRS.medium_ankle, value: ankle, set: setAnkle },
    { label: 'Short – all types', def: DEFAULT_HOOK_PAIRS.short, value: short, set: setShort },
  ]

  return (
    <section className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
      <h3 className="text-sm font-bold text-gray-900">Pairs per hook</h3>
      <p className="mt-1 text-xs text-gray-600">Hooks per board × panels gives the hooks needed; each hook holds this many pairs.</p>
      {error && <div className="mt-3"><ErrorBox message={error} /></div>}
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {rows.map((row) => (
          <Field key={row.label} label={`${row.label} (default ${row.def})`}>
            <input type="number" inputMode="numeric" min={1} max={50} step={1} value={row.value}
              onChange={(e) => row.set(e.target.value)} className={cn(INPUT, 'min-h-[44px] text-base')} />
          </Field>
        ))}
      </div>
      <div className="mt-3 flex justify-end">
        <button type="button" onClick={save} disabled={saving} className={BUTTON_DARK}>
          {saving ? 'Saving…' : 'Save pairs'}
        </button>
      </div>
    </section>
  )
}
