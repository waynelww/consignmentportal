'use client'

// Event close report: the whole event on one printable page, with a CSV download.
// Reads live data from the event's existing APIs and builds the report in
// lib/events/close-report.ts. Nothing is stored. Admin / ops only.
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { ArrowLeft, Download, Printer } from 'lucide-react'
import { buildCloseReport, closeReportCsv, daysBetween, type CloseReportInput, type ReportItem, type ReportLoss, type ReportPackLine, type ReportPersonDay, type ReportSale, type ReportWriteoff } from '@/lib/events/close-report'
import { fmtRM } from '@/lib/events/target-calc'
import { PHOTO_STAGE_LABEL, type PhotoStage } from '@/lib/layout/pack-photos'
import { cn } from '@/lib/utils'

/* eslint-disable @typescript-eslint/no-explicit-any */
async function getJson(url: string): Promise<any | null> {
  const r = await fetch(url).catch(() => null)
  if (!r || !r.ok) return null
  return r.json().catch(() => null)
}
const money = (n: number | null | undefined) => (n == null ? '—' : fmtRM(n))
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

const PRINT_CSS = `
@media print {
  body * { visibility: hidden !important; }
  .report-print, .report-print * { visibility: visible !important; }
  .report-print { position: absolute; left: 0; top: 0; width: 100%; padding: 0 !important; box-shadow: none !important; }
  .no-print { display: none !important; }
  .report-print section { break-inside: avoid; }
}`

export default function EventReportPage() {
  const { eventId } = useParams<{ eventId: string }>()
  const [input, setInput] = useState<CloseReportInput | null>(null)
  const [photos, setPhotos] = useState<{ id: string; stage: PhotoStage; url: string | null; created_at: string }[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      const [ev, pos, wo, layout, ph, sim] = await Promise.all([
        getJson(`/api/events/${eventId}`),
        getJson(`/api/events/${eventId}/pos-sales`),
        getJson(`/api/events/${eventId}/writeoffs`),
        getJson(`/api/events/${eventId}/layout`),
        getJson(`/api/events/${eventId}/pack/photos`),
        getJson(`/api/event-history/similar?eventId=${eventId}`),
      ])
      if (!alive) return
      if (!ev?.event || !pos?.summary) { setError('This event report could not be loaded. Check the event exists and you are signed in as admin or ops.'); return }

      const event = ev.event
      const summary = pos.summary
      const sales: ReportSale[] = (pos.sales ?? []).map((s: any) => ({
        id: s.id, staff_id: s.staff_id, staff_name: s.staff_name, event_day: s.event_day, total: Number(s.total),
        voided_at: s.voided_at ?? null, discount_amount: Number(s.discount_amount ?? 0), discount_label: s.discount_label ?? null,
        payment_method: s.payment_method,
        items: (s.items ?? []).map((i: any) => ({
          product_id: i.product_id, sku: i.sku, name: i.name, qty: Number(i.qty), stock_qty: Number(i.stock_qty ?? 0),
          unit_price: Number(i.unit_price), category: i.category ?? null, image_url: i.image_url ?? null, is_pair: !!i.is_pair,
        })),
      }))
      const personDays: ReportPersonDay[] = (pos.by_person_day ?? []).map((g: any) => ({
        staff_id: g.staff_id, name: g.name, day: g.day, total: Number(g.total), tier: (g.tier ?? 0) as 0 | 1 | 2 | 3, bonus: Number(g.bonus ?? 0),
      }))
      const writeoffs: ReportWriteoff[] = (wo?.rows ?? []).map((w: any) => ({
        event_day: w.event_day, staff: w.staff ?? '', sku: w.sku, name: w.name, qty: Number(w.qty), reason_label: w.reason_label, voided: !!w.voided_at,
      }))
      const items: ReportItem[] = (ev.items ?? []).map((i: any) => ({
        sku: i.product?.sku ?? '', name: i.product?.name ?? '',
        added: Number(i.quantity_added ?? 0), sold_pos: Number(i.quantity_sold_pos ?? 0), sold_outside: Number(i.quantity_sold_outside ?? 0),
        removed: Number(i.quantity_removed ?? 0), written_off: Number(i.quantity_written_off ?? 0),
        returned: i.quantity_returned == null ? null : Number(i.quantity_returned), left: Number(i.quantity_left ?? 0),
      }))
      // Packing: the layout's checklist (if the event has a layout).
      const cl = layout?.checklist
      const lines: ReportPackLine[] = (cl?.lines ?? []).map((l: any) => ({
        name: l.name, needed: Number(l.needed), returned: l.counts?.packed_back ? Number(l.counts.packed_back.qty) : null,
        missing: l.missing == null ? null : Number(l.missing),
      }))
      const losses: ReportLoss[] = (cl?.losses?.confirmed ?? []).map((l: any) => ({ name: l.name, qty: Number(l.qty), reason: l.reason, by: l.by ?? null, at: l.at }))
      const hasPack = (layout?.version ?? 0) > 0 && lines.length > 0
      const simView = sim?.test_event ? null : sim?.view ?? null
      setPhotos(Array.isArray(ph?.photos) ? ph.photos : [])

      const days = daysBetween(event.start_date, event.end_date)
      setInput({
        eventName: event.name,
        status: event.status,
        isTest: !!event.is_test,
        days,
        sales,
        personDays,
        fixedCost: summary.event_costs ?? null,
        profitUnlock: Number(summary.profit_unlock_amount ?? 1000),
        mvp: summary.mvp ? { staff_id: summary.mvp.staff_id, name: summary.mvp.name, average: summary.mvp.average, days: summary.mvp.days } : null,
        mvpReward: Number(summary.mvp?.reward ?? 100),
        writeoffs,
        items,
        pack: hasPack ? { lines, losses } : null,
        photos: ph?.available === false ? null : { out: ph?.counts?.out ?? 0, back: ph?.counts?.back ?? 0 },
        similar: simView && !simView.empty && simView.range
          ? { count: simView.count ?? 0, low: simView.range.low, high: simView.range.high, median: simView.range.mid }
          : null,
      })
    })().catch(() => { if (alive) setError('Could not load the report.') })
    return () => { alive = false }
  }, [eventId])

  const report = useMemo(() => (input ? buildCloseReport(input) : null), [input])

  function downloadCsv() {
    if (!input || !report) return
    const blob = new Blob([closeReportCsv(input, report)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `event-report-${(input.eventName || 'event').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (error) return <div className="max-w-4xl py-12 text-center text-sm text-red-600">{error}</div>
  if (!input || !report) return <div className="max-w-4xl py-12 text-center text-sm text-gray-400">Loading the report…</div>

  const h = report.headline
  const similarText = h.similar && h.similar.count > 0
    ? `${money(h.similar.low)} – ${money(h.similar.high)} (median ${money(h.similar.median)}, ${h.similar.count} similar events)`
    : 'No similar past events to compare with'
  const positionText = h.similarPosition === 'below' ? 'Below the range'
    : h.similarPosition === 'above' ? 'Above the range'
    : h.similarPosition === 'within' ? 'Within the range' : null

  return (
    <div className="max-w-4xl space-y-4">
      <style dangerouslySetInnerHTML={{ __html: PRINT_CSS }} />

      <div className="no-print flex items-center justify-between gap-2 flex-wrap">
        <Link href={`/admin/events/${eventId}`} className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-800">
          <ArrowLeft size={14} /> Back to event
        </Link>
        <div className="flex gap-2">
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium hover:bg-gray-50">
            <Printer size={14} /> Print
          </button>
          <button type="button" onClick={downloadCsv} className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFD700] px-3 py-2 text-sm font-semibold text-gray-900 hover:bg-[#f0cb00]">
            <Download size={14} /> Download CSV
          </button>
        </div>
      </div>

      <div className="report-print space-y-4">
        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-semibold text-gray-900">{input.eventName} — close report</h2>
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold uppercase text-gray-600">{input.status}</span>
            {input.isTest && <span className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">TEST — counts on this page only</span>}
          </div>
          <p className="mt-1 text-xs text-gray-500">{input.days.length ? `${shortDay(input.days[0])} – ${shortDay(input.days[input.days.length - 1])}` : ''} · live figures from the event's own records</p>
        </section>

        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">Headline</h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-gray-500">Total sales</dt><dd className="text-lg font-bold tabular-nums">{money(h.totalSales)}</dd></div>
            <div><dt className="text-xs text-gray-500">Pairs sold</dt><dd className="text-lg font-bold tabular-nums">{h.pairs}</dd></div>
            <div><dt className="text-xs text-gray-500">Fixed cost</dt><dd className="font-semibold tabular-nums">{money(h.fixedCost)}</dd></div>
            <div><dt className="text-xs text-gray-500">Profit (sales − fixed cost)</dt><dd className={cn('font-semibold tabular-nums', (h.profit ?? 0) < 0 && 'text-red-700')}>{money(h.profit)}</dd></div>
            <div><dt className="text-xs text-gray-500">Team goal</dt><dd className="font-semibold tabular-nums">{money(h.teamGoal)}</dd></div>
            <div><dt className="text-xs text-gray-500">Team goal reached</dt>
              <dd className="font-semibold">{h.goalReached == null ? '—' : h.goalReached ? `Yes${h.goalDay ? ` · ${shortDay(h.goalDay)}` : ''}` : 'No'}</dd></div>
            <div className="col-span-2"><dt className="text-xs text-gray-500">Similar past events</dt>
              <dd className="font-semibold">{similarText}{positionText ? ` · ${positionText}` : ''}</dd></div>
          </dl>
        </section>

        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">By day</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500"><th className="py-1.5 font-medium">Day</th><th className="py-1.5 text-right font-medium">Sales</th><th className="py-1.5 text-right font-medium">Crew</th><th className="py-1.5 text-right font-medium">Sales per crew</th></tr></thead>
              <tbody>
                {report.byDay.map((d) => (
                  <tr key={d.day} className="border-t border-gray-100">
                    <td className="py-1.5">{shortDay(d.day)}</td>
                    <td className="py-1.5 text-right tabular-nums">{money(d.sales)}</td>
                    <td className="py-1.5 text-right tabular-nums">{d.crew}</td>
                    <td className="py-1.5 text-right tabular-nums">{money(d.perCrew)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">Part-timers</h3>
          <p className="text-xs text-gray-500">Bonus per day uses the tiers on each day. The MVP reward is separate from bonus.</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500">
                <th className="py-1.5 font-medium">Name</th><th className="py-1.5 text-right font-medium">Days</th><th className="py-1.5 text-right font-medium">Total</th>
                <th className="py-1.5 text-right font-medium">Avg / day</th><th className="py-1.5 text-left font-medium">Best day</th>
                <th className="py-1.5 text-right font-medium">Bonus</th><th className="py-1.5 text-right font-medium">MVP</th><th className="py-1.5 text-right font-medium">Payable</th>
              </tr></thead>
              <tbody>
                {report.partTimers.map((p) => (
                  <tr key={p.name + p.total} className="border-t border-gray-100 align-top">
                    <td className="py-1.5 font-medium">{p.name}</td>
                    <td className="py-1.5 text-right tabular-nums">{p.daysWorked}</td>
                    <td className="py-1.5 text-right tabular-nums">{money(p.total)}</td>
                    <td className="py-1.5 text-right tabular-nums">{money(p.averagePerDay)}</td>
                    <td className="py-1.5">{p.bestDay ? `${shortDay(p.bestDay.day)} · ${money(p.bestDay.total)}` : '—'}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {money(p.bonusTotal)}
                      {p.bonusPerDay.length > 0 && <div className="text-[11px] text-gray-500">{p.bonusPerDay.map((b) => `${shortDay(b.day)} ${money(b.bonus)}`).join(' · ')}</div>}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{p.mvpReward ? money(p.mvpReward) : '—'}</td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">{money(p.payable)}</td>
                  </tr>
                ))}
                {report.partTimers.length === 0 && <tr><td colSpan={8} className="py-3 text-center text-gray-400">No sales yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm">Total bonus payable <strong className="tabular-nums">{money(report.bonusTotal)}</strong>{report.mvpPayable ? <> · MVP <strong>{report.mvpPayable.name}</strong> {money(report.mvpPayable.reward)}</> : null}</p>
        </section>

        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">Stock</h3>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold text-gray-600">Pairs sold by type</p>
              <ul className="mt-1 text-sm">
                {report.stock.types.map((t) => <li key={t.label} className="flex justify-between border-t border-gray-100 py-1"><span>{t.label}</span><span className="tabular-nums">{t.qty}</span></li>)}
                {report.stock.types.length === 0 && <li className="text-gray-400">No sales yet.</li>}
              </ul>
            </div>
            <div>
              <p className="text-xs font-semibold text-gray-600">Top 10 colours sold</p>
              <ol className="mt-1 text-sm">
                {report.stock.topColours.map((c, i) => <li key={c.sku + c.colour} className="flex justify-between border-t border-gray-100 py-1"><span>{i + 1}. {c.colour} <span className="text-gray-400">{c.sku}</span></span><span className="tabular-nums">{c.qty}</span></li>)}
                {report.stock.topColours.length === 0 && <li className="text-gray-400">No sales yet.</li>}
              </ol>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
            <div><p className="text-xs text-gray-500">Added</p><p className="font-semibold tabular-nums">{report.stock.totals.added}</p></div>
            <div><p className="text-xs text-gray-500">Sold</p><p className="font-semibold tabular-nums">{report.stock.totals.sold}</p></div>
            <div><p className="text-xs text-gray-500">Written off</p><p className="font-semibold tabular-nums">{report.stock.totals.writtenOff}</p></div>
            <div><p className="text-xs text-gray-500">Backup came back</p><p className="font-semibold tabular-nums">{report.stock.totals.returned}</p></div>
            <div><p className="text-xs text-gray-500">Unsold, left in event stock</p><p className="font-semibold tabular-nums">{report.stock.totals.left}</p></div>
          </div>
          <p className="mt-2 text-xs text-gray-500">Event stock only. Office (HQ) stock is never read or changed. Full SKU list in the CSV.</p>
          <p className="mt-3 text-sm">Write-offs: <strong>{report.writeoffs.qty}</strong> pair{report.writeoffs.qty === 1 ? '' : 's'} in {report.writeoffs.entries} entr{report.writeoffs.entries === 1 ? 'y' : 'ies'}{report.writeoffs.byPerson.length ? ` · ${report.writeoffs.byPerson.map((w) => `${w.name} ${w.qty}`).join(' · ')}` : ''}</p>
        </section>

        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">Packing</h3>
          {!report.packing ? (
            <p className="mt-2 text-sm text-gray-500">No packing checklist for this event.</p>
          ) : (
            <div className="mt-3 grid gap-4 sm:grid-cols-2 text-sm">
              <div>
                <p className="text-xs font-semibold text-gray-600">Missing on pack-back</p>
                <ul className="mt-1">
                  {report.packing.missingOnBack.map((l) => <li key={l.name} className="flex justify-between border-t border-gray-100 py-1"><span>{l.name}</span><span className="tabular-nums">{l.missing} of {l.needed}</span></li>)}
                  {report.packing.missingOnBack.length === 0 && <li className="text-gray-400">Nothing missing.</li>}
                </ul>
              </div>
              <div>
                <p className="text-xs font-semibold text-gray-600">Confirmed losses</p>
                <ul className="mt-1">
                  {report.packing.losses.map((l, i) => <li key={`${l.name}-${i}`} className="border-t border-gray-100 py-1"><span>{l.name} · {l.qty}</span> <span className="text-xs text-gray-500">{l.reason}</span></li>)}
                  {report.packing.losses.length === 0 && <li className="text-gray-400">None confirmed.</li>}
                </ul>
              </div>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">Photos</h3>
          {(['out', 'back'] as PhotoStage[]).map((stage) => {
            const list = photos.filter((p) => p.stage === stage)
            return (
              <div key={stage} className="mt-3">
                <p className="text-xs font-semibold text-gray-600">{PHOTO_STAGE_LABEL[stage]} · {list.length}</p>
                {list.length > 0 && (
                  <div className="mt-1 grid grid-cols-4 gap-2 sm:grid-cols-6">
                    {list.map((p) => (
                      p.url
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img key={p.id} src={p.url} alt="" className="aspect-square w-full rounded object-cover" />
                        : <div key={p.id} className="aspect-square rounded bg-gray-100" />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          <p className="mt-3 text-[11px] text-gray-400">Photo links expire after 10 minutes; reload the page to see them again.</p>
        </section>
      </div>
    </div>
  )
}
