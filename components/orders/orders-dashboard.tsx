'use client'

// /admin/orders — order tracker (admin + ops). Phone-first: cards below md, tables above.
// Reads /api/admin/orders; actions: Refresh now, Acknowledge / Resolve a case, Targets,
// Test Flexship connection (super_admin). Nothing here writes to Shopify, Flexship or a customer.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Loader2, PlugZap, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { FiltersToggle, MobileCard, MobileCardList, Modal, ResponsiveTable, StickyActionBar } from '@/components/shared/mobile'
import { fmtDay, fmtDayTime, fmtDuration } from '@/lib/orders/time'
import { STAGES, STAGE_LABELS, type Targets } from '@/lib/orders/types'
import { FlexshipChase } from './flexship-chase'

interface Metrics {
  orders: number
  shippedOnTimePct: number | null
  shippedCounted: number
  avgOrderToLabelMs: number | null
  deliveredOnTimePct: number | null
  deliveredCounted: number
  avgOrderToDeliveredMs: number | null
  openCases: number
}

interface NeedsItem {
  id: string
  case_no: string
  order_name: string | null
  type: string
  type_label: string
  status: 'open' | 'acknowledged'
  summary: string
  opened_at: string
  late_ms: number
  promised_update_at: string | null
  promised_overdue: boolean
}

interface OrderItem {
  order_name: string
  stage: string
  stage_label: string
  paid_at: string | null
  region: 'peninsula' | 'east' | null
  customer_name: string | null
  ship_state: string | null
  due_at: string | null
  late_ms: number
  open_cases: number
  tracking_no: string | null
  is_test: boolean
  flexship_status: string | null
}

interface Data {
  now: string
  role: 'super_admin' | 'ops_manager'
  metrics: Metrics
  needs_action: NeedsItem[]
  orders: OrderItem[]
  total: number
  page: number
  page_size: number
  flexship: {
    configured: boolean
    last_read: { at: string | null; ok: boolean | null; error: string | null } | null
    last_test: { at: string; ok: boolean | null } | null
  }
  last_sync: { at: string | null; ok: boolean | null } | null
  targets: Targets
  stuck_on_stock: { sku: string; orders: number; qty: number; oldest: string | null }[]
  chase_whatsapp: string
  chase_send: boolean
  emails: string
  targets_log: { key: string; old_value: string | null; new_value: string | null; changed_by_name: string | null; changed_at: string }[]
}

const orderHref = (name: string | null) => `/admin/orders/${encodeURIComponent((name ?? '').replace(/^#/, ''))}`

export function StagePill({ stage, label }: { stage: string; label: string }) {
  const tone =
    stage === 'refused' || stage === 'cancelled' ? 'bg-red-50 text-red-700 border-red-100'
      : stage === 'done' || stage === 'delivered' ? 'bg-green-50 text-green-700 border-green-100'
        : stage === 'check_in_due' ? 'bg-amber-50 text-amber-800 border-amber-100'
          : 'bg-gray-50 text-gray-700 border-gray-200'
  return <span className={cn('inline-block px-2 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap', tone)}>{label}</span>
}

function Tile({ label, value, sub, testId }: { label: string; value: string; sub?: string; testId: string }) {
  return (
    <div className="bg-white rounded-xl shadow-sm p-3 sm:p-4 min-w-0" data-testid={testId}>
      <div className="text-[11px] uppercase tracking-wide text-gray-400">{label}</div>
      <div className="text-xl sm:text-2xl font-bold text-[#0A0A0A] mt-0.5">{value}</div>
      {sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}
    </div>
  )
}

const pct = (n: number | null) => (n === null ? '–' : `${n}%`)
const dur = (ms: number | null) => (ms === null ? '–' : fmtDuration(ms))
const btn = 'inline-flex items-center justify-center gap-2 min-h-10 px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50'
const btnDark = `${btn} bg-[#0A0A0A] text-[#FFD700] hover:bg-black`
const btnLight = `${btn} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50`
const input = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-base sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FFD700]'

// ── Case action dialog (Acknowledge with optional note / Resolve with a short note) ───────────

export function CaseActionDialog({ caseNo, action, onClose, onDone, caseId }: {
  caseNo: string; caseId: string; action: 'acknowledge' | 'resolve' | 'note'; onClose: () => void; onDone: () => void
}) {
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const needsNote = action !== 'acknowledge'
  const title = action === 'acknowledge' ? `Acknowledge ${caseNo}` : action === 'resolve' ? `Resolve ${caseNo}` : `Add a note to ${caseNo}`
  async function submit() {
    if (needsNote && !note.trim()) { toast.error('Add a short note'); return }
    setSaving(true)
    const res = await fetch(`/api/admin/orders/cases/${caseId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, note }),
    })
    const body = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(body.error ?? 'Could not save'); return }
    toast.success(action === 'acknowledge' ? `${caseNo} acknowledged` : action === 'resolve' ? `${caseNo} resolved` : 'Note added')
    onDone()
  }
  return (
    <Modal label={title} className="max-w-md p-5" onBackdrop={onClose}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <h2 className="text-lg font-bold text-[#0A0A0A]">{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="p-2 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <label className="block text-sm text-gray-600 mb-1" htmlFor="case-note">{needsNote ? 'Short note (required)' : 'Note (optional)'}</label>
      <textarea id="case-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} className={input} placeholder={action === 'resolve' ? 'What was done' : ''} />
      <StickyActionBar className="flex gap-2 justify-end mt-4">
        <button type="button" onClick={onClose} className={btnLight}>Cancel</button>
        <button type="button" onClick={submit} disabled={saving} className={btnDark} data-testid="case-action-save">
          {saving && <Loader2 size={16} className="animate-spin" />}
          {action === 'acknowledge' ? 'Acknowledge' : action === 'resolve' ? 'Resolve' : 'Add note'}
        </button>
      </StickyActionBar>
    </Modal>
  )
}

// ── Targets dialog ─────────────────────────────────────────────────────────────────────────────

const TARGET_FIELDS: { key: Exclude<keyof Targets, 'dispatchBatches' | 'checkinEnabled'>; label: string; unit: string; checkin?: boolean }[] = [
  { key: 'labelHours', label: 'Label made within', unit: 'hours of payment (Sundays skipped)' },
  { key: 'pickupHours', label: 'J&T pickup within', unit: 'hours of the label' },
  { key: 'scanGapHours', label: 'New J&T scan every', unit: 'hours in transit' },
  { key: 'deliveryDaysPeninsula', label: 'Delivered within (Peninsula)', unit: 'days of payment' },
  { key: 'deliveryDaysEast', label: 'Delivered within (Sabah, Sarawak, Labuan)', unit: 'days of payment' },
  { key: 'checkinDays', label: 'Check-in due', unit: 'days after delivery', checkin: true },
  { key: 'checkinWindowDays', label: 'Check-in only if delivered within', unit: 'days (older deliveries skip the check-in)', checkin: true },
]

const KEY_LABELS: Record<string, string> = {
  order_label_hours: 'Label hours', order_pickup_hours: 'Pickup hours', order_scan_gap_hours: 'Scan gap hours',
  order_delivery_days_peninsula: 'Delivery days (Peninsula)', order_delivery_days_east: 'Delivery days (East)',
  order_checkin_days: 'Check-in days', order_checkin_window_days: 'Check-in window days', dispatch_batches: 'Dispatch batches', order_tracker_emails: 'Team emails',
  order_checkin_enabled: 'Check-in (CS build)', order_chase_whatsapp: 'Flexship WhatsApp',
}

function TargetsDialog({ data, onClose, onSaved }: { data: Data; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(TARGET_FIELDS.map((f) => [f.key, String(data.targets[f.key])])),
    dispatchBatches: data.targets.dispatchBatches.join(', '),
    emails: data.emails,
    chaseWhatsapp: data.chase_whatsapp,
  }))
  const [checkin, setCheckin] = useState(data.targets.checkinEnabled)
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const payload: Record<string, unknown> = { dispatchBatches: form.dispatchBatches, emails: form.emails, chaseWhatsapp: form.chaseWhatsapp, checkinEnabled: checkin }
    for (const f of TARGET_FIELDS) payload[f.key] = Number(form[f.key])
    const res = await fetch('/api/admin/orders/targets', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    const body = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(body.error ?? 'Could not save'); return }
    toast.success(body.changed ? `Saved ${body.changed} change${body.changed === 1 ? '' : 's'}` : 'No changes')
    onSaved()
  }
  return (
    <Modal label="Targets" className="max-w-lg p-5 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onBackdrop={onClose}>
      <div className="flex items-start justify-between gap-3 mb-1">
        <h2 className="text-lg font-bold text-[#0A0A0A]">Targets</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="p-2 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <p className="text-sm text-gray-500 mb-4">Used for due times, late flags and cases. Every change is logged.</p>
      <div className="space-y-3">
        {TARGET_FIELDS.filter((f) => !f.checkin).map((f) => (
          <div key={f.key}>
            <label htmlFor={`t-${f.key}`} className="block text-sm font-medium text-gray-700">{f.label}</label>
            <div className="flex items-center gap-2 mt-1">
              <input id={`t-${f.key}`} type="number" inputMode="numeric" min={1} value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} className={cn(input, 'w-24 shrink-0')} />
              <span className="text-sm text-gray-500">{f.unit}</span>
            </div>
          </div>
        ))}
        <div className="rounded-lg border border-gray-200 p-3">
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
            <input type="checkbox" checked={checkin} onChange={(e) => setCheckin(e.target.checked)} data-testid="t-checkin-enabled" />
            Check-in (for the CS build, {checkin ? 'on' : 'off'})
          </label>
          <p className="text-xs text-gray-500 mt-1">Off: a delivered order is done, with no check-in stage, case or line.</p>
          {checkin && TARGET_FIELDS.filter((f) => f.checkin).map((f) => (
            <div key={f.key} className="mt-3">
              <label htmlFor={`t-${f.key}`} className="block text-sm font-medium text-gray-700">{f.label}</label>
              <div className="flex items-center gap-2 mt-1">
                <input id={`t-${f.key}`} type="number" inputMode="numeric" min={1} value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} className={cn(input, 'w-24 shrink-0')} />
                <span className="text-sm text-gray-500">{f.unit}</span>
              </div>
            </div>
          ))}
        </div>
        <div>
          <label htmlFor="t-chase-wa" className="block text-sm font-medium text-gray-700">Flexship WhatsApp number (for chases)</label>
          <input id="t-chase-wa" value={form.chaseWhatsapp} onChange={(e) => setForm({ ...form, chaseWhatsapp: e.target.value })} className={cn(input, 'mt-1')} placeholder="+60 11-3255 9998" inputMode="tel" />
        </div>
        <div>
          <label htmlFor="t-batches" className="block text-sm font-medium text-gray-700">J&T collection times (MYT, never Sunday)</label>
          <input id="t-batches" value={form.dispatchBatches} onChange={(e) => setForm({ ...form, dispatchBatches: e.target.value })} className={cn(input, 'mt-1')} placeholder="14:00, 18:00" />
        </div>
        <div>
          <label htmlFor="t-emails" className="block text-sm font-medium text-gray-700">Team emails for the 9am digest and Monday report</label>
          <textarea id="t-emails" rows={2} value={form.emails} onChange={(e) => setForm({ ...form, emails: e.target.value })} className={cn(input, 'mt-1')} placeholder="ops@example.com, boss@example.com" />
        </div>
      </div>
      {data.targets_log.length > 0 && (
        <div className="mt-5">
          <h3 className="text-sm font-semibold text-gray-700 mb-1">Change log</h3>
          <ul className="text-xs text-gray-600 space-y-1 max-h-40 overflow-y-auto" data-testid="targets-log">
            {data.targets_log.map((l, i) => (
              <li key={i} className="break-words">
                {fmtDayTime(l.changed_at)} · {l.changed_by_name ?? 'Someone'}: {KEY_LABELS[l.key] ?? l.key} {l.old_value ?? '–'} → {l.new_value || '(empty)'}
              </li>
            ))}
          </ul>
        </div>
      )}
      <StickyActionBar className="flex gap-2 justify-end mt-5">
        <button type="button" onClick={onClose} className={btnLight}>Cancel</button>
        <button type="button" onClick={save} disabled={saving} className={btnDark} data-testid="targets-save">
          {saving && <Loader2 size={16} className="animate-spin" />} Save targets
        </button>
      </StickyActionBar>
    </Modal>
  )
}

// ── Flexship test dialog ───────────────────────────────────────────────────────────────────────

function FlexshipTestDialog({ onClose }: { onClose: () => void }) {
  const [steps, setSteps] = useState<{ step: string; ok: boolean; detail: string }[] | null>(null)
  const [running, setRunning] = useState(true)
  useEffect(() => {
    let alive = true
    fetch('/api/admin/orders/flexship-test', { method: 'POST' })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}))
        if (!alive) return
        if (!r.ok) setSteps([{ step: 'Test', ok: false, detail: body.error ?? `HTTP ${r.status}` }])
        else setSteps(body.steps ?? [])
      })
      .catch(() => alive && setSteps([{ step: 'Test', ok: false, detail: 'Network error' }]))
      .finally(() => alive && setRunning(false))
    return () => { alive = false }
  }, [])
  return (
    <Modal label="Test Flexship connection" className="max-w-lg p-5" onBackdrop={running ? undefined : onClose}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <h2 className="text-lg font-bold text-[#0A0A0A]">Test Flexship connection</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="p-2 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <p className="text-sm text-gray-500 mb-3">Opens the Flexship session the runs use (signs in only if it has expired), reads one order list page, one error log and one tracking page, and keeps the session. Shows counts and columns only.</p>
      {running && <div className="flex items-center gap-2 text-sm text-gray-600"><Loader2 size={16} className="animate-spin" /> Testing…</div>}
      {steps && (
        <ul className="space-y-2" data-testid="flexship-test-steps">
          {steps.map((s, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              {s.ok ? <CheckCircle2 size={16} className="text-green-600 mt-0.5 shrink-0" /> : <AlertTriangle size={16} className="text-red-600 mt-0.5 shrink-0" />}
              <span className="min-w-0 break-words"><strong>{s.step}:</strong> {s.detail}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end mt-4">
        <button type="button" onClick={onClose} className={btnLight} disabled={running}>Close</button>
      </div>
    </Modal>
  )
}

// ── Page ─────────────────────────────────────────────────────────────────────────────────────

export function OrdersDashboard() {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [filters, setFilters] = useState({ stage: '', late: false, region: '', from: '', to: '', q: '' })
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [dialog, setDialog] = useState<null | { kind: 'targets' } | { kind: 'flexship' } | { kind: 'case'; action: 'acknowledge' | 'resolve'; id: string; caseNo: string }>(null)

  const qs = useMemo(() => {
    const p = new URLSearchParams()
    if (filters.stage) p.set('stage', filters.stage)
    if (filters.late) p.set('late', '1')
    if (filters.region) p.set('region', filters.region)
    if (filters.from) p.set('from', filters.from)
    if (filters.to) p.set('to', filters.to)
    if (filters.q) p.set('q', filters.q)
    if (page) p.set('page', String(page))
    return p.toString()
  }, [filters, page])

  // Only the newest request may update the screen: a slow older answer (e.g. the unfiltered
  // list) must never overwrite a newer filtered one.
  const latest = useRef(0)
  const [loadedQs, setLoadedQs] = useState<string | null>(null)
  const load = useCallback(async () => {
    const seq = ++latest.current
    setError(null)
    const res = await fetch(`/api/admin/orders${qs ? `?${qs}` : ''}`, { cache: 'no-store' })
    const body = await res.json().catch(() => null)
    if (seq !== latest.current) return
    if (!res.ok || !body) setError(body?.error ?? `Could not load orders (HTTP ${res.status})`)
    else { setData(body); setLoadedQs(qs) }
    setLoading(false)
  }, [qs])

  useEffect(() => { load() }, [load])

  async function refreshNow() {
    setRefreshing(true)
    const res = await fetch('/api/admin/orders/refresh', { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    setRefreshing(false)
    if (!res.ok) toast.error(body.error ?? 'Refresh failed')
    else {
      const s = body.summary
      const parts = [`${s.shopify.tracked} from Shopify`]
      if (s.flexship.connected) {
        parts.push(s.flexship.outOfTime
          ? `${s.flexship.ordersRead} of ${s.flexship.due ?? '?'} read from Flexship (out of time, the next run reads on)`
          : `${s.flexship.ordersRead} read from Flexship`)
      }
      parts.push(s.recompute.casesHeld && s.flexship.connected
        ? 'cases on hold until Flexship reads work'
        : `${s.recompute.casesOpened} case(s) opened, ${s.recompute.casesAutoResolved} closed`)
      if (s.shopify.error) toast.error(`Shopify: ${s.shopify.error}`)
      else if (s.recompute.error) toast.error(`Update failed: ${s.recompute.error}`)
      else toast.success(`Refreshed: ${parts.join(' · ')}`)
    }
    load()
  }

  const activeFilters = [filters.stage, filters.late, filters.region, filters.from, filters.to].filter(Boolean).length
  const m = data?.metrics
  const fx = data?.flexship

  return (
    <div className="space-y-5 max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[#0A0A0A]">Orders</h1>
          <p className="text-sm text-gray-500">Paid web orders, checkout to delivery.{data?.last_sync?.at ? ` Last update ${fmtDayTime(data.last_sync.at)}.` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={refreshNow} disabled={refreshing} className={btnDark} data-testid="refresh-now">
            <RefreshCw size={16} className={cn(refreshing && 'animate-spin')} /> {refreshing ? 'Refreshing…' : 'Refresh now'}
          </button>
          <button type="button" onClick={() => setDialog({ kind: 'targets' })} disabled={!data} className={btnLight} data-testid="open-targets">
            <SlidersHorizontal size={16} /> Targets
          </button>
          {data?.role === 'super_admin' && (
            <button type="button" onClick={() => setDialog({ kind: 'flexship' })} className={btnLight} data-testid="flexship-test">
              <PlugZap size={16} /> Test Flexship connection
            </button>
          )}
        </div>
      </div>

      {fx && !fx.configured && (
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700" data-testid="flexship-banner">
          <strong>Flexship not connected.</strong> Shopify orders are tracked; Flexship and J&T steps, and the cases that need them, start once FLEXSHIP_USERNAME and FLEXSHIP_PASSWORD are set in Vercel.
        </div>
      )}
      {fx?.configured && fx.last_read && fx.last_read.ok === false && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 break-words" data-testid="flexship-banner">
          <AlertTriangle size={16} className="inline -mt-0.5 mr-1" />
          Flexship read failed at {fmtDayTime(fx.last_read.at ?? data!.now)}: {fx.last_read.error ?? 'unknown reason'}. Showing the last good data.
        </div>
      )}
      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

      {/* Numbers, last 14 days */}
      <section aria-label="Last 14 days">
        <h2 className="text-sm font-semibold text-gray-500 mb-2">Last 14 days</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 sm:gap-3">
          <Tile testId="kpi-shipped" label="Shipped on time" value={pct(m?.shippedOnTimePct ?? null)} sub={m ? `of ${m.shippedCounted} orders` : undefined} />
          <Tile testId="kpi-to-label" label="Order → label" value={dur(m?.avgOrderToLabelMs ?? null)} sub="average" />
          <Tile testId="kpi-delivered" label="Delivered on time" value={pct(m?.deliveredOnTimePct ?? null)} sub={m ? `of ${m.deliveredCounted} orders` : undefined} />
          <Tile testId="kpi-to-delivered" label="Order → delivered" value={dur(m?.avgOrderToDeliveredMs ?? null)} sub="average" />
          <Tile testId="kpi-open-cases" label="Open cases" value={m ? String(m.openCases) : '–'} />
        </div>
      </section>

      {/* Needs action */}
      <section aria-label="Needs action" className="space-y-2">
        <h2 className="text-lg font-bold text-[#0A0A0A]">Needs action {data && <span className="text-gray-400 font-normal">({data.needs_action.length})</span>}</h2>
        {!!data?.stuck_on_stock?.length && (
          <p className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2" data-testid="stuck-on-stock">
            <span className="font-semibold">Stuck on stock:</span>{' '}
            {data.stuck_on_stock.map((r, i) => (
              <span key={r.sku}>{i > 0 && ', '}{r.sku} {r.orders}{i === 0 ? ` order${r.orders === 1 ? '' : 's'}` : ''}{r.oldest && <span className="text-amber-700"> (oldest {fmtDay(r.oldest)})</span>}</span>
            ))}
          </p>
        )}
        {loading ? (
          <div className="bg-white rounded-xl shadow-sm p-4 animate-pulse h-16" />
        ) : !data?.needs_action.length ? (
          <div className="bg-white rounded-xl shadow-sm p-4 text-sm text-gray-500" data-testid="needs-empty">Nothing needs action.</div>
        ) : (
          <ul className="space-y-2" data-testid="needs-list">
            {data.needs_action.map((c) => (
              <li key={c.id} className={cn('bg-white rounded-xl shadow-sm p-3 sm:p-4 border-l-4', c.promised_overdue ? 'border-red-600' : c.status === 'open' ? 'border-[#FFD700]' : 'border-gray-200')} data-testid="needs-item">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={orderHref(c.order_name)} className="font-semibold text-[#0A0A0A] underline-offset-2 hover:underline">{c.order_name ?? c.case_no}</Link>
                      <span className="text-sm text-gray-700">{c.type_label}</span>
                      <span className="text-xs text-gray-400">{c.case_no}</span>
                      {c.status === 'acknowledged' && <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">Acknowledged</span>}
                    </div>
                    <p className="text-sm text-gray-600 mt-1 break-words">{c.summary}</p>
                    <p className="text-xs mt-1">
                      {c.late_ms > 0
                        ? <span className="text-red-700 font-medium">{fmtDuration(c.late_ms)} late</span>
                        : <span className="text-gray-500">Open {fmtDuration(new Date(data.now).getTime() - new Date(c.opened_at).getTime())}</span>}
                      {c.promised_update_at && (
                        <span className={cn('ml-2', c.promised_overdue ? 'text-red-700 font-semibold' : 'text-gray-500')}>
                          Update promised by {fmtDayTime(c.promised_update_at)}{c.promised_overdue ? ' (overdue)' : ''}
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    {c.status === 'open' && (
                      <button type="button" className={btnLight} onClick={() => setDialog({ kind: 'case', action: 'acknowledge', id: c.id, caseNo: c.case_no })} data-testid="ack-case">Acknowledge</button>
                    )}
                    <button type="button" className={btnDark} onClick={() => setDialog({ kind: 'case', action: 'resolve', id: c.id, caseNo: c.case_no })} data-testid="resolve-case">Resolve</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Chase Flexship */}
      <FlexshipChase reloadKey={data?.last_sync?.at ?? ''} />

      {/* All orders */}
      <section aria-label="All orders" className="space-y-3">
        <h2 className="text-lg font-bold text-[#0A0A0A]">All orders {data && <span className="text-gray-400 font-normal">({data.total})</span>}</h2>
        <form
          className="flex gap-2"
          onSubmit={(e) => { e.preventDefault(); setPage(0); setFilters({ ...filters, q: search.trim() }) }}
          role="search"
        >
          <div className="relative flex-1 min-w-0">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input aria-label="Search orders" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Order no, phone or email" className={cn(input, 'pl-9')} data-testid="order-search" />
          </div>
          <button type="submit" className={btnDark} data-testid="order-search-go">Search</button>
          {filters.q && <button type="button" className={btnLight} onClick={() => { setSearch(''); setPage(0); setFilters({ ...filters, q: '' }) }}>Clear</button>}
        </form>
        <FiltersToggle active={activeFilters} className="flex flex-wrap items-end gap-2 lg:gap-3">
          <label className="text-sm text-gray-600 w-full sm:w-auto">Stage
            <select aria-label="Stage" value={filters.stage} onChange={(e) => { setPage(0); setFilters({ ...filters, stage: e.target.value }) }} className={cn(input, 'mt-1 sm:w-44')} data-testid="filter-stage">
              <option value="">All stages</option>
              {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
            </select>
          </label>
          <label className="text-sm text-gray-600 w-full sm:w-auto">Region
            <select aria-label="Region" value={filters.region} onChange={(e) => { setPage(0); setFilters({ ...filters, region: e.target.value }) }} className={cn(input, 'mt-1 sm:w-40')} data-testid="filter-region">
              <option value="">All regions</option>
              <option value="peninsula">Peninsula</option>
              <option value="east">East Malaysia</option>
            </select>
          </label>
          <label className="text-sm text-gray-600 w-[calc(50%-0.25rem)] sm:w-auto">Paid from
            <input type="date" aria-label="Paid from" value={filters.from} onChange={(e) => { setPage(0); setFilters({ ...filters, from: e.target.value }) }} className={cn(input, 'mt-1 sm:w-40')} data-testid="filter-from" />
          </label>
          <label className="text-sm text-gray-600 w-[calc(50%-0.25rem)] sm:w-auto">Paid to
            <input type="date" aria-label="Paid to" value={filters.to} onChange={(e) => { setPage(0); setFilters({ ...filters, to: e.target.value }) }} className={cn(input, 'mt-1 sm:w-40')} data-testid="filter-to" />
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-700 min-h-10 px-1">
            <input type="checkbox" checked={filters.late} onChange={(e) => { setPage(0); setFilters({ ...filters, late: e.target.checked }) }} className="w-5 h-5 accent-black" data-testid="filter-late" />
            Late only
          </label>
          {activeFilters > 0 && (
            <button type="button" className={btnLight} onClick={() => { setPage(0); setFilters({ stage: '', late: false, region: '', from: '', to: '', q: filters.q }) }} data-testid="filter-clear">Clear filters</button>
          )}
        </FiltersToggle>

        {data && (
          <div data-testid="orders-list" data-ready={loadedQs === qs ? '1' : '0'}>
          <ResponsiveTable
            cards={
              <MobileCardList>
                {data.orders.length === 0 && <div className="bg-white rounded-xl shadow-sm p-4 text-sm text-gray-500">No orders match.</div>}
                {data.orders.map((o) => (
                  <Link key={o.order_name} href={orderHref(o.order_name)} className="block" data-testid="order-card">
                    <MobileCard
                      title={<span>{o.order_name}{o.is_test && <span className="ml-1 text-xs text-gray-400">(test)</span>}</span>}
                      subtitle={o.paid_at ? `Paid ${fmtDayTime(o.paid_at)}` : undefined}
                      badge={<StagePill stage={o.stage} label={o.stage_label} />}
                      fields={[
                        { label: 'Due', value: o.late_ms > 0 ? <span className="text-red-700 font-medium">{fmtDuration(o.late_ms)} late</span> : o.due_at ? fmtDayTime(o.due_at) : '–' },
                        { label: 'Region', value: o.region === 'east' ? 'East' : o.region === 'peninsula' ? 'Peninsula' : '–' },
                        { label: 'Customer', value: o.customer_name ?? '–' },
                        { label: 'Cases', value: o.open_cases ? <span className="text-red-700 font-medium">{o.open_cases} open</span> : '–' },
                      ]}
                    />
                  </Link>
                ))}
              </MobileCardList>
            }
          >
            <table className="w-full text-sm bg-white rounded-xl shadow-sm overflow-hidden" data-testid="orders-table">
              <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-3 py-2">Order</th><th className="px-3 py-2">Paid</th><th className="px-3 py-2">Stage</th>
                  <th className="px-3 py-2">Due</th><th className="px-3 py-2">Region</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Cases</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-500">No orders match.</td></tr>}
                {data.orders.map((o) => (
                  <tr key={o.order_name} className="border-t border-gray-100 hover:bg-gray-50">
                    <td className="px-3 py-2 font-semibold"><Link href={orderHref(o.order_name)} className="hover:underline">{o.order_name}</Link>{o.is_test && <span className="ml-1 text-xs text-gray-400">(test)</span>}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{o.paid_at ? fmtDayTime(o.paid_at) : '–'}</td>
                    <td className="px-3 py-2"><StagePill stage={o.stage} label={o.stage_label} /></td>
                    <td className="px-3 py-2 whitespace-nowrap">{o.late_ms > 0 ? <span className="text-red-700 font-medium">{fmtDuration(o.late_ms)} late</span> : o.due_at ? fmtDayTime(o.due_at) : '–'}</td>
                    <td className="px-3 py-2">{o.region === 'east' ? 'East' : o.region === 'peninsula' ? 'Peninsula' : '–'}</td>
                    <td className="px-3 py-2 max-w-[14rem] truncate">{o.customer_name ?? '–'}</td>
                    <td className="px-3 py-2">{o.open_cases ? <span className="text-red-700 font-medium">{o.open_cases} open</span> : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
          </div>
        )}
        {data && data.total > data.page_size && (
          <div className="flex items-center justify-between gap-2">
            <button type="button" className={btnLight} disabled={page === 0} onClick={() => setPage(page - 1)} data-testid="page-prev">Previous</button>
            <span className="text-sm text-gray-500">Page {page + 1} of {Math.ceil(data.total / data.page_size)}</span>
            <button type="button" className={btnLight} disabled={(page + 1) * data.page_size >= data.total} onClick={() => setPage(page + 1)} data-testid="page-next">Next</button>
          </div>
        )}
      </section>

      {dialog?.kind === 'targets' && data && <TargetsDialog data={data} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load() }} />}
      {dialog?.kind === 'flexship' && <FlexshipTestDialog onClose={() => { setDialog(null); load() }} />}
      {dialog?.kind === 'case' && (
        <CaseActionDialog caseId={dialog.id} caseNo={dialog.caseNo} action={dialog.action} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load() }} />
      )}
    </div>
  )
}
