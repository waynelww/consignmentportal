'use client'

// Kiosks → PT pay (admin only: super_admin / ops_manager; every API call checks).
// The roster is per kiosk (the URL's kiosk). The pay week, payout list and history cover every
// kiosk at once (one payout per PT per week; each shift line is labelled with its kiosk).
// Roster, week (calculate / approve / reopen / CSV / write to sheet), payout list,
// history, PT details (bank masked to the last 4) and the one-time import from the sheet.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge, BTN_DARK, BTN_LINE, Card, CmNav, CsvLink, Empty, ErrorBanner, INPUT, TABLE_WRAP, TD, TH, cmFetch, fmtTime, rm, useCmData, KLink, kioskApi, useAdminKiosk } from './ui'
import { addDays, isDay, lastFinishedWeek, mytDay, weekLabel, weekStartOf } from '@/lib/cm/pt-pay'
import { SHIFT_LABEL, type PtShift } from '@/lib/cm/pt-pay-config'

// 44 px taps on phones (the unlayered .xcms-touch rule would otherwise win).
const TAP = 'min-h-11! sm:min-h-0!'
const B_DARK = cn(BTN_DARK, TAP)
const B_LINE = cn(BTN_LINE, TAP)
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayTitle = (d: string) => `${DOW[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`

const SUB = [
  { label: 'Roster', href: '/admin/central-market/pt-pay' },
  { label: 'Week', href: '/admin/central-market/pt-pay/week' },
  { label: 'Payout list', href: '/admin/central-market/pt-pay/payout' },
  { label: 'History', href: '/admin/central-market/pt-pay/history' },
  { label: 'PTs', href: '/admin/central-market/pt-pay/staff' },
]

function PtShell({ children }: { children: ReactNode }) {
  const path = usePathname()
  const sp = useSearchParams()
  const w = sp.get('w')
  const kiosk = useAdminKiosk()
  return (
    <div className="space-y-5">
      <CmNav />
      <nav className="flex gap-2 flex-wrap" aria-label="PT pay">
        {SUB.map((t) => {
          const href = kiosk.href(t.href)
          const active = t.href === SUB[0].href ? path === href : path.startsWith(href)
          const keepWeek = w && t.href !== '/admin/central-market/pt-pay/history' && t.href !== '/admin/central-market/pt-pay/staff'
          return (
            <Link key={t.href} href={keepWeek ? `${href}?w=${w}` : href} data-testid={`ptpay-tab-${t.label.toLowerCase().replace(/\s+/g, '-')}`}
              className={cn('px-3 py-1.5 rounded-full text-xs font-medium border inline-flex items-center', TAP,
                active ? 'border-[#0A0A0A] text-[#0A0A0A] bg-white' : 'border-gray-200 text-gray-500 hover:bg-gray-50')}>
              {t.label}
            </Link>
          )
        })}
      </nav>
      {children}
    </div>
  )
}

/** Week from ?w= (any day → its Thursday). Default: `fallback`. */
function useWeek(fallback: 'current' | 'last'): [string, (w: string) => void] {
  const sp = useSearchParams()
  const path = usePathname()
  const q = sp.get('w')
  const week = q && isDay(q) ? weekStartOf(q) : fallback === 'current' ? weekStartOf(mytDay(new Date())) : lastFinishedWeek(new Date())
  // Search-only router.replace() on the same page is a no-op in this Next version; the native
  // history API is synced into useSearchParams (see Next docs: linking-and-navigating).
  return [week, (w: string) => window.history.replaceState(null, '', `${path}?w=${weekStartOf(w)}`)]
}

function WeekPicker({ week, onChange }: { week: string; onChange: (w: string) => void }) {
  return (
    <div className="flex items-center gap-2 flex-wrap" data-testid="ptpay-week-picker">
      <button type="button" className={B_LINE} onClick={() => onChange(addDays(week, -7))} data-testid="ptpay-prev-week" aria-label="Previous week">← Prev</button>
      <span className="text-sm font-semibold text-gray-900 tabular-nums" data-testid="ptpay-week-label">{dayTitle(week)} – {dayTitle(addDays(week, 6))}</span>
      <button type="button" className={B_LINE} onClick={() => onChange(addDays(week, 7))} data-testid="ptpay-next-week" aria-label="Next week">Next →</button>
      <input type="date" aria-label="Pick a week" className={cn(INPUT, TAP)} value={week} data-testid="ptpay-week-date"
        onChange={(e) => { if (isDay(e.target.value)) onChange(e.target.value) }} />
    </div>
  )
}

// ── Roster ──────────────────────────────────────────────────────────────────
type RosterData = {
  week_start: string
  week_status: 'draft' | 'approved' | null
  days: { business_day: string; kind: 'weekday' | 'weekend'; source: 'shopify' | 'till' | 'none'; slots: { shift: PtShift; time: string; staff_id: string | null; note: string; suggestion: null | { staff_id: string; name: string; minutes: number; others: string[] } }[] }[]
  staff: { id: string; name: string; active: boolean }[]
}

export function RosterPage() {
  return <PtShell><RosterInner /></PtShell>
}
function RosterInner() {
  const kiosk = useAdminKiosk()
  const [week, setWeek] = useWeek('current')
  const { data, error, loading, reload } = useCmData<RosterData>(`/api/admin/cm/pt-pay/roster?week=${week}`)
  const [busy, setBusy] = useState<string | null>(null)

  async function save(day: string, shift: PtShift, staff_id: string | null, note: string) {
    const key = `${day}|${shift}`
    setBusy(key)
    try {
      await cmFetch('/api/admin/cm/pt-pay/roster', { method: 'PUT', body: JSON.stringify({ business_day: day, shift, staff_id, note }) })
      toast.success(`${dayTitle(day)} ${SHIFT_LABEL[shift].toLowerCase()} saved`)
      reload()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-lg font-semibold text-gray-900" data-testid="ptpay-roster-title">PT roster · {kiosk.name}</h1>
        <WeekPicker week={week} onChange={setWeek} />
      </div>
      <ErrorBanner message={error} />
      {data?.week_status === 'approved' && (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-sm px-4 py-3" data-testid="ptpay-roster-approved">
          This week&apos;s pay is approved. Roster changes do not change it until an admin reopens and recalculates the week.
        </div>
      )}
      {loading && !data ? <Empty>Loading…</Empty> : data && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {data.days.map((d) => (
            <section key={d.business_day} className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 space-y-3" data-testid={`ptpay-roster-day-${d.business_day}`}>
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-semibold text-gray-900">{dayTitle(d.business_day)}</h2>
                <span className="flex gap-1">
                  {d.source === 'none' && <Badge tone="neutral">Not open</Badge>}
                  {d.kind === 'weekend' && <Badge tone="neutral">Weekend</Badge>}
                </span>
              </div>
              {d.slots.map((s) => (
                <RosterCell key={s.shift} day={d.business_day} slot={s} staff={data.staff} busy={busy === `${d.business_day}|${s.shift}`} onSave={save} />
              ))}
            </section>
          ))}
        </div>
      )}
      <p className="text-xs text-gray-500">Each kiosk has its own roster. The pay week adds up every kiosk: one payout per PT.</p>
      <p className="text-xs text-gray-500">From the till switch, &quot;Suggested from till&quot; shows who was signed in on the XCMS till during the shift. It is only a suggestion: press Use to put that PT on the roster.</p>
      <p className="text-xs text-gray-500">Weekdays: morning 10am–4pm, evening 4pm–10pm. Weekends: morning 10am–5pm, evening 3pm–10pm (3–5pm sales split 50/50). Same PT on both shifts = full day (12 hours).</p>
    </div>
  )
}

function RosterCell({ day, slot, staff, busy, onSave }: {
  day: string; slot: RosterData['days'][number]['slots'][number]; staff: RosterData['staff']; busy: boolean
  onSave: (day: string, shift: PtShift, staff_id: string | null, note: string) => void
}) {
  const [note, setNote] = useState(slot.note)
  useEffect(() => setNote(slot.note), [slot.note])
  const id = `${day}-${slot.shift}`
  const options = staff.filter((s) => s.active || s.id === slot.staff_id)
  return (
    <div className="rounded-lg border border-gray-100 p-3 space-y-2">
      <label htmlFor={`pt-${id}`} className="block text-xs font-medium text-gray-600">{SHIFT_LABEL[slot.shift]} <span className="text-gray-400">{slot.time}</span></label>
      <select id={`pt-${id}`} data-testid={`ptpay-roster-${id}`} className={cn(INPUT, TAP, 'w-full')} disabled={busy} value={slot.staff_id ?? ''}
        onChange={(e) => onSave(day, slot.shift, e.target.value || null, note)}>
        <option value="">— Nobody —</option>
        {options.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inactive)'}</option>)}
      </select>
      {slot.suggestion && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-sky-50 border border-sky-100 px-2 py-1.5" data-testid={`ptpay-suggest-${id}`}>
          <p className="text-xs text-sky-900 min-w-0 break-words">
            Suggested from till: <b>{slot.suggestion.name}</b> <span className="text-sky-700">({slot.suggestion.minutes} min signed in{slot.suggestion.others.length ? `; also ${slot.suggestion.others.join(', ')}` : ''})</span>
          </p>
          {slot.suggestion.staff_id === slot.staff_id ? (
            <span className="text-xs text-emerald-700 shrink-0" data-testid={`ptpay-suggest-ok-${id}`}>Matches</span>
          ) : (
            <button type="button" className={cn(B_LINE, 'shrink-0 min-h-11!')} disabled={busy} data-testid={`ptpay-suggest-use-${id}`}
              onClick={() => onSave(day, slot.shift, slot.suggestion!.staff_id, note)}>Use</button>
          )}
        </div>
      )}
      <input aria-label={`Note ${SHIFT_LABEL[slot.shift]} ${dayTitle(day)}`} data-testid={`ptpay-roster-note-${id}`} className={cn(INPUT, TAP, 'w-full')} placeholder="Note (optional)"
        value={note} maxLength={200} disabled={busy} onChange={(e) => setNote(e.target.value)}
        onBlur={() => { if (note.trim() !== slot.note) onSave(day, slot.shift, slot.staff_id, note.trim()) }} />
    </div>
  )
}

// ── Week ────────────────────────────────────────────────────────────────────
type Line = { business_day: string; shift: PtShift; staff_id: string; staff_name: string; hours: number | null; sales: number; base_pay: number | null; commission: number; commission_tier: number; pay: number | null; full_day: boolean; note: string; kiosk_id?: string; kiosk?: string }
type WeekData = {
  week_start: string; week_end: string; label: string
  sales_sources: string
  week: null | {
    id: string; status: 'draft' | 'approved'; approved_at: string | null; approved_by: string | null; calculated_at: string | null; calculated_by: string | null
    sales_source_note: string; sales_fetched_at: string | null; hourly_hours: number; sheet_written_at: string | null; sheet_written_by: string | null
    sheet_summary: { label_row: number; rows: number; label: string } | null
  }
  lines: Line[]
  days: { business_day: string; kind: string; overlap_sales: number; outside_sales: number; kiosk_id?: string; kiosk?: string; slots: { shift: PtShift; start: number; end: number; sales: number; staff_id: string | null; staff_name: string | null; tier: number }[] }[]
  flags: { kind: string; text: string; business_day?: string; shift?: PtShift; sales?: number; staff_name?: string; kiosk?: string }[]
  kiosks: string[]
  per_pt: { staff_id: string; staff_name: string; shifts: number; hours: number; sales: number; commission: number; pay: number }[]
  total_pay: number; total_sales: number; total_commission: number; unassigned_sales: number
  events: { id: string; kind: string; actor: string; reason: string | null; at: string; total_pay: number | null }[]
  service_account: string | null
}
const EVENT_TEXT: Record<string, string> = { calculated: 'Calculated', cron_draft: 'Calculated by the Wednesday job (draft)', approved: 'Approved', reopened: 'Reopened', sheet_written: 'Written to sheet' }
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'am' : 'pm'}`

export function WeekPage() {
  return <PtShell><WeekInner /></PtShell>
}
function WeekInner() {
  const kiosk = useAdminKiosk()
  const [week, setWeek] = useWeek('last')
  const { data, error, loading, reload } = useCmData<WeekData>(`/api/admin/cm/pt-pay/weeks/${week}`)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmApprove, setConfirmApprove] = useState(false)
  const [reopening, setReopening] = useState(false)
  const [reason, setReason] = useState('')
  const [sheetMsg, setSheetMsg] = useState<{ ok: boolean; text: string; email?: string | null; warnings?: string[] } | null>(null)
  useEffect(() => { setConfirmApprove(false); setReopening(false); setReason(''); setSheetMsg(null) }, [week])

  const w = data?.week ?? null
  async function act(action: 'calculate' | 'approve' | 'reopen' | 'sheet', extra: Record<string, unknown> = {}) {
    setBusy(action)
    if (action === 'sheet') setSheetMsg(null)
    try {
      const res = await fetch(kioskApi(`/api/admin/cm/pt-pay/weeks/${week}`, kiosk.code), { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }) })
      const body = (await res.json().catch(() => ({}))) as { error?: string; client_email?: string | null; no_access?: boolean; written_at?: string; warnings?: string[]; summary?: { label_row: number } }
      if (!res.ok) {
        if (action === 'sheet') setSheetMsg({ ok: false, text: body.error ?? `Request failed (${res.status})`, email: body.no_access ? body.client_email : null })
        throw new Error(body.error ?? `Request failed (${res.status})`)
      }
      if (action === 'calculate') toast.success(w ? 'Recalculated' : 'Calculated')
      if (action === 'approve') { toast.success('Approved and locked'); setConfirmApprove(false) }
      if (action === 'reopen') { toast.success('Reopened: back to draft'); setReopening(false); setReason('') }
      if (action === 'sheet') {
        setSheetMsg({ ok: true, text: `Written to sheet at ${fmtTime(body.written_at)} (summary from row ${body.summary?.label_row}).`, warnings: body.warnings })
        toast.success('Written to sheet')
      }
      reload()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // A line belongs to a day view of the same kiosk (old weeks have no kiosk: Central Market).
  const lineBy = useMemo(() => new Map((data?.lines ?? []).map((l) => [`${l.kiosk_id ?? ''}|${l.business_day}|${l.shift}`, l])), [data?.lines])
  const multi = (data?.kiosks.length ?? 0) > 1

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-lg font-semibold text-gray-900 flex items-center gap-2 flex-wrap">
          PT pay week{multi && <span className="text-sm font-normal text-gray-500" data-testid="ptpay-kiosks">· {data!.kiosks.join(' + ')}</span>}
          {w && <span data-testid="ptpay-status"><Badge tone={w.status === 'approved' ? 'ok' : 'warn'}>{w.status === 'approved' ? 'Approved' : 'Draft'}</Badge></span>}
        </h1>
        <WeekPicker week={week} onChange={setWeek} />
      </div>
      <ErrorBanner message={error} />
      {loading && !data ? <Empty>Loading…</Empty> : data && (
        <>
          <div className="flex flex-wrap gap-2" data-testid="ptpay-actions">
            {(!w || w.status === 'draft') && (
              <button type="button" className={B_DARK} disabled={!!busy} onClick={() => act('calculate')} data-testid={w ? 'ptpay-recalculate' : 'ptpay-calculate'}>
                {busy === 'calculate' ? 'Pulling sales…' : w ? 'Recalculate' : 'Calculate'}
              </button>
            )}
            {w?.status === 'draft' && !confirmApprove && (
              <button type="button" className={B_LINE} disabled={!!busy || !data.lines.length} onClick={() => setConfirmApprove(true)} data-testid="ptpay-approve">Approve</button>
            )}
            {w?.status === 'approved' && !reopening && (
              <button type="button" className={B_LINE} disabled={!!busy} onClick={() => setReopening(true)} data-testid="ptpay-reopen">Reopen</button>
            )}
            {w && <a href={kiosk.api(`/api/admin/cm/pt-pay/weeks/${week}?format=csv`)} className={cn(B_LINE, 'inline-flex items-center')} data-testid="ptpay-csv">Export CSV</a>}
            {w?.status === 'approved' && (
              <button type="button" className={B_LINE} disabled={!!busy} onClick={() => act('sheet')} data-testid="ptpay-sheet">{busy === 'sheet' ? 'Writing…' : 'Write to sheet'}</button>
            )}
            {w && <KLink href={`/admin/central-market/pt-pay/payout?w=${week}`} className={cn(B_LINE, 'inline-flex items-center')} data-testid="ptpay-open-payout">Payout list</KLink>}
          </div>

          {confirmApprove && w && (
            <div role="dialog" aria-label="Approve week" className="rounded-xl border border-gray-200 bg-white p-4 space-y-3" data-testid="ptpay-approve-confirm">
              <p className="text-sm text-gray-800">Approve <b>{data.label}</b>: {rm(data.total_pay)} for {data.per_pt.length} PT{data.per_pt.length === 1 ? '' : 's'}? This locks the week. Changing it later needs Reopen with a reason.</p>
              {data.flags.length > 0 && <p className="text-xs text-amber-700">{data.flags.length} flag{data.flags.length === 1 ? '' : 's'} above — check them first.</p>}
              <div className="flex gap-2 flex-wrap">
                <button type="button" className={B_DARK} disabled={!!busy} onClick={() => act('approve', { calculated_at: w.calculated_at })} data-testid="ptpay-approve-yes">{busy === 'approve' ? 'Approving…' : 'Yes, approve'}</button>
                <button type="button" className={B_LINE} onClick={() => setConfirmApprove(false)} data-testid="ptpay-approve-cancel">Cancel</button>
              </div>
            </div>
          )}
          {reopening && (
            <div role="dialog" aria-label="Reopen week" className="rounded-xl border border-gray-200 bg-white p-4 space-y-3" data-testid="ptpay-reopen-form">
              <label className="block text-sm text-gray-800" htmlFor="ptpay-reason">Why reopen {data.label}? (logged; at least 5 letters)</label>
              <textarea id="ptpay-reason" data-testid="ptpay-reopen-reason" className={cn(INPUT, 'w-full')} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="flex gap-2 flex-wrap">
                <button type="button" className={B_DARK} disabled={!!busy || reason.replace(/[^a-z]/gi, '').length < 5} onClick={() => act('reopen', { reason })} data-testid="ptpay-reopen-yes">{busy === 'reopen' ? 'Reopening…' : 'Reopen to draft'}</button>
                <button type="button" className={B_LINE} onClick={() => { setReopening(false); setReason('') }} data-testid="ptpay-reopen-cancel">Cancel</button>
              </div>
            </div>
          )}
          {sheetMsg && (
            <div role={sheetMsg.ok ? 'status' : 'alert'} data-testid="ptpay-sheet-msg"
              className={cn('rounded-lg border text-sm px-4 py-3 space-y-1', sheetMsg.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700')}>
              <p className="break-words">{sheetMsg.text}</p>
              {sheetMsg.email && <p data-testid="ptpay-sheet-email">Share the sheet (Editor) with <b className="break-all">{sheetMsg.email}</b>.</p>}
              {sheetMsg.warnings?.map((x, i) => <p key={i} className="text-xs text-amber-800 break-words">{x}</p>)}
            </div>
          )}

          <p className="text-sm text-gray-700" data-testid="ptpay-sources">{data.sales_sources}</p>
          {!w ? (
            <Card><Empty>Not calculated yet. Press Calculate to pull this week&apos;s sales and build the pay lines.</Empty></Card>
          ) : (
            <>
              {data.flags.length > 0 && (
                <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 space-y-1" data-testid="ptpay-flags">
                  <p className="text-sm font-semibold text-amber-900">{data.flags.length} to check</p>
                  <ul className="text-sm text-amber-900 list-disc pl-5 space-y-0.5">
                    {data.flags.map((f, i) => (
                      <li key={i} data-testid={`ptpay-flag-${f.kind}`}>
                        {f.kiosk && multi && <b>{f.kiosk}: </b>}{f.text}
                        {f.business_day && <> · {dayTitle(f.business_day)}</>}{f.shift && <> {SHIFT_LABEL[f.shift].toLowerCase()}</>}
                        {f.staff_name && <> · {f.staff_name}</>}{f.sales != null && <> · {rm(f.sales)}</>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <SmallStat label="Total pay" value={rm(data.total_pay)} testid="ptpay-total-pay" />
                <SmallStat label="Kiosk sales" value={rm(data.total_sales)} />
                <SmallStat label="Commission" value={rm(data.total_commission)} />
                <SmallStat label="Sales with no PT" value={rm(data.unassigned_sales)} />
              </div>

              <Card title="Shifts">
                <div className={TABLE_WRAP}>
                  <table className="min-w-full" data-testid="ptpay-lines">
                    <thead className="bg-gray-50"><tr>
                      <th className={TH}>Day</th>{multi && <th className={TH}>Kiosk</th>}<th className={TH}>Shift</th><th className={TH}>PT</th><th className={cn(TH, 'text-right')}>Hours</th>
                      <th className={cn(TH, 'text-right')}>Sales</th><th className={cn(TH, 'text-right')}>Tier</th><th className={cn(TH, 'text-right')}>Pay</th><th className={TH}>Notes</th>
                    </tr></thead>
                    <tbody>
                      {data.days.flatMap((d, di) => d.slots.map((s, i) => {
                        const l = lineBy.get(`${d.kiosk_id ?? ''}|${d.business_day}|${s.shift}`)
                        const firstOfDay = i === 0 && (di === 0 || data.days[di - 1].business_day !== d.business_day)
                        const notes = [l?.full_day && s.shift === 'morning' ? 'Full day (pay on this line)' : '', l?.full_day && s.shift === 'evening' ? 'Full day: pay on morning line' : '', l?.note ?? '',
                          !l && s.sales > 0 ? 'Sales with no PT rostered' : '', l && l.sales === 0 ? 'RM0 sales' : '',
                          d.kind === 'weekend' && s.shift === 'morning' ? `incl. ½ of 3–5pm (${rm(d.overlap_sales / 2)})` : ''].filter(Boolean).join(' · ')
                        return (
                          <tr key={`${d.kiosk_id ?? ''}-${d.business_day}-${s.shift}`} className={cn('border-t border-gray-100', !l && s.sales > 0 && 'bg-amber-50/60')}
                            data-testid={`ptpay-line-${multi && d.kiosk ? `${d.kiosk.toLowerCase()}-` : ''}${d.business_day}-${s.shift}`}>
                            <td className={TD}>{firstOfDay ? dayTitle(d.business_day) : ''}</td>
                            {multi && <td className={cn(TD, 'text-xs font-medium')}>{d.kiosk ?? 'CM'}</td>}
                            <td className={TD}>{SHIFT_LABEL[s.shift]} <span className="text-xs text-gray-400">{hourLabel(s.start)}–{hourLabel(s.end)}</span></td>
                            <td className={TD}>{l?.staff_name ?? <span className="text-gray-400">—</span>}</td>
                            <td className={cn(TD, 'text-right tabular-nums')}>{l?.hours ?? ''}</td>
                            <td className={cn(TD, 'text-right tabular-nums')}>{rm(s.sales)}</td>
                            <td className={cn(TD, 'text-right tabular-nums')}>{l ? (l.commission_tier ? `+${l.commission_tier}` : '0') : ''}</td>
                            <td className={cn(TD, 'text-right tabular-nums font-medium')}>{l?.pay != null ? rm(l.pay) : ''}</td>
                            <td className={cn(TD, 'text-xs text-gray-500 whitespace-normal min-w-40')}>{notes}</td>
                          </tr>
                        )
                      }))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card title="Per PT">
                <div className={TABLE_WRAP}>
                  <table className="min-w-full" data-testid="ptpay-per-pt">
                    <thead className="bg-gray-50"><tr>
                      <th className={TH}>PT</th><th className={cn(TH, 'text-right')}>Shifts</th><th className={cn(TH, 'text-right')}>Hours</th>
                      <th className={cn(TH, 'text-right')}>Sales</th><th className={cn(TH, 'text-right')}>Commission</th><th className={cn(TH, 'text-right')}>Pay</th>
                    </tr></thead>
                    <tbody>
                      {data.per_pt.map((p) => (
                        <tr key={p.staff_id} className="border-t border-gray-100">
                          <td className={TD}>{p.staff_name}</td><td className={cn(TD, 'text-right')}>{p.shifts}</td><td className={cn(TD, 'text-right')}>{p.hours}</td>
                          <td className={cn(TD, 'text-right tabular-nums')}>{rm(p.sales)}</td><td className={cn(TD, 'text-right tabular-nums')}>{rm(p.commission)}</td>
                          <td className={cn(TD, 'text-right tabular-nums font-semibold')}>{rm(p.pay)}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-gray-200 bg-gray-50">
                        <td className={cn(TD, 'font-semibold')}>Week total</td><td className={TD} colSpan={4} />
                        <td className={cn(TD, 'text-right tabular-nums font-semibold')} data-testid="ptpay-week-total">{rm(data.total_pay)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card title="Record">
                <ul className="text-xs text-gray-600 space-y-1 break-words">
                  <li>Calculated {fmtTime(w.calculated_at)} by {w.calculated_by ?? '—'} · sales pulled {fmtTime(w.sales_fetched_at)} ({w.hourly_hours} hours cached; an approved week never changes if the sales do)</li>
                  {w.status === 'approved' && <li data-testid="ptpay-approved-line">Approved {fmtTime(w.approved_at)} by {w.approved_by}</li>}
                  <li data-testid="ptpay-sheet-line">{w.sheet_written_at ? `Written to sheet at ${fmtTime(w.sheet_written_at)} by ${w.sheet_written_by ?? '—'}${w.sheet_summary ? ` (summary row ${w.sheet_summary.label_row})` : ''}` : 'Not written to the sheet yet.'}</li>
                  <li className="text-gray-400">Source: {w.sales_source_note}</li>
                </ul>
                {data.events.length > 0 && (
                  <ul className="mt-3 border-t border-gray-100 pt-3 text-xs text-gray-600 space-y-1" data-testid="ptpay-log">
                    {data.events.map((e) => (
                      <li key={e.id}>{fmtTime(e.at)} · {EVENT_TEXT[e.kind] ?? e.kind} · {e.actor}{e.total_pay != null ? ` · ${rm(Number(e.total_pay))}` : ''}{e.reason ? ` · “${e.reason}”` : ''}</li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}
        </>
      )}
    </div>
  )
}

function SmallStat({ label, value, testid }: { label: string; value: ReactNode; testid?: string }) {
  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-base font-semibold mt-0.5 tabular-nums" data-testid={testid}>{value}</p>
    </div>
  )
}

// ── Payout list ─────────────────────────────────────────────────────────────
type PayoutData = { week_start: string; label: string; status: 'draft' | 'approved'; approved_at: string | null; rows: { staff_id: string; name: string; bank_name: string; bank_account_no: string; total: number }[]; total: number }

export function PayoutPage() {
  return <PtShell><PayoutInner /></PtShell>
}
function PayoutInner() {
  const [week, setWeek] = useWeek('last')
  const { data, error, loading } = useCmData<PayoutData>(`/api/admin/cm/pt-pay/weeks/${week}/payout`)
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-lg font-semibold text-gray-900">Payout list</h1>
        <WeekPicker week={week} onChange={setWeek} />
      </div>
      <ErrorBanner message={error} />
      {loading && !data ? <Empty>Loading…</Empty> : data && (
        <Card title={`${data.label} · ${data.status === 'approved' ? `approved ${fmtTime(data.approved_at)}` : 'DRAFT — not approved yet'}`}
          action={<span data-testid="ptpay-payout-csv"><CsvLink className={TAP} href={`/api/admin/cm/pt-pay/weeks/${week}/payout?format=csv`} /></span>}>
          {data.status !== 'approved' && <p className="text-xs text-amber-700 mb-3" data-testid="ptpay-payout-draft">Draft: figures can still change. Pay only from an approved week.</p>}
          <div className={TABLE_WRAP}>
            <table className="min-w-full" data-testid="ptpay-payout">
              <thead className="bg-gray-50"><tr><th className={TH}>Name</th><th className={TH}>Bank</th><th className={TH}>Account no.</th><th className={cn(TH, 'text-right')}>Total</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.staff_id} className="border-t border-gray-100">
                    <td className={TD}>{r.name}</td>
                    <td className={TD}>{r.bank_name || <span className="text-red-600">Missing</span>}</td>
                    <td className={cn(TD, 'tabular-nums select-all')}>{r.bank_account_no || <span className="text-red-600">Missing</span>}</td>
                    <td className={cn(TD, 'text-right tabular-nums font-semibold')}>{rm(r.total)}</td>
                  </tr>
                ))}
                <tr className="border-t-2 border-gray-200 bg-gray-50"><td className={cn(TD, 'font-semibold')} colSpan={3}>Total</td><td className={cn(TD, 'text-right tabular-nums font-semibold')} data-testid="ptpay-payout-total">{rm(data.total)}</td></tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}

// ── History ─────────────────────────────────────────────────────────────────
type HistoryRow = { id: string; week_start: string; week_end: string; label: string; status: 'draft' | 'approved'; total_pay: number | null; total_sales: number | null; pts: number; flags: number; approved_by: string | null; approved_at: string | null; sheet_written_at: string | null }

export function HistoryPage() {
  return <PtShell><HistoryInner /></PtShell>
}
function HistoryInner() {
  const { data, error, loading } = useCmData<{ rows: HistoryRow[] }>('/api/admin/cm/pt-pay/weeks')
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-gray-900">PT pay history</h1>
      <ErrorBanner message={error} />
      <Card title="All pay weeks (newest first)" action={<span data-testid="ptpay-history-csv"><CsvLink className={TAP} href="/api/admin/cm/pt-pay/weeks?format=csv" /></span>}>
        {loading && !data ? <Empty>Loading…</Empty> : !data?.rows.length ? <Empty>No pay weeks yet.</Empty> : (
          <div className={TABLE_WRAP}>
            <table className="min-w-full" data-testid="ptpay-history">
              <thead className="bg-gray-50"><tr>
                <th className={TH}>Week</th><th className={TH}>Status</th><th className={cn(TH, 'text-right')}>Total pay</th><th className={cn(TH, 'text-right')}>PTs</th>
                <th className={TH}>Approved</th><th className={TH}>Sheet</th><th className={TH} />
              </tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="border-t border-gray-100" data-testid={`ptpay-history-${r.week_start}`}>
                    <td className={TD}>{dayTitle(r.week_start)} – {dayTitle(r.week_end)}</td>
                    <td className={TD}><Badge tone={r.status === 'approved' ? 'ok' : 'warn'}>{r.status === 'approved' ? 'Approved' : 'Draft'}</Badge>{r.flags > 0 && <span className="ml-1 text-xs text-amber-700">{r.flags} flag{r.flags === 1 ? '' : 's'}</span>}</td>
                    <td className={cn(TD, 'text-right tabular-nums')}>{rm(r.total_pay)}</td>
                    <td className={cn(TD, 'text-right')}>{r.pts}</td>
                    <td className={TD}>{r.approved_at ? `${r.approved_by ?? '—'} · ${fmtTime(r.approved_at)}` : '—'}</td>
                    <td className={TD}>{r.sheet_written_at ? fmtTime(r.sheet_written_at) : '—'}</td>
                    <td className={TD}><KLink href={`/admin/central-market/pt-pay/week?w=${r.week_start}`} className={cn(B_LINE, 'inline-flex items-center')} data-testid={`ptpay-history-open-${r.week_start}`}>Open</KLink></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}

// ── PTs (bank details masked) ───────────────────────────────────────────────
type StaffRow = { id: string; name: string; phone: string | null; active: boolean; is_test: boolean; bank_name: string; bank_account: string; has_bank: boolean }

export function StaffPage() {
  return <PtShell><StaffInner /></PtShell>
}
function StaffInner() {
  const { data, error, loading, reload } = useCmData<{ rows: StaffRow[] }>('/api/admin/cm/staff')
  const [editing, setEditing] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const rows = (data?.rows ?? []).filter((r) => !r.is_test)
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-lg font-semibold text-gray-900">PTs and bank details</h1>
        <div className="flex gap-2 flex-wrap">
          <button type="button" className={B_DARK} onClick={() => { setAdding(true); setEditing(null) }} data-testid="ptpay-staff-add">Add PT</button>
          <KLink href="/admin/central-market/pt-pay/import" className={cn(B_LINE, 'inline-flex items-center')} data-testid="ptpay-staff-import">Import PTs from sheet</KLink>
        </div>
      </div>
      <ErrorBanner message={error} />
      <p className="text-xs text-gray-500">Account numbers show the last 4 digits only. The full number is on the payout list and its CSV. PTs never see pay or bank details. Test PTs are managed in Settings.</p>
      {adding && <StaffForm onDone={() => { setAdding(false); reload() }} onCancel={() => setAdding(false)} />}
      <Card>
        {loading && !data ? <Empty>Loading…</Empty> : !rows.length ? <Empty>No PTs yet. Add one or import from the sheet.</Empty> : (
          <ul className="divide-y divide-gray-100" data-testid="ptpay-staff-list">
            {rows.map((r) => (
              <li key={r.id} className="py-3" data-testid={`ptpay-staff-${r.id}`}>
                {editing === r.id ? (
                  <StaffForm row={r} onDone={() => { setEditing(null); reload() }} onCancel={() => setEditing(null)} />
                ) : (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900">{r.name} {!r.active && <Badge tone="neutral">Inactive</Badge>} {!r.has_bank && <Badge tone="warn">No bank details</Badge>}</p>
                      <p className="text-xs text-gray-500">{r.phone || 'No phone'} · {r.bank_name || 'No bank'} <span data-testid="ptpay-staff-masked">{r.bank_account || ''}</span></p>
                    </div>
                    <button type="button" className={B_LINE} onClick={() => { setEditing(r.id); setAdding(false) }} data-testid={`ptpay-staff-edit-${r.id}`}>Edit</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

function StaffForm({ row, onDone, onCancel }: { row?: StaffRow; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState(row?.name ?? '')
  const [phone, setPhone] = useState(row?.phone ?? '')
  const [bank, setBank] = useState(row?.bank_name ?? '')
  const [acct, setAcct] = useState('')
  const [clearAcct, setClearAcct] = useState(false)
  const [active, setActive] = useState(row?.active ?? true)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      const body: Record<string, unknown> = { name: name.trim(), phone: phone.trim() || null, bank_name: bank.trim() || null }
      if (acct.trim()) body.bank_account_no = acct.trim()
      else if (clearAcct) body.bank_account_no = null
      if (row) await cmFetch('/api/admin/cm/staff', { method: 'PATCH', body: JSON.stringify({ id: row.id, active, ...body }) })
      else await cmFetch('/api/admin/cm/staff', { method: 'POST', body: JSON.stringify(body) })
      toast.success(row ? 'PT saved' : 'PT added')
      onDone()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const f = (label: string, el: ReactNode) => <label className="block text-xs text-gray-600 space-y-1"><span>{label}</span>{el}</label>
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-3" data-testid="ptpay-staff-form">
      <div className="grid gap-3 sm:grid-cols-2">
        {f('Name', <input className={cn(INPUT, TAP, 'w-full')} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} data-testid="ptpay-staff-name" />)}
        {f('Phone', <input className={cn(INPUT, TAP, 'w-full')} value={phone} maxLength={30} inputMode="tel" onChange={(e) => setPhone(e.target.value)} data-testid="ptpay-staff-phone" />)}
        {f('Bank name', <input className={cn(INPUT, TAP, 'w-full')} value={bank} maxLength={60} onChange={(e) => setBank(e.target.value)} data-testid="ptpay-staff-bank" />)}
        {f(row?.bank_account ? `Bank account no. (now ${row.bank_account}; type a new one to replace)` : 'Bank account no.',
          <input className={cn(INPUT, TAP, 'w-full')} value={acct} maxLength={34} inputMode="numeric" autoComplete="off" onChange={(e) => { setAcct(e.target.value); setClearAcct(false) }} data-testid="ptpay-staff-account" />)}
      </div>
      <div className="flex gap-4 flex-wrap text-sm text-gray-700">
        {row && <label className="inline-flex items-center gap-2"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} data-testid="ptpay-staff-active" /> Active</label>}
        {row?.bank_account && <label className="inline-flex items-center gap-2"><input type="checkbox" checked={clearAcct} onChange={(e) => { setClearAcct(e.target.checked); if (e.target.checked) setAcct('') }} data-testid="ptpay-staff-clear-account" /> Remove account no.</label>}
      </div>
      <div className="flex gap-2 flex-wrap">
        <button type="button" className={B_DARK} disabled={busy || !name.trim()} onClick={save} data-testid="ptpay-staff-save">{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className={B_LINE} onClick={onCancel} data-testid="ptpay-staff-cancel">Cancel</button>
      </div>
    </div>
  )
}

// ── Import PTs from the sheet (preview → confirm) ───────────────────────────
type ImportRow = { key: string; name: string; phone: string; bank_name: string; bank_account: string; shifts: number; recent: boolean; existing: boolean; fills: string[] }

export function ImportPage() {
  return <PtShell><ImportInner /></PtShell>
}
function ImportInner() {
  const [rows, setRows] = useState<ImportRow[] | null>(null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const useful = (r: ImportRow) => !r.existing || r.fills.length > 0

  async function preview() {
    setBusy('preview'); setErr(null); setDone(null); setConfirming(false)
    try {
      const res = await fetch('/api/admin/cm/pt-pay/import', { cache: 'no-store' })
      const body = (await res.json().catch(() => ({}))) as { rows?: ImportRow[]; error?: string; client_email?: string | null; no_access?: boolean }
      if (!res.ok) throw new Error(`${body.error ?? `Request failed (${res.status})`}${body.no_access && body.client_email && !body.error?.includes(body.client_email) ? ` Share the sheet with ${body.client_email}.` : ''}`)
      setRows(body.rows ?? [])
      setTicked(new Set((body.rows ?? []).filter((r) => r.recent && useful(r)).map((r) => r.key)))
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  async function save() {
    setBusy('save'); setErr(null)
    try {
      const r = await cmFetch<{ added: number; updated: number; skipped: number }>('/api/admin/cm/pt-pay/import', { method: 'POST', body: JSON.stringify({ keys: [...ticked] }) })
      setDone(`Saved: ${r.added} added, ${r.updated} filled in, ${r.skipped} already complete.`)
      toast.success('PTs imported')
      setConfirming(false)
      setRows(null)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const toggle = (k: string) => setTicked((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-gray-900">Import PTs from the sheet</h1>
      <p className="text-sm text-gray-600">Reads names, phones and bank details from the &quot;CM PT&quot; tab (read-only; IC numbers are never read). Nothing is saved until you confirm. A PT already in XCMS only gets empty fields filled in.</p>
      <div className="flex gap-2 flex-wrap">
        <button type="button" className={B_DARK} disabled={!!busy} onClick={preview} data-testid="ptpay-import-preview">{busy === 'preview' ? 'Reading the sheet…' : rows ? 'Read again' : 'Read the sheet'}</button>
        <KLink href="/admin/central-market/pt-pay/staff" className={cn(B_LINE, 'inline-flex items-center')} data-testid="ptpay-import-back">Back to PTs</KLink>
      </div>
      <ErrorBanner message={err} />
      {done && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm px-4 py-3" data-testid="ptpay-import-done">{done}</div>}
      {rows && (
        <Card title={`${rows.length} names found · ${ticked.size} ticked`}>
          {!rows.length ? <Empty>No names found.</Empty> : (
            <>
              <div className="flex gap-2 flex-wrap mb-3">
                <button type="button" className={B_LINE} onClick={() => setTicked(new Set(rows.filter(useful).map((r) => r.key)))} data-testid="ptpay-import-all">Tick all useful</button>
                <button type="button" className={B_LINE} onClick={() => setTicked(new Set())} data-testid="ptpay-import-none">Untick all</button>
              </div>
              <ul className="divide-y divide-gray-100" data-testid="ptpay-import-list">
                {rows.map((r) => (
                  <li key={r.key} className="py-2">
                    <label className={cn('flex items-start gap-3', TAP)}>
                      <input type="checkbox" className="mt-1" checked={ticked.has(r.key)} disabled={!useful(r)} onChange={() => toggle(r.key)} data-testid={`ptpay-import-tick-${r.key.replace(/[^a-z0-9]+/g, '-')}`} />
                      <span className="min-w-0 text-sm">
                        <span className="font-medium text-gray-900">{r.name}</span>{' '}
                        {r.existing ? (r.fills.length ? <Badge tone="warn">In XCMS · fills {r.fills.join(', ').replace(/_/g, ' ')}</Badge> : <Badge tone="neutral">In XCMS · complete</Badge>) : <Badge tone="ok">New</Badge>}
                        {r.recent && <span className="ml-1 text-xs text-gray-400">recent</span>}
                        <span className="block text-xs text-gray-500">{r.phone || 'No phone'} · {r.bank_name || 'No bank'} {r.bank_account} · {r.shifts} shift rows</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {!confirming ? (
                <button type="button" className={cn(B_DARK, 'mt-3')} disabled={!ticked.size || !!busy} onClick={() => setConfirming(true)} data-testid="ptpay-import-save">Save {ticked.size} ticked</button>
              ) : (
                <div role="dialog" aria-label="Confirm import" className="mt-3 rounded-xl border border-gray-200 p-3 space-y-2" data-testid="ptpay-import-confirm">
                  <p className="text-sm text-gray-800">Save {ticked.size} PT{ticked.size === 1 ? '' : 's'} into XCMS?</p>
                  <div className="flex gap-2 flex-wrap">
                    <button type="button" className={B_DARK} disabled={!!busy} onClick={save} data-testid="ptpay-import-yes">{busy === 'save' ? 'Saving…' : 'Yes, save'}</button>
                    <button type="button" className={B_LINE} onClick={() => setConfirming(false)} data-testid="ptpay-import-cancel">Cancel</button>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>
      )}
    </div>
  )
}

export { weekLabel }
