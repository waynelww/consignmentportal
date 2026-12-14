'use client'

// Event page → event summary + POS sales (admin only). Shows event profit, when
// bonuses unlocked and the MVP — things part-timers never see on the POS.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, Trophy, ChevronDown, ChevronRight, Ban, RefreshCcw } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { ALL_DAYS, eventDayLabel, salesDays, summariseSales } from '@/lib/pos/sales-summary'
import { ProductsSoldSection } from './products-sold-section'
import { personRows, type PersonRow, type Join } from '@/lib/pos/event-people'
import { MVP_MIN_DAYS } from '@/lib/pos/mvp'

interface SaleItem {
  product_id: string; name: string; sku: string; qty: number; stock_qty: number; unit_price: number; is_pair: boolean
  category: string | null; image_url: string | null
}
interface Sale {
  id: string; sale_no: number; staff_id: string; staff_name: string; event_day: string; payment_method: 'cash' | 'card' | 'qr'
  subtotal: number; discount_label: string | null; discount_amount: number; total: number; cash_received: number | null; change: number | null
  bonus_eligible_amount: number; voided_at: string | null; void_reason: string | null; created_at: string; pairs: number; items: SaleItem[]
}
interface PersonDay {
  staff_id: string; name: string; day: string; day_label: string | null; sales: number; pairs: number; total: number
  discounts: number; eligible: number; tier: number; bonus: number; tiers: number[] | null
}
interface Data {
  summary: {
    has_target: boolean; total_sales: number; event_costs: number | null; event_profit: number | null; profit_unlock_amount: number
    bonuses_unlocked_at: string | null; sales_count: number; pairs: number; discounts: number; bonus_total: number
    payments: { cash: number; card: number; qr: number }; top_seller: { name: string; total: number } | null
    mvp: { staff_id: string; name: string; total: number; days: number; average: number; reward: number; min_days: number } | null
  }
  today: string
  signins: { staff_id: string; day: string; first_at: string }[]
  signin_log_ok: boolean
  by_person_day: PersonDay[]
  sales: Sale[]
}
const SALES_PAGE = 20

const rm = (n: number) => `RM${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const clockMY = (iso: string) => new Date(iso).toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' })
const timeMY = (iso: string) => new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const PAY = { cash: 'Cash', card: 'Card', qr: 'QR' }

export function PosSalesSection({ eventId, eventName, isActive, refreshKey }: { eventId: string; eventName: string; isActive: boolean; refreshKey?: number }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [person, setPerson] = useState('all')
  const [day, setDay] = useState<string>(ALL_DAYS)
  const [open, setOpen] = useState<string | null>(null)
  const [listOpen, setListOpen] = useState(false)
  const [shown, setShown] = useState(SALES_PAGE)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/events/${eventId}/pos-sales`)
    const body = await res.json().catch(() => ({}))
    if (res.ok) setData(body)
    else toast.error(body.error ?? 'Could not load POS sales')
    setLoading(false)
  }, [eventId])
  useEffect(() => { load() }, [load, refreshKey])

  const filtered = useMemo(() => (data?.sales ?? []).filter((s) => (person === 'all' || s.staff_id === person) && (day === ALL_DAYS || s.event_day === day)), [data, person, day])
  // Filters change → back to the latest 20.
  useEffect(() => { setShown(SALES_PAGE) }, [person, day])
  const people = useMemo(() => [...new Map((data?.sales ?? []).map((s) => [s.staff_id, s.staff_name])).entries()], [data])
  const days = useMemo(() => salesDays(data?.sales ?? []), [data])
  // A day that no longer has sales (e.g. after a void) falls back to All days.
  useEffect(() => { if (data && day !== ALL_DAYS && !days.includes(day)) setDay(ALL_DAYS) }, [data, day, days])
  const sum = useMemo(() => summariseSales(data?.sales ?? [], day), [data, day])
  // Per part-timer for the chip, with bonus info from the API's per-person-per-day rows.
  const peopleRows = useMemo(() => sum.people.map((p) => {
    const rows = (data?.by_person_day ?? []).filter((g) => g.staff_id === p.staff_id && (day === ALL_DAYS || g.day === day))
    const tiers = rows.filter((g) => day !== ALL_DAYS || g.tier > 0).map((g) => ({ day: g.day, tier: g.tier }))
    const tierTitle = day === ALL_DAYS ? undefined : (rows[0]?.tiers ? `Tiers ${rows[0].tiers.map((t) => `RM${t}`).join(' / ')}` : 'No target for this day')
    return {
      ...p,
      eligible: rows.reduce((a, g) => a + Math.round(g.eligible * 100), 0) / 100,
      bonus: rows.reduce((a, g) => a + g.bonus, 0),
      tiers, tierTitle,
    }
  }), [sum, data, day])

  const personStats: PersonRow[] = data ? personRows({
    sales: data.sales, signins: data.signins, bonus: data.by_person_day, day: day === ALL_DAYS ? 'all' : day, today: data.today, now: new Date(),
  }) : []

  async function voidSale(s: Sale) {
    const reason = prompt(`Void sale #${s.sale_no} (${rm(s.total)} by ${s.staff_name})? Stock goes back to the event. Reason:`)
    if (reason === null) return
    if (!reason.trim()) { toast.error('Give a reason'); return }
    const res = await fetch(`/api/events/${eventId}/pos-sales/${s.id}/void`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(body.error ?? 'Void failed'); return }
    toast.success(`Sale #${s.sale_no} voided`); load()
  }

  function exportCsv() {
    const rows = [['Sale #', 'Time (MYT)', 'Day', 'Part-timer', 'Payment', 'Item', 'SKU', 'Qty', 'Unit price', 'Sale subtotal', 'Discount', 'Discount RM', 'Sale total', 'Bonus-eligible RM', 'Cash received', 'Change', 'Voided', 'Void reason']]
    for (const s of filtered) {
      for (const i of s.items) {
        rows.push([String(s.sale_no), timeMY(s.created_at), s.event_day, s.staff_name, PAY[s.payment_method], i.name, i.sku, String(i.qty), i.unit_price.toFixed(2),
          s.subtotal.toFixed(2), s.discount_label ?? '', s.discount_amount.toFixed(2), s.total.toFixed(2), s.bonus_eligible_amount.toFixed(2),
          s.cash_received?.toFixed(2) ?? '', s.change?.toFixed(2) ?? '', s.voided_at ? 'yes' : '', s.void_reason ?? ''])
      }
    }
    const csv = rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    a.download = `pos-sales-${eventName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`
    a.click(); URL.revokeObjectURL(a.href)
  }

  if (loading && !data) return <div className="bg-white rounded-xl border border-gray-100 p-5 text-sm text-gray-400">Loading sales…</div>
  if (!data) return null
  const s = data.summary
  const tierChip = (t: number) => t === 0 ? <span className="text-gray-400">—</span> : (
    <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-bold', t === 1 ? 'bg-blue-100 text-blue-800' : t === 2 ? 'bg-[#FFD84D] text-gray-900' : 'bg-[#1F4BD8] text-white')}>T{t}</span>
  )

  return (
    <>
      {/* Event summary */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-gray-900">Event summary</h3>
          <button onClick={load} className="text-gray-400 hover:text-gray-700" title="Refresh"><RefreshCcw size={14} className={cn(loading && 'animate-spin')} /></button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label="Total POS sales" value={rm(s.total_sales)} sub={`${s.sales_count} sales · ${s.pairs} pairs`} />
          <Stat label="Event costs" value={s.event_costs == null ? '—' : rm(s.event_costs)} sub={s.has_target ? 'from Targets' : 'save Targets first'} />
          <Stat label="Event profit" value={s.event_profit == null ? '—' : rm(s.event_profit)} sub="sales − costs (sock cost not included)" tone={s.event_profit != null && s.event_profit >= 0 ? 'good' : undefined} />
          <Stat label="Bonuses unlocked" value={!s.has_target ? 'Off' : s.bonuses_unlocked_at ? timeMY(s.bonuses_unlocked_at) : 'Not yet'}
            sub={!s.has_target ? 'no Targets saved' : s.bonuses_unlocked_at ? `${rm(s.bonus_total)} bonuses so far` : `at profit ≥ ${rm(s.profit_unlock_amount)}`} />
        </div>
        <div className="mt-3 flex items-center gap-2 text-sm bg-yellow-50 rounded-lg px-4 py-2.5">
          <Trophy size={16} className="text-[#B8860B] shrink-0" />
          {s.mvp ? (
            <span>MVP: <b>{s.mvp.name}</b> · {rm(s.mvp.average)} a day over {s.mvp.days} days · <b>{rm(s.mvp.reward)}</b> award</span>
          ) : (
            <span className="text-gray-600">MVP: not yet (needs a part-timer with at least {MVP_MIN_DAYS} days worked)</span>
          )}
        </div>
      </div>

      {/* Sales — the day chip drives the summary, the part-timer table and the list below. */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h3 className="text-sm font-semibold text-gray-900">POS sales</h3>
          <button onClick={exportCsv} disabled={!filtered.length} className="flex items-center gap-1 text-xs text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg px-2.5 py-1.5 disabled:opacity-40">
            <Download size={13} /> CSV
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="Sales day">
          {[ALL_DAYS, ...days].map((d) => (
            <button key={d} role="tab" aria-selected={day === d} onClick={() => setDay(d)}
              className={cn('px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap',
                day === d ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50')}>
              {d === ALL_DAYS ? 'All days' : eventDayLabel(d)}
            </button>
          ))}
        </div>

        <div className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 sm:p-4 space-y-3">
          <div className="flex items-end justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <p className="text-[11px] text-gray-500 font-medium">Total sales · {day === ALL_DAYS ? 'all days' : eventDayLabel(day)}</p>
              <p className="text-2xl sm:text-3xl font-bold text-gray-900 tabular-nums break-words">{rm(sum.total)}</p>
            </div>
            <p className="text-[11px] text-gray-500">Last sale: <b className="text-gray-800">{sum.last_sale_at ? (day === ALL_DAYS ? timeMY(sum.last_sale_at) : clockMY(sum.last_sale_at)) : '—'}</b></p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
            <Stat label="Sales" value={String(sum.sales)} />
            <Stat label="Pairs sold" value={String(sum.pairs)} sub="pairs only, not patches" />
            <Stat label="Patches sold / free" value={`${sum.patches_sold} / ${sum.patches_free}`} sub="RM4 patches / FREE 6 / 10" />
            <Stat label="Discounts given" value={rm(sum.discounts)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3">
            <div className="rounded-lg p-3 bg-green-50 border-2 border-green-500 sm:order-3">
              <p className="text-[11px] text-green-800 font-semibold">Cash to count</p>
              <p className="text-lg font-bold text-gray-900 mt-0.5 tabular-nums">{rm(sum.payments.cash)}</p>
              <p className="text-[10px] text-green-700 mt-0.5">= cash total{day === ALL_DAYS ? ', all days' : ` for ${eventDayLabel(day)}`}</p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:gap-3 sm:col-span-2 sm:order-1">
              <Stat label="QR" value={rm(sum.payments.qr)} />
              <Stat label="Card" value={rm(sum.payments.card)} />
            </div>
          </div>
        </div>

        {day === ALL_DAYS && sum.days.length > 1 && (
          <div>
            <p className="text-[11px] text-gray-500 font-medium mb-1.5">By day</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
              {sum.days.map((d) => (
                <button key={d.day} onClick={() => setDay(d.day)} className="text-left rounded-lg border border-gray-100 bg-white hover:bg-gray-50 px-3 py-2">
                  <p className="text-[11px] text-gray-500 font-medium">{eventDayLabel(d.day)}</p>
                  <p className="text-sm font-bold text-gray-900 tabular-nums">{rm(d.total)}</p>
                  <p className="text-[10px] text-gray-400">{d.sales} sale{d.sales === 1 ? '' : 's'}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {sum.people[0] && (
          <div className="flex items-center gap-2 text-sm bg-yellow-50 rounded-lg px-4 py-2.5">
            <Trophy size={16} className="text-[#B8860B] shrink-0" />
            <span>Top seller {day === ALL_DAYS ? 'of the event' : `on ${eventDayLabel(day)}`}: <b>{sum.people[0].name}</b> · {rm(sum.people[0].total)}</span>
          </div>
        )}

        {peopleRows.length > 0 && (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-gray-500 border-b border-gray-100">
                <th className="text-left py-2 px-2 font-medium">Part-timer</th>
                <th className="text-left py-2 px-2 font-medium whitespace-nowrap" title={day === ALL_DAYS ? 'Earliest and latest join across the event' : 'First sign-in that day'}>Joined</th>
                <th className="text-right py-2 px-2 font-medium whitespace-nowrap" title="Today only: time since first sign-in">Hours on</th>
                <th className="text-right py-2 px-2 font-medium">Days</th>
                <th className="text-right py-2 px-2 font-medium">Sales</th>
                <th className="text-right py-2 px-2 font-medium">Pairs</th>
                <th className="text-right py-2 px-2 font-medium">Total</th>
                <th className="text-right py-2 px-2 font-medium whitespace-nowrap">Avg / day</th>
                <th className="text-left py-2 px-2 font-medium whitespace-nowrap">Best day</th>
                <th className="text-right py-2 px-2 font-medium whitespace-nowrap">Bonus-eligible</th>
                <th className="text-center py-2 px-2 font-medium">Tier</th>
                <th className="text-right py-2 px-2 font-medium whitespace-nowrap">Bonus earned</th>
              </tr></thead>
              <tbody>
                {peopleRows.map((p) => {
                  const st = personStats.find((x) => x.staff_id === p.staff_id)
                  const isMvp = s.mvp?.staff_id === p.staff_id
                  return (
                    <tr key={p.staff_id} className="border-b border-gray-50">
                      <td className="py-2 px-2 font-medium text-gray-900 whitespace-nowrap">
                        {p.name}
                        {isMvp && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[#FFD84D] text-gray-900 text-[10px] font-bold align-middle" title={`MVP: highest average per day (${s.mvp?.days} days)`}>MVP</span>}
                      </td>
                      <td className="py-2 px-2 tabular-nums whitespace-nowrap text-xs">{joinedText(st, day === ALL_DAYS)}</td>
                      <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap text-xs">{day === data.today && st?.hours_on != null ? `${st.hours_on} h` : '—'}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{st?.days ?? 0}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{p.sales}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{p.pairs}</td>
                      <td className="py-2 px-2 text-right font-semibold tabular-nums whitespace-nowrap">{rm(p.total)}</td>
                      <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">{st ? rm(st.average) : '—'}</td>
                      <td className="py-2 px-2 whitespace-nowrap text-xs">{st?.best_day ? `${eventDayLabel(st.best_day.day)} · ${rm(st.best_day.total)}` : '—'}</td>
                      <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap" title={p.tierTitle}>{rm(p.eligible)}</td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {p.tiers.length === 0 ? <span className="text-gray-400">—</span> : (
                          <span className="inline-flex gap-1.5 justify-center">
                            {p.tiers.map((t) => (
                              <span key={t.day} className="inline-flex items-center gap-0.5">
                                {day === ALL_DAYS && <span className="text-[10px] text-gray-400">{eventDayLabel(t.day).split(' ')[0]}</span>}
                                {tierChip(t.tier)}
                              </span>
                            ))}
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-right font-semibold tabular-nums whitespace-nowrap">{p.bonus ? `RM${p.bonus}` : '—'}</td>
                    </tr>
                  )
                })}
                <tr className="font-semibold">
                  <td className="py-2 px-2">{day === ALL_DAYS ? 'Event total' : 'Day total'}</td>
                  <td />
                  <td />
                  <td />
                  <td className="py-2 px-2 text-right tabular-nums">{sum.sales}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{sum.pairs}</td>
                  <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">{rm(sum.total)}</td>
                  <td />
                  <td />
                  <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">{rm(peopleRows.reduce((a, p) => a + Math.round(p.eligible * 100), 0) / 100)}</td>
                  <td />
                  <td className="py-2 px-2 text-right tabular-nums">RM{peopleRows.reduce((a, p) => a + p.bonus, 0)}</td>
                </tr>
              </tbody>
            </table>
            {!data.signin_log_ok && <p className="mt-2 text-[11px] text-amber-700">Sign-in log not available yet, so Joined shows the first sale of each day (marked "first sale").</p>}
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <select value={person} onChange={(e) => setPerson(e.target.value)} className="rounded-lg border border-gray-200 px-2 py-1.5 text-xs">
            <option value="all">Everyone</option>
            {people.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
          <span className="text-xs text-gray-400">{filtered.length} sale{filtered.length === 1 ? '' : 's'}{day === ALL_DAYS ? '' : ` on ${eventDayLabel(day)}`}{filtered.some((x) => x.voided_at) ? ' (incl. voided)' : ''}</span>
        </div>

        <div className="border border-gray-100 rounded-lg">
          <button onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen} className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left">
            <span className="flex items-center gap-2 text-sm font-semibold text-gray-900">
              {listOpen ? <ChevronDown size={14} className="text-gray-400" /> : <ChevronRight size={14} className="text-gray-400" />}
              Sales ({filtered.length})
            </span>
            <span className="text-xs text-gray-400">{listOpen ? 'Hide' : 'Show'}</span>
          </button>
          {listOpen && (
            <div className="border-t border-gray-100">
              {filtered.length === 0 ? <p className="px-3 py-3 text-sm text-gray-400">{data.sales.length ? 'No sales for this filter.' : 'No POS sales yet.'}</p> : (
                <>
                  <div className="divide-y divide-gray-50">
                    {filtered.slice(0, shown).map((sale) => (

                <div key={sale.id} className={cn(sale.voided_at && 'bg-gray-50')}>
                  <button onClick={() => setOpen(open === sale.id ? null : sale.id)} className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left">
                    <div className="flex items-center gap-2 min-w-0">
                      {open === sale.id ? <ChevronDown size={14} className="text-gray-400 shrink-0" /> : <ChevronRight size={14} className="text-gray-400 shrink-0" />}
                      <div className="min-w-0">
                        <p className={cn('text-sm font-medium text-gray-900', sale.voided_at && 'line-through text-gray-400')}>#{sale.sale_no} · {sale.staff_name} · {PAY[sale.payment_method]}</p>
                        <p className="text-xs text-gray-400">{timeMY(sale.created_at)} · {sale.pairs} pairs{sale.discount_label ? ` · ${sale.discount_label} −${rm(sale.discount_amount)}` : ''}{sale.voided_at ? ` · VOIDED: ${sale.void_reason ?? ''}` : ''}</p>
                      </div>
                    </div>
                    <span className={cn('text-sm font-semibold shrink-0', sale.voided_at && 'line-through text-gray-400')}>{rm(sale.total)}</span>
                  </button>
                  {open === sale.id && (
                    <div className="px-9 pb-3 space-y-1">
                      {sale.items.map((i, k) => (
                        <div key={k} className="flex justify-between text-xs text-gray-600">
                          <span>{i.qty} × {i.name} <span className="text-gray-400 font-mono">{i.sku}</span>{i.stock_qty !== i.qty ? ` (${i.stock_qty} from stock)` : ''}</span>
                          <span>{rm(i.qty * i.unit_price)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between text-xs text-gray-500 pt-1 border-t border-gray-100"><span>Subtotal</span><span>{rm(sale.subtotal)}</span></div>
                      {sale.discount_amount > 0 && <div className="flex justify-between text-xs text-gray-500"><span>{sale.discount_label}</span><span>−{rm(sale.discount_amount)}</span></div>}
                      {sale.payment_method === 'cash' && sale.cash_received != null && <div className="flex justify-between text-xs text-gray-500"><span>Cash received / change</span><span>{rm(sale.cash_received)} / {rm(sale.change ?? 0)}</span></div>}
                      <div className="flex justify-between text-xs text-gray-500"><span>Counts toward bonus</span><span>{rm(sale.bonus_eligible_amount)}</span></div>
                      {isActive && !sale.voided_at && (
                        <button onClick={() => voidSale(sale)} className="mt-2 flex items-center gap-1 text-xs text-red-600 hover:underline"><Ban size={12} /> Void sale</button>
                      )}
                    </div>
                  )}
                </div>
                    ))}
                  </div>
                  {filtered.length > shown && (
                    <div className="p-3 text-center">
                      <button onClick={() => setShown((n) => n + SALES_PAGE)} className="px-4 py-2 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 hover:bg-gray-50">
                        Show more ({Math.min(SALES_PAGE, filtered.length - shown)} of {filtered.length - shown} left)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Products sold by type — follows the same day chip as the Sales section. */}
      <ProductsSoldSection sales={data.sales} day={day} days={days} onDay={setDay} />
    </>
  )
}

/** Joined cell: one time (a day) or earliest – latest (whole event). "(first sale)" when no sign-in record. */
function joinedText(st: PersonRow | undefined, wholeEvent: boolean) {
  const fmt = (j: Join) => (
    <>{clockMY(j.at)}{j.source === 'first_sale' && <span className="text-[10px] text-gray-400"> (first sale)</span>}</>
  )
  if (!st || !st.joined_earliest) return <span className="text-gray-400">—</span>
  if (!wholeEvent || !st.joined_latest) return fmt(st.joined_earliest)
  return <>{fmt(st.joined_earliest)} – {fmt(st.joined_latest)}</>
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'good' }) {
  return (
    <div className={cn('rounded-lg p-3', tone === 'good' ? 'bg-green-50' : 'bg-gray-50')}>
      <p className="text-[11px] text-gray-500 font-medium">{label}</p>
      <p className="text-base font-bold text-gray-900 mt-0.5">{value}</p>
      {sub && <p className="text-[10px] text-gray-400 mt-0.5">{sub}</p>}
    </div>
  )
}
