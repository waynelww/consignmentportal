'use client'

// Public view-only layout page (no login). Read-only picture (zoomable, works
// on a phone), the fixtures list and the stock list, and the "Changed after
// final" banner. Always shows the latest version.

import { useEffect, useMemo, useState } from 'react'
import { ZoomIn, ZoomOut, Loader2 } from 'lucide-react'
import { cn, formatMYDate } from '@/lib/utils'
import { LayoutCanvas, canvasDataFor } from './LayoutCanvas'
import { buildDefs } from './defs'
import { View3D } from './View3D'
import { ShareChecklist } from './ShareChecklist'
import { formatMeasure } from '@/lib/layout/format'
import type { PublicLayoutView } from '@/lib/layout/view-types'

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })
}

export function LayoutShareView({ token }: { token: string }) {
  const [data, setData] = useState<PublicLayoutView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(360)

  useEffect(() => {
    let alive = true
    fetch(`/api/layout-view/${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}))
        if (!alive) return
        if (!r.ok) setError(r.status === 404 ? 'This link is not valid any more. Ask Xocks for a new one.' : (body.error ?? 'Could not load the layout.'))
        else setData(body as PublicLayoutView)
      })
      .catch(() => { if (alive) setError('Could not reach the server. Check your connection and reload.') })
    return () => { alive = false }
  }, [token])

  useEffect(() => {
    const update = () => setWidth(Math.min(window.innerWidth - 32, 1100))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  const defs = useMemo(() => buildDefs(data?.fixtures ?? []), [data])
  const canvas = useMemo(() => {
    if (!data) return null
    const base = Math.max(10, Math.min(36, Math.floor((width - 24) / Math.max(1, data.outputs.grid.w))))
    const colourCategory = new Map(data.colours.map((c) => [c.id, c.category ?? 'other']))
    return { ...canvasDataFor(data.content, defs, null, data.hook_pairs, (pid) => colourCategory.get(pid) ?? 'other'), px: Math.round(base * zoom) }
  }, [data, defs, width, zoom])

  if (error) {
    return <main className="min-h-screen bg-white p-6 text-center text-sm text-gray-700"><p className="mt-16">{error}</p></main>
  }
  if (!data || !canvas) {
    return <main className="flex min-h-screen items-center justify-center gap-2 bg-white text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading layout…</main>
  }

  const out = data.outputs

  return (
    <main className="xcms-touch min-h-screen bg-gray-50 pb-12 text-gray-900">
      <div className="mx-auto max-w-5xl space-y-5 p-4">
        <header className="space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Event layout · view only</p>
          <h1 className="text-xl font-bold">{data.event.name}</h1>
          <p className="text-xs text-gray-600">
            {formatMYDate(data.event.start_date)}{data.event.end_date && data.event.end_date !== data.event.start_date ? ` – ${formatMYDate(data.event.end_date)}` : ''}
            {' · '}{out.formula.event_days} day{out.formula.event_days === 1 ? '' : 's'}
            {' · '}<span className={cn('rounded px-1.5 py-0.5 font-semibold', data.status === 'final' ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-200 text-gray-800')}>{data.status === 'final' ? 'Final' : 'Draft'}</span>
            {data.status === 'final' && data.final_at ? ` marked ${formatMYDate(data.final_at)}` : ''}
            {' · '}version {data.version}{data.updated_at ? `, updated ${when(data.updated_at)}` : ''}
          </p>
        </header>

        {data.changes_after_final.length > 0 && (
          <section className="rounded-xl border border-amber-300 bg-amber-50 p-4">
            <p className="text-sm font-semibold text-amber-900">Changed after final</p>
            <ul className="mt-2 space-y-1.5 text-xs text-amber-950">
              {data.changes_after_final.map((c, i) => (
                <li key={`${c.changed_at}-${i}`}>
                  <span className="font-semibold">{when(c.changed_at)}</span> · {c.description}
                  {c.reason && <span className="italic text-amber-800"> — {c.reason}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="rounded-xl bg-white p-4 shadow-sm">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Booth layout</h2>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.25).toFixed(2)))} aria-label="Zoom out" className="rounded-lg bg-gray-100 p-2"><ZoomOut size={15} /></button>
              <button type="button" onClick={() => setZoom(1)} className="rounded-lg bg-gray-100 px-2 py-1 text-xs">{Math.round(zoom * 100)}%</button>
              <button type="button" onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))} aria-label="Zoom in" className="rounded-lg bg-gray-100 p-2"><ZoomIn size={15} /></button>
            </div>
          </div>
          <p className="mb-2 text-[11px] text-gray-500">
            Booth {formatMeasure(data.content.booth.width, data.content.booth.unit)} × {formatMeasure(data.content.booth.depth, data.content.booth.unit)}
            {' · '}grid square {formatMeasure(data.content.cell.size, data.content.cell.unit)}. Scroll or zoom to see every fixture.
          </p>
          <div className="overflow-auto rounded-lg bg-gray-50 p-3" style={{ maxHeight: '70vh' }}>
            <LayoutCanvas grid={canvas.grid} cell={canvas.px} items={canvas.items} zones={canvas.zones} ghost={null} readOnly />
          </div>
        </section>

        <section className="rounded-xl bg-white p-4 shadow-sm">
          <h2 className="mb-2 text-sm font-semibold">3D view</h2>
          <View3D content={data.content} fixtures={data.fixtures} colours={data.colours} eventName={data.event.name} photos="off" hookPairs={data.hook_pairs} />
        </section>

        <section className="rounded-xl bg-white p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold">Packing checklist</h2>
          <ShareChecklist token={token} initial={data.checklist} stageKeys={data.stage_keys} photoCounts={data.photo_counts} />
        </section>

        <section className="overflow-x-auto rounded-xl bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold">Fixtures</h2>
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-500">
                <th className="py-2 text-left font-semibold">Fixture</th>
                <th className="py-2 text-center font-semibold">Used</th>
                <th className="py-2 text-center font-semibold">Owned</th>
                <th className="py-2 text-right font-semibold">Pairs each</th>
              </tr>
            </thead>
            <tbody>
              {out.fixtures.length === 0 && <tr><td colSpan={4} className="py-4 text-center text-xs text-gray-400">No fixtures placed.</td></tr>}
              {out.fixtures.filter((f) => f.used > 0).map((f) => (
                <tr key={f.fixture_id} className="border-b border-gray-50">
                  <td className="py-2">{f.name}</td>
                  <td className="py-2 text-center">{f.used}</td>
                  <td className="py-2 text-center">{f.owned}</td>
                  <td className="py-2 text-right">{f.capacity}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {out.accessories.length > 0 && (
            <p className="mt-3 text-xs text-gray-700"><strong>Accessories:</strong> {out.accessories.map((a) => `${a.qty} ${a.item.toLowerCase()}`).join(', ')}</p>
          )}
          {out.patches.fixtures > 0 && <p className="mt-1 text-xs text-gray-600">Patches are listed on {out.patches.fixtures} fixture{out.patches.fixtures === 1 ? '' : 's'}, with no count.</p>}
        </section>

        <section className="overflow-x-auto rounded-xl bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold">Stock to bring</h2>
          <p className="mt-1 text-[11px] text-gray-500">Total to bring = display + backup. Backup = pairs per day × {out.formula.event_days} event day{out.formula.event_days === 1 ? '' : 's'} × backup multiplier {data.content.backup_multiplier}, rounded up.</p>
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-500">
                <th className="py-2 text-left font-semibold">SKU</th>
                <th className="py-2 text-left font-semibold">Colour</th>
                <th className="py-2 text-right font-semibold">Display</th>
                <th className="py-2 text-right font-semibold">Backup</th>
                <th className="py-2 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {out.stock.length === 0 && <tr><td colSpan={5} className="py-4 text-center text-xs text-gray-400">No colours yet.</td></tr>}
              {out.stock.map((g) => (
                <StockGroupBlock key={g.type} label={g.label} rows={g.rows} subtotal={[g.display, g.backup, g.total]} />
              ))}
              {out.stock.length > 0 && (
                <tr className="border-t-2 border-[#0A0A0A] font-bold">
                  <td colSpan={2} className="py-2">Grand total</td>
                  <td className="py-2 text-right">{out.totals.display}</td>
                  <td className="py-2 text-right">{out.totals.backup}</td>
                  <td className="py-2 text-right">{out.totals.total}</td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  )
}

function StockGroupBlock({ label, rows, subtotal }: { label: string; rows: PublicLayoutView['outputs']['stock'][number]['rows']; subtotal: number[] }) {
  return (
    <>
      <tr className="bg-gray-50"><td colSpan={5} className="px-2 py-1.5 text-xs font-bold uppercase tracking-wide text-gray-700">{label}</td></tr>
      {rows.map((r) => (
        <tr key={r.product_id} className="border-b border-gray-50">
          <td className="py-2 font-mono text-xs">{r.sku}</td>
          <td className="py-2">{r.name.split(' - ').slice(-1)[0]}</td>
          <td className="py-2 text-right">{r.display}</td>
          <td className="py-2 text-right">{r.backup}</td>
          <td className="py-2 text-right font-semibold">{r.total}</td>
        </tr>
      ))}
      <tr className="text-xs font-semibold text-gray-700">
        <td colSpan={2} className="py-1.5 pr-2 text-right">{label} subtotal</td>
        <td className="py-1.5 text-right">{subtotal[0]}</td>
        <td className="py-1.5 text-right">{subtotal[1]}</td>
        <td className="py-1.5 text-right">{subtotal[2]}</td>
      </tr>
    </>
  )
}
