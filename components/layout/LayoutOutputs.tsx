'use client'

// Event Layout Builder — the two outputs: Fixtures list and Stock list.
// Both export to CSV and print. "Load stock list into event stock" opens the
// event's existing Add stock flow pre-filled; nothing is added until ops confirms there.

import { Fragment } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Download, Printer, PackagePlus, AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fixturesCsv, stockCsv, basisLabel } from '@/lib/layout/format'
import { EVENT_SIZE_LABELS } from '@/lib/layout/event-size'
import type { AdminLayoutView } from '@/lib/layout/view-types'
import { eventStockPrefillKey } from '@/lib/layout/prefill'
import { ResponsiveTable } from '@/components/shared/mobile'

function download(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function LayoutOutputs({ view }: { view: AdminLayoutView }) {
  const router = useRouter()
  const out = view.outputs
  const slug = view.event.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()
  const eventClosed = view.event.status === 'closed'
  const stockRows = out.stock.flatMap((g) => g.rows).filter((r) => r.total > 0)

  function loadIntoEventStock() {
    if (stockRows.length === 0) { toast.error('The stock list is empty'); return }
    const lines = stockRows.map((r) => ({ product_id: r.product_id, quantity: r.total }))
    sessionStorage.setItem(eventStockPrefillKey(view.event.id), JSON.stringify(lines))
    router.push(`/admin/events/${view.event.id}#event-stock`)
  }

  return (
    <div className="space-y-4">
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #layout-print-area, #layout-print-area * { visibility: visible !important; }
          #layout-print-area { position: absolute; left: 0; top: 0; width: 100%; }
          #layout-print-area .print-hide { display: none !important; }
        }
      `}</style>

      <div className="flex flex-wrap items-center gap-2 print-hide">
        <button type="button" onClick={loadIntoEventStock} disabled={eventClosed || stockRows.length === 0}
          className="flex items-center gap-1.5 rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] disabled:opacity-40">
          <PackagePlus size={14} /> Load stock list into event stock
        </button>
        <button type="button" onClick={() => download(`${slug}-fixtures.csv`, fixturesCsv(out))}
          className="flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold hover:bg-gray-200"><Download size={14} /> Fixtures CSV</button>
        <button type="button" onClick={() => download(`${slug}-stock.csv`, stockCsv(out))}
          className="flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold hover:bg-gray-200"><Download size={14} /> Stock CSV</button>
        <button type="button" onClick={() => window.print()}
          className="flex items-center gap-1.5 rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold hover:bg-gray-200"><Printer size={14} /> Print</button>
        {eventClosed && <p className="text-[11px] text-gray-500">The event is closed, so stock cannot be loaded.</p>}
      </div>

      {out.warnings.length > 0 && (
        <div className="print-hide space-y-1">
          {out.warnings.map((w) => (
            <p key={w} className="flex items-start gap-2 text-xs text-amber-900"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> {w}</p>
          ))}
        </div>
      )}

      <div id="layout-print-area" className="space-y-4">
        <section className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 overflow-x-auto">
          <h3 className="text-sm font-semibold text-gray-900">Fixtures</h3>
          <p className="text-[11px] text-gray-500 mb-3">{view.event.name}. Used in this layout against what we own.</p>
          <ResponsiveTable stickyFirstColumn><table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-500">
                <th className="text-left py-2 font-semibold">Fixture</th>
                <th className="text-center py-2 font-semibold">Used</th>
                <th className="text-center py-2 font-semibold">Owned</th>
                <th className="text-left py-2 font-semibold">Status</th>
                <th className="text-right py-2 font-semibold">Hooks</th>
                <th className="text-right py-2 font-semibold">Pairs each</th>
                <th className="text-left py-2 font-semibold">Accessories</th>
              </tr>
            </thead>
            <tbody>
              {out.fixtures.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-xs text-gray-400">No fixtures in the library yet.</td></tr>}
              {out.fixtures.map((f) => (
                <Fragment key={f.fixture_id}>
                <tr className="border-b border-gray-50">
                  <td className="py-2 font-medium text-gray-900">{f.name}</td>
                  <td className="py-2 text-center">{f.used}</td>
                  <td className="py-2 text-center">{f.owned}</td>
                  <td className="py-2">{f.over
                    ? <span className="text-xs font-semibold text-amber-700">Over: {f.used - f.owned} more than owned</span>
                    : <span className="text-xs text-gray-500">OK</span>}
                    {f.patches_used > 0 && <span className="block text-[11px] text-gray-500">Patches listed ({f.patches_used})</span>}
                  </td>
                  <td className="py-2 text-right">{f.hooks ?? '—'}</td>
                  <td className="py-2 text-right">{f.capacity}</td>
                  <td className="py-2 text-xs text-gray-600">{f.accessories.length ? f.accessories.map((a) => `${a.qty} ${a.item.toLowerCase()}`).join(', ') : '—'}</td>
                </tr>
                {f.maths && (
                  <tr className="border-b border-gray-50">
                    <td colSpan={7} className="pb-2 pt-0 text-[11px] text-gray-500">{f.maths}</td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table></ResponsiveTable>
          {out.accessories.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-semibold text-gray-700 mb-1">Accessories to bring (total)</p>
              <div className="flex flex-wrap gap-2">
                {out.accessories.map((a) => (
                  <span key={a.item} className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-800">{a.item}: <strong>{a.qty}</strong></span>
                ))}
              </div>
            </div>
          )}
          {out.patches.fixtures > 0 && (
            <p className="mt-3 text-xs text-gray-600">Patches are listed on {out.patches.fixtures} fixture{out.patches.fixtures === 1 ? '' : 's'}, with no count (as on the POS).</p>
          )}
        </section>

        <section className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 overflow-x-auto">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-gray-900">Stock to bring, by type and colour</h3>
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-700">
              Event size: {EVENT_SIZE_LABELS[out.formula.event_size]}
            </span>
          </div>
          <div className="mt-2 mb-3 rounded-lg bg-gray-50 p-3 text-[11px] text-gray-700 space-y-1">
            <p><strong>Display</strong> = pairs per colour, summed over every fixture that carries the colour. On a pegboard rack, pairs = hooks × pairs per hook. Size does not change display.</p>
            <p><strong>Backup</strong> = pairs per day × event days × backup multiplier, rounded up.</p>
            <p>Pairs per day = pairs sold at past events ÷ the event days they cover, scaled to this event&apos;s size. A colour with no history uses the average for its type.</p>
            <p className="font-semibold text-gray-800">Backup method: {out.formula.size_method.text}</p>
            <p><strong>Total to bring</strong> = display + backup, rounded up to the nearest 10 pairs for packing (the extra pairs go on backup).</p>
            <p className="pt-1 text-gray-600">
              This event: <strong>{out.formula.event_days}</strong> day{out.formula.event_days === 1 ? '' : 's'} · Past event days (POS history): <strong>{out.formula.past_event_days}</strong> · Size multiplier: <strong>{out.formula.size_multiplier}</strong> · Backup multiplier: <strong>{view.layout.content.backup_multiplier}</strong>
            </p>
          </div>
          <ResponsiveTable stickyFirstColumn><table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-500">
                <th className="text-left py-2 font-semibold">SKU</th>
                <th className="text-left py-2 font-semibold">Colour</th>
                <th className="text-right py-2 font-semibold">Display</th>
                <th className="text-right py-2 font-semibold">Backup</th>
                <th className="text-right py-2 font-semibold">Total to bring</th>
                <th className="text-left py-2 font-semibold pl-3">Backup basis</th>
              </tr>
            </thead>
            <tbody>
              {out.stock.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-xs text-gray-400">No colours in the layout yet.</td></tr>}
              {out.stock.map((g) => (
                <StockGroupRows key={g.type} group={g} />
              ))}
              {out.stock.length > 0 && (
                <tr className="border-t-2 border-[#0A0A0A] font-bold">
                  <td colSpan={2} className="py-2">Grand total</td>
                  <td className="py-2 text-right">{out.totals.display}</td>
                  <td className="py-2 text-right">{out.totals.backup}</td>
                  <td className="py-2 text-right">{out.totals.total}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table></ResponsiveTable>
          <p className="mt-3 text-[11px] text-gray-500">Patches are not on this list: they have no stock and are not loaded into event stock.</p>
        </section>
      </div>
    </div>
  )
}

function StockGroupRows({ group }: { group: AdminLayoutView['outputs']['stock'][number] }) {
  return (
    <>
      <tr className="bg-gray-50">
        <td colSpan={6} className="py-1.5 px-2 text-xs font-bold uppercase tracking-wide text-gray-700">{group.label}</td>
      </tr>
      {group.rows.map((r) => (
        <tr key={r.product_id} className="border-b border-gray-50">
          <td className="py-2 font-mono text-xs">{r.sku}</td>
          <td className="py-2 text-gray-800">{r.name.split(' - ').slice(-1)[0]}</td>
          <td className="py-2 text-right">{r.display}</td>
          <td className="py-2 text-right">{r.backup}</td>
          <td className="py-2 text-right font-semibold">{r.total}</td>
          <td className={cn('py-2 pl-3 text-[11px]', r.basis === 'none' ? 'text-amber-700' : 'text-gray-500')}>{basisLabel(r.basis)}</td>
        </tr>
      ))}
      <tr className="text-xs font-semibold text-gray-700">
        <td colSpan={2} className="py-1.5 text-right pr-2">{group.label} subtotal</td>
        <td className="py-1.5 text-right">{group.display}</td>
        <td className="py-1.5 text-right">{group.backup}</td>
        <td className="py-1.5 text-right">{group.total}</td>
        <td />
      </tr>
    </>
  )
}
