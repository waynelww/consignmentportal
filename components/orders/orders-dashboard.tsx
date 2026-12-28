'use client'

// /admin/orders — order tracker (admin + ops), for the CS / office team to look up an order and
// see what needs chasing. Phone-first: cards below md, a table above. Reads /api/admin/orders;
// actions: Refresh, Stats, the ⚙ menu (Targets; Test Flexship connection for super_admin) and
// Message Flexship. Problems are marked handled / seen on the order page. Nothing here writes to
// Shopify, Flexship or a customer. Labels say "problem" and "status"; the code keeps "case" and
// "stage".

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { AlertTriangle, BarChart3, CheckCircle2, ChevronDown, ChevronRight, Loader2, MessageCircle, PlugZap, RefreshCw, Search, Settings, SlidersHorizontal, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MobileCard, MobileCardList, Modal, ResponsiveTable, StickyActionBar } from '@/components/shared/mobile'
import { fmtDay, fmtDayTime, fmtDuration, fmtTime } from '@/lib/orders/time'
import { CHANNEL_LABELS, type Channel, type Targets } from '@/lib/orders/types'
import { FlexshipChaseDialog, readyChaseOrders, useChaseView } from './flexship-chase'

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
  customer_name: string | null
  channel?: string
}

interface OrderItem {
  order_name: string
  channel?: string
  marketplace_order_id?: string | null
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
  last_update_at: string | null
}

type Show = '' | 'not_shipped' | 'on_the_way' | 'active' | 'delivered' | 'needs_action'

interface Data {
  now: string
  role: 'super_admin' | 'ops_manager'
  metrics: Metrics
  needs_action: NeedsItem[]
  orders: OrderItem[]
  total: number
  page: number
  page_size: number
  counts: { needs_action: number; active: number; delivered: number; delivered_window: '14d' | 'range' }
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

/** Small sales-channel tag: Web (Shopify) / TikTok / Shopee. */
export function ChannelTag({ channel, className }: { channel: string | null | undefined; className?: string }) {
  const c = channel === 'tiktok' || channel === 'shopee' ? channel : 'web'
  const tone = c === 'tiktok' ? 'bg-gray-900 text-white' : c === 'shopee' ? 'bg-orange-50 text-orange-700 border border-orange-200' : 'bg-gray-100 text-gray-600'
  return (
    <span className={cn('inline-block px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', tone, className)} data-testid="channel-tag" data-channel={c}>
      {CHANNEL_LABELS[c]}
    </span>
  )
}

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
    <div className="bg-gray-50 rounded-xl p-3 sm:p-4 min-w-0" data-testid={testId}>
      <div className="text-[11px] uppercase tracking-wide text-gray-400">{label}</div>
      <div className="text-xl sm:text-2xl font-bold text-[#0A0A0A] mt-0.5">{value}</div>
      {sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}
    </div>
  )
}

const pct = (n: number | null) => (n === null ? '–' : `${n}%`)
const dur = (ms: number | null) => (ms === null ? '–' : fmtDuration(ms))
const btn = 'inline-flex items-center justify-center gap-2 min-h-11! px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50'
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
  const title = action === 'acknowledge' ? `Mark ${caseNo} as seen` : action === 'resolve' ? `Mark ${caseNo} as handled` : `Add a note to ${caseNo}`
  async function submit() {
    if (needsNote && !note.trim()) { toast.error('Add a short note'); return }
    setSaving(true)
    const res = await fetch(`/api/admin/orders/cases/${caseId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, note }),
    })
    const body = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(body.error ?? 'Could not save'); return }
    toast.success(action === 'acknowledge' ? `${caseNo} marked as seen` : action === 'resolve' ? `${caseNo} marked as handled` : 'Note added')
    onDone()
  }
  return (
    <Modal label={title} className="max-w-md p-5" onBackdrop={onClose}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <h2 className="text-lg font-bold text-[#0A0A0A]">{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="inline-flex items-center justify-center min-h-11! min-w-11 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <label className="block text-sm text-gray-600 mb-1" htmlFor="case-note">{needsNote ? 'Short note (required)' : 'Note (optional)'}</label>
      <textarea id="case-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} className={input} placeholder={action === 'resolve' ? 'What was done' : ''} />
      {action === 'resolve' && <p className="text-xs text-gray-500 mt-1">The problem closes and leaves Needs action.</p>}
      <StickyActionBar className="flex gap-2 justify-end mt-4">
        <button type="button" onClick={onClose} className={btnLight}>Cancel</button>
        <button type="button" onClick={submit} disabled={saving} className={btnDark} data-testid="case-action-save">
          {saving && <Loader2 size={16} className="animate-spin" />}
          {action === 'acknowledge' ? 'Mark as seen' : action === 'resolve' ? 'Mark as handled' : 'Add note'}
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
        <button type="button" aria-label="Close" onClick={onClose} className="inline-flex items-center justify-center min-h-11! min-w-11 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <p className="text-sm text-gray-500 mb-4">Used for due times, late flags and problems. Every change is logged.</p>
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
          <p className="text-xs text-gray-500 mt-1">Off: a delivered order is done, with no check-in status, problem or line.</p>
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

const NOT_CONNECTED = 'Flexship not connected. Shopify orders are tracked; Flexship and courier steps, and the problems that need them, start once FLEXSHIP_USERNAME and FLEXSHIP_PASSWORD are set in Vercel.'

// ── Stats dialog (the last-14-day numbers) ─────────────────────────────────────────────────────

function StatsDialog({ m, onClose }: { m: Metrics; onClose: () => void }) {
  return (
    <Modal label="Stats, last 14 days" className="max-w-lg p-5" onBackdrop={onClose}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <h2 className="text-lg font-bold text-[#0A0A0A]">Last 14 days</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="inline-flex items-center justify-center min-h-11! min-w-11 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:gap-3" data-testid="stats-dialog">
        <Tile testId="kpi-shipped" label="Shipped on time" value={pct(m.shippedOnTimePct)} sub={`of ${m.shippedCounted} orders`} />
        <Tile testId="kpi-to-label" label="Order → label" value={dur(m.avgOrderToLabelMs)} sub="average" />
        <Tile testId="kpi-delivered" label="Delivered on time" value={pct(m.deliveredOnTimePct)} sub={`of ${m.deliveredCounted} orders`} />
        <Tile testId="kpi-to-delivered" label="Order → delivered" value={dur(m.avgOrderToDeliveredMs)} sub="average" />
        <Tile testId="kpi-open-cases" label="Open problems" value={String(m.openCases)} />
      </div>
    </Modal>
  )
}

// ── Flexship test dialog ───────────────────────────────────────────────────────────────────────

function FlexshipTestDialog({ onClose, notConnected }: { onClose: () => void; notConnected: boolean }) {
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
        <button type="button" aria-label="Close" onClick={onClose} className="inline-flex items-center justify-center min-h-11! min-w-11 -m-2 text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      {notConnected && <p className="text-sm text-gray-700 mb-3" data-testid="flexship-not-connected-test">{NOT_CONNECTED}</p>}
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

/** "Flexship" / "Courier" / "Us": who to chase, from the problem's "· Chase: …" (by type if absent). */
function whoToChase(summary: string, type: string): 'Flexship' | 'Courier' | 'Us' {
  if (type === 'missed_ship_by') return 'Flexship'
  const m = summary.match(/ · Chase: (Flexship|Courier|Office)\b/)
  if (m) return m[1] === 'Office' ? 'Us' : (m[1] as 'Flexship' | 'Courier')
  return ['not_picked_up', 'stuck', 'problem_scan', 'late_delivery'].includes(type) ? 'Courier' : 'Flexship'
}
/** The problem in one plain line: its text without the "· Stuck at: … · Chase: …" tail. */
const plainLine = (summary: string) => summary.split(' · Stuck at: ')[0]

interface NeedsRow { key: string; order_name: string | null; customer_name: string | null; items: NeedsItem[] }

function groupByOrder(items: NeedsItem[]): NeedsRow[] {
  const rows = new Map<string, NeedsRow>()
  for (const c of items) {
    const key = c.order_name ?? c.case_no
    const r = rows.get(key) ?? { key, order_name: c.order_name, customer_name: c.customer_name, items: [] }
    // A missed platform ship-by leads its order's line: it names the TikTok / Shopee deadline (the
    // label-late case of the same order falls due at that same moment).
    if (c.type === 'missed_ship_by') r.items.unshift(c)
    else r.items.push(c)
    rows.set(key, r)
  }
  return [...rows.values()]
}

const CHANNEL_CHIPS: { channel: '' | Channel; label: string }[] = [
  { channel: '', label: 'All' }, { channel: 'web', label: 'Web' }, { channel: 'tiktok', label: 'TikTok' }, { channel: 'shopee', label: 'Shopee' },
]

const CHIPS: { show: Show; label: string }[] = [
  { show: '', label: 'All' }, { show: 'not_shipped', label: 'Not shipped' }, { show: 'on_the_way', label: 'On the way' },
  { show: 'delivered', label: 'Delivered' }, { show: 'needs_action', label: 'Needs action' },
]

function SettingsMenu({ data, onTargets, onTest }: { data: Data | null; onTargets: () => void; onTest: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close) }
  }, [open])
  const fx = data?.flexship
  const item = 'flex w-full items-center gap-2 min-h-11! px-3 text-left text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50'
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-label="Settings" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={cn(btnLight, 'min-w-11 px-2.5')} data-testid="settings-menu">
        <Settings size={18} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-gray-200 bg-white py-1 shadow-lg" data-testid="settings-menu-list">
          <button type="button" role="menuitem" className={item} disabled={!data} onClick={() => { setOpen(false); onTargets() }} data-testid="open-targets">
            <SlidersHorizontal size={16} /> Targets
          </button>
          {data?.role === 'super_admin' && (
            <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); onTest() }} data-testid="flexship-test">
              <PlugZap size={16} /> Test Flexship connection
            </button>
          )}
          {fx && !fx.configured && <p className="border-t border-gray-100 px-3 py-2 text-xs text-gray-600" data-testid="flexship-not-connected">{NOT_CONNECTED}</p>}
          {fx?.configured && fx.last_read && (
            <p className="border-t border-gray-100 px-3 py-2 text-xs text-gray-500 break-words" data-testid="flexship-last-read">
              Last Flexship read {fx.last_read.at ? fmtDayTime(fx.last_read.at) : '–'}: {fx.last_read.ok === false ? `failed (${fx.last_read.error ?? 'unknown reason'})` : 'OK'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function Box({ label, count, sub, active, tone, onClick, testId }: { label: string; count: number | null; sub?: string; active: boolean; tone: 'red' | 'dark' | 'green'; onClick: () => void; testId: string }) {
  const num = tone === 'red' && count ? 'text-red-700' : tone === 'green' ? 'text-green-700' : 'text-[#0A0A0A]'
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn('min-h-11! min-w-0 rounded-xl bg-white p-3 sm:p-4 text-left shadow-sm border-2 transition-colors', active ? 'border-[#0A0A0A]' : 'border-transparent hover:border-gray-200')}
      data-testid={testId}
    >
      <div className={cn('text-2xl sm:text-3xl font-bold', num)} data-testid={`${testId}-count`}>{count ?? '–'}</div>
      <div className="text-sm font-medium text-gray-700 leading-tight">{label}</div>
      {sub && <div className="text-[11px] text-gray-400 leading-tight mt-0.5">{sub}</div>}
    </button>
  )
}

function StatusCell({ o }: { o: OrderItem }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <StagePill stage={o.stage} label={o.stage_label} />
      {o.open_cases > 0 && <span className="text-xs font-medium text-red-700">{o.open_cases === 1 ? '1 problem' : `${o.open_cases} problems`}</span>}
      {o.late_ms > 0 && <span className="text-xs font-medium text-red-700">{fmtDuration(o.late_ms)} late</span>}
    </span>
  )
}

export function OrdersDashboard() {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [filters, setFilters] = useState<{ show: Show; channel: '' | Channel; late: boolean; region: string; from: string; to: string; q: string }>({ show: '', channel: '', late: false, region: '', from: '', to: '', q: '' })
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [moreOpen, setMoreOpen] = useState(false)
  const [dialog, setDialog] = useState<null | 'targets' | 'flexship' | 'stats' | 'chase'>(null)

  const qs = useMemo(() => {
    const p = new URLSearchParams()
    if (filters.show) p.set('show', filters.show)
    if (filters.channel) p.set('channel', filters.channel)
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

  const chase = useChaseView(data?.last_sync?.at ?? '')
  const readyOrders = readyChaseOrders(chase.view)
  const chaseCount = chase.view?.groups.reduce((n, g) => n + g.orders.length, 0) ?? 0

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
        ? 'problems on hold until Flexship reads work'
        : `${s.recompute.casesOpened} new problem(s), ${s.recompute.casesAutoResolved} closed`)
      if (s.shopify.error) toast.error(`Shopify: ${s.shopify.error}`)
      else if (s.recompute.error) toast.error(`Update failed: ${s.recompute.error}`)
      else toast.success(`Refreshed: ${parts.join(' · ')}`)
    }
    load()
  }

  const setShow = (show: Show) => { setPage(0); setFilters((f) => ({ ...f, show: f.show === show ? '' : show })) }
  const moreActive = [filters.late, filters.region, filters.from, filters.to].filter(Boolean).length
  const fx = data?.flexship
  const needsRows = data ? groupByOrder(data.needs_action) : []
  const deliveredSub = data?.counts.delivered_window === 'range' ? 'paid in the dates set' : 'last 14 days'

  return (
    <div className="space-y-5 max-w-6xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[#0A0A0A]">Orders</h1>
          <p className="text-xs text-gray-400" data-testid="updated-at">{data?.last_sync?.at ? `Updated ${fmtDayTime(data.last_sync.at)}` : data ? 'Not updated yet' : '\u00a0'}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setDialog('stats')} disabled={!data} className={cn(btn, 'text-gray-600 hover:text-black px-2')} data-testid="open-stats">
            <BarChart3 size={16} /> Stats
          </button>
          <button type="button" onClick={refreshNow} disabled={refreshing} className={btnDark} data-testid="refresh-now">
            <RefreshCw size={16} className={cn(refreshing && 'animate-spin')} /> {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          <SettingsMenu data={data} onTargets={() => setDialog('targets')} onTest={() => setDialog('flexship')} />
        </div>
      </div>

      {fx?.configured && fx.last_read && fx.last_read.ok === false && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 break-words" data-testid="flexship-banner" title={fx.last_read.error ?? 'unknown reason'} data-reason={fx.last_read.error ?? 'unknown reason'}>
          <AlertTriangle size={16} className="inline -mt-0.5 mr-1" />
          Flexship couldn&apos;t be read at {fmtTime(fx.last_read.at ?? data!.now)} — showing the last good data
        </div>
      )}
      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

      {/* The three boxes */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3" role="group" aria-label="Show orders">
        <Box testId="box-needs" label="Needs action" count={data ? data.counts.needs_action : null} tone="red" active={filters.show === 'needs_action'} onClick={() => setShow('needs_action')} />
        <Box testId="box-active" label="On the way" count={data ? data.counts.active : null} tone="dark" active={filters.show === 'active'} onClick={() => setShow('active')} />
        <Box testId="box-delivered" label="Delivered" sub={deliveredSub} count={data ? data.counts.delivered : null} tone="green" active={filters.show === 'delivered'} onClick={() => setShow('delivered')} />
      </div>

      {/* Needs action: one row per order */}
      <section aria-label="Needs action" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-[#0A0A0A]">Needs action {data && <span className="text-gray-400 font-normal">({needsRows.length})</span>}</h2>
          {readyOrders.length > 0 ? (
            <button type="button" onClick={() => setDialog('chase')} className={btnDark} data-testid="chase-open">
              <MessageCircle size={16} /> Message Flexship ({readyOrders.length} order{readyOrders.length === 1 ? '' : 's'})
            </button>
          ) : chaseCount > 0 ? (
            <button type="button" onClick={() => setDialog('chase')} className={cn(btn, 'text-gray-500 hover:text-black px-2')} data-testid="chase-open">
              Waiting on Flexship ({chaseCount})
            </button>
          ) : null}
        </div>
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
        ) : !needsRows.length ? (
          <div className="bg-white rounded-xl shadow-sm p-4 text-sm text-gray-500" data-testid="needs-empty">Nothing needs action.</div>
        ) : (
          <ul className="bg-white rounded-xl shadow-sm divide-y divide-gray-100" data-testid="needs-list">
            {needsRows.map((r) => {
              const first = r.items[0]
              const late = Math.max(...r.items.map((c) => c.late_ms))
              const overdue = r.items.find((c) => c.promised_overdue)
              const seen = r.items.every((c) => c.status === 'acknowledged')
              const who = whoToChase(first.summary, first.type)
              return (
                <li key={r.key} data-testid="needs-item" data-cases={r.items.map((c) => c.case_no).join(' ')}>
                  <Link href={orderHref(r.order_name)} className="flex items-start gap-3 min-h-11! px-3 py-3 sm:px-4 hover:bg-gray-50">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-[#0A0A0A]">{r.order_name ?? first.case_no}</span>
                        <ChannelTag channel={first.channel} />
                        {r.customer_name && <span className="text-sm text-gray-600 truncate max-w-[12rem]">{r.customer_name}</span>}
                        <span className={cn('text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600')} data-testid="who-tag">{who}</span>
                        {seen && <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-50 text-gray-500" data-testid="seen-tag">Seen</span>}
                      </div>
                      <p className="text-sm text-gray-700 mt-0.5 break-words" data-testid="needs-line">
                        {plainLine(first.summary)}
                        {r.items.length > 1 && <span className="text-gray-500"> (+{r.items.length - 1} more problem{r.items.length > 2 ? 's' : ''})</span>}
                      </p>
                      {(late > 0 || overdue) && (
                        <p className="text-xs mt-0.5 text-red-700 font-medium">
                          {late > 0 && `${fmtDuration(late)} late`}
                          {overdue && `${late > 0 ? ' · ' : ''}update promised by ${fmtDayTime(overdue.promised_update_at!)} (overdue)`}
                        </p>
                      )}
                    </div>
                    <ChevronRight size={18} className="mt-1 shrink-0 text-gray-300" />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </section>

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
            <input aria-label="Search orders" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order no (web, TikTok, Shopee), name, phone or email" className={cn(input, 'pl-9 min-h-11!')} data-testid="order-search" />
          </div>
          <button type="submit" className={btnDark} data-testid="order-search-go">Search</button>
          {filters.q && <button type="button" className={btnLight} onClick={() => { setSearch(''); setPage(0); setFilters({ ...filters, q: '' }) }}>Clear</button>}
        </form>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Channel">
            {CHANNEL_CHIPS.map((c) => {
              const on = filters.channel === c.channel
              return (
                <button
                  key={c.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => { setPage(0); setFilters({ ...filters, channel: c.channel }) }}
                  className={cn('min-h-11! px-3 rounded-full border text-sm font-medium', on ? 'bg-[#0A0A0A] text-[#FFD700] border-[#0A0A0A]' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50')}
                  data-testid={`channel-chip-${c.channel || 'all'}`}
                >
                  {c.label}
                </button>
              )
            })}
          </div>
          <span className="hidden sm:inline-block h-6 w-px bg-gray-200" aria-hidden="true" />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Status">
            {CHIPS.map((c) => {
              const on = filters.show === c.show
              return (
                <button
                  key={c.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => { setPage(0); setFilters({ ...filters, show: c.show }) }}
                  className={cn('min-h-11! px-3 rounded-full border text-sm font-medium', on ? 'bg-[#0A0A0A] text-[#FFD700] border-[#0A0A0A]' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50')}
                  data-testid={`chip-${c.show || 'all'}`}
                >
                  {c.label}
                </button>
              )
            })}
          </div>
          <button type="button" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)} className={cn(btn, 'text-gray-600 hover:text-black px-2')} data-testid="more-filters">
            <SlidersHorizontal size={16} /> More filters
            {moreActive > 0 && <span className="px-1.5 py-0.5 rounded-full bg-[#0A0A0A] text-[#FFD700] text-[10px] font-bold">{moreActive}</span>}
            <ChevronDown size={14} className={cn('transition-transform', moreOpen && 'rotate-180')} />
          </button>
        </div>
        {filters.show === 'active' && <p className="text-xs text-gray-500" data-testid="show-note">On the way: paid, not delivered yet, no open problem.</p>}
        {filters.show === 'delivered' && <p className="text-xs text-gray-500" data-testid="show-note">Delivered: {deliveredSub}.</p>}
        {moreOpen && (
          <div className="flex flex-wrap items-end gap-2 lg:gap-3 rounded-xl bg-white p-3 shadow-sm" data-testid="more-filters-panel">
            <label className="text-sm text-gray-600 w-full sm:w-auto">Region
              <select aria-label="Region" value={filters.region} onChange={(e) => { setPage(0); setFilters({ ...filters, region: e.target.value }) }} className={cn(input, 'mt-1 min-h-11! sm:w-40')} data-testid="filter-region">
                <option value="">All regions</option>
                <option value="peninsula">Peninsula</option>
                <option value="east">East Malaysia</option>
              </select>
            </label>
            <label className="text-sm text-gray-600 w-[calc(50%-0.25rem)] sm:w-auto">Paid from
              <input type="date" aria-label="Paid from" value={filters.from} onChange={(e) => { setPage(0); setFilters({ ...filters, from: e.target.value }) }} className={cn(input, 'mt-1 min-h-11! sm:w-40')} data-testid="filter-from" />
            </label>
            <label className="text-sm text-gray-600 w-[calc(50%-0.25rem)] sm:w-auto">Paid to
              <input type="date" aria-label="Paid to" value={filters.to} onChange={(e) => { setPage(0); setFilters({ ...filters, to: e.target.value }) }} className={cn(input, 'mt-1 min-h-11! sm:w-40')} data-testid="filter-to" />
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700 min-h-11! px-1">
              <input type="checkbox" checked={filters.late} onChange={(e) => { setPage(0); setFilters({ ...filters, late: e.target.checked }) }} className="w-5 h-5 accent-black" data-testid="filter-late" />
              Late only
            </label>
            {moreActive > 0 && (
              <button type="button" className={btnLight} onClick={() => { setPage(0); setFilters({ ...filters, late: false, region: '', from: '', to: '' }) }} data-testid="filter-clear">Clear filters</button>
            )}
          </div>
        )}

        {data && (
          <div data-testid="orders-list" data-ready={loadedQs === qs ? '1' : '0'}>
          <ResponsiveTable
            cards={
              <MobileCardList>
                {data.orders.length === 0 && <div className="bg-white rounded-xl shadow-sm p-4 text-sm text-gray-500">No orders match.</div>}
                {data.orders.map((o) => (
                  <Link key={o.order_name} href={orderHref(o.order_name)} className="block min-h-11!" data-testid="order-card">
                    <MobileCard
                      title={<span className="inline-flex flex-wrap items-center gap-1.5">{o.order_name}<ChannelTag channel={o.channel} />{o.is_test && <span className="text-xs text-gray-400">(test)</span>}</span>}
                      subtitle={o.customer_name ?? undefined}
                      badge={<StagePill stage={o.stage} label={o.stage_label} />}
                      fields={[
                        { label: 'Last update', value: o.last_update_at ? fmtDayTime(o.last_update_at) : '–' },
                        { label: 'Status', value: o.open_cases || o.late_ms ? <span className="text-red-700 font-medium">{[o.open_cases ? (o.open_cases === 1 ? '1 problem' : `${o.open_cases} problems`) : '', o.late_ms ? `${fmtDuration(o.late_ms)} late` : ''].filter(Boolean).join(' · ')}</span> : 'OK' },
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
                  <th className="px-3 py-2">Order</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Last update</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.length === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-gray-500">No orders match.</td></tr>}
                {data.orders.map((o) => (
                  <tr key={o.order_name} className="border-t border-gray-100 hover:bg-gray-50">
                    <td className="px-3 py-2 font-semibold"><Link href={orderHref(o.order_name)} className="inline-flex items-center min-h-11! hover:underline">{o.order_name}</Link> <ChannelTag channel={o.channel} className="ml-1" />{o.is_test && <span className="ml-1 text-xs text-gray-400">(test)</span>}</td>
                    <td className="px-3 py-2 max-w-[16rem] truncate">{o.customer_name ?? '–'}</td>
                    <td className="px-3 py-2"><StatusCell o={o} /></td>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-600">{o.last_update_at ? fmtDayTime(o.last_update_at) : '–'}</td>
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

      {dialog === 'stats' && data && <StatsDialog m={data.metrics} onClose={() => setDialog(null)} />}
      {dialog === 'targets' && data && <TargetsDialog data={data} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load() }} />}
      {dialog === 'flexship' && <FlexshipTestDialog notConnected={!!fx && !fx.configured} onClose={() => { setDialog(null); load() }} />}
      {dialog === 'chase' && <FlexshipChaseDialog view={chase.view} error={chase.error} onClose={() => setDialog(null)} />}
    </div>
  )
}
