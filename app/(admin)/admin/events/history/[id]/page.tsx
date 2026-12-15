import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/server'
import { requireHistoryAdmin } from '@/lib/event-history/page-access'
import { editableFields } from '@/lib/event-history/edit'
import { loadTestEventIds, isTestEvent } from '@/lib/events/test-events'
import { profit, salesPerDay, normalizeCategory, round2 } from '@/lib/event-history/rules'
import { HistoryEditForm } from '@/components/events/history-edit-form'
import { HistoryResyncButton } from '@/components/events/history-resync-button'

export const dynamic = 'force-dynamic'
const fmt2 = (n: number) => 'RM' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default async function EventHistoryDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireHistoryAdmin()
  const { id } = await params
  const svc = await createServiceClient()
  const { data: row } = await svc.from('event_history').select('*').eq('id', id).maybeSingle()
  if (!row) notFound()
  // A test event's row is not history: it is not shown here (events.is_test).
  if (isTestEvent(await loadTestEventIds(svc), row.event_id)) notFound()

  const { data: items } = await svc
    .from('event_history_items')
    .select('sku, qty, net_sales, is_pair, product_id, products(color, category)')
    .eq('history_id', id)
  const { data: logs } = await svc.from('event_history_log').select('*').eq('history_id', id).order('created_at', { ascending: false }).limit(20)

  const sales = Number(row.sales)
  const rental = Number(row.rental), ptCost = Number(row.pt_cost), ftCost = Number(row.ft_cost), delivery = Number(row.delivery)
  const shopify = row.shopify_sales == null ? null : Number(row.shopify_sales)
  const diff = shopify == null ? null : round2(shopify - sales)
  const edits = new Set(editableFields(row.source))

  // Top colours: pairs by colour, grouped by sock type (products.category).
  const byType = new Map<string, Map<string, number>>()
  const unmatched: { sku: string; qty: number; net: number }[] = []
  for (const it of items ?? []) {
    const p = it.products as unknown as { color: string | null; category: string | null } | null
    if (!it.product_id || !p) { unmatched.push({ sku: it.sku, qty: it.qty, net: Number(it.net_sales) }); continue }
    if (!it.is_pair) continue
    const type = p.category ?? 'other'
    const colour = p.color ?? 'No colour'
    const m = byType.get(type) ?? new Map<string, number>()
    m.set(colour, (m.get(colour) ?? 0) + it.qty)
    byType.set(type, m)
  }

  const fields: { key: string; label: string; value: number }[] = [
    { key: 'sales', label: 'Sales', value: sales },
    { key: 'rental', label: 'Rental', value: rental },
    { key: 'pt_cost', label: 'Part-timer pay', value: ptCost },
    { key: 'ft_cost', label: 'Full-timer fixed', value: ftCost },
    { key: 'delivery', label: 'Delivery', value: delivery },
  ]
  const profitValue = profit({ sales, rental, pt_cost: ptCost, ft_cost: ftCost, delivery })

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin/events/history" className="tap text-sm text-gray-500 hover:underline">← Event history</Link>
          <h2 className="text-lg font-semibold text-gray-900 mt-1">{row.name}</h2>
          <p className="text-xs text-gray-500">{row.start_date} – {row.end_date} · {row.days} days · {normalizeCategory(row.category)} · source {row.source}</p>
        </div>
        {row.shopify_location_id && <HistoryResyncButton id={row.id} />}
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <section className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-2">Sheet figures (used for profit)</h3>
          <dl className="text-sm space-y-1">
            {fields.map((f) => <div key={f.key} className="flex justify-between"><dt className="text-gray-600">{f.label}</dt><dd className="tabular-nums">{fmt2(f.value)}</dd></div>)}
            <div className="flex justify-between border-t pt-1 font-semibold"><dt>Profit</dt><dd className={`tabular-nums ${profitValue < 0 ? 'text-red-600' : ''}`}>{fmt2(profitValue)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-600">Sales per day</dt><dd className="tabular-nums">{fmt2(salesPerDay(sales, row.days))}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-600">Pairs</dt><dd className="tabular-nums">{row.pairs}</dd></div>
          </dl>
        </section>
        <section className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-2">Shopify (read-only)</h3>
          {shopify == null ? <p className="text-sm text-gray-500">No Shopify mapping for this event.</p> : (
            <dl className="text-sm space-y-1">
              <div className="flex justify-between"><dt className="text-gray-600">Shopify sales</dt><dd className="tabular-nums">{fmt2(shopify)}</dd></div>
              <div className="flex justify-between"><dt className="text-gray-600">Sheet sales</dt><dd className="tabular-nums">{fmt2(sales)}</dd></div>
              <div className={`flex justify-between font-semibold ${diff != null && Math.abs(diff) > 1 ? 'text-amber-700' : ''}`}><dt>Difference</dt><dd className="tabular-nums">{diff! > 0 ? '+' : ''}{fmt2(diff!)}</dd></div>
              {row.shopify_import_attempts > 0 && <div className="text-xs text-amber-700">{row.shopify_import_attempts} failed {row.shopify_import_attempts === 1 ? 'try' : 'tries'}{row.shopify_import_attempts >= 3 ? ' — skipped by the daily job; use Re-sync' : ''}. Last error: {row.shopify_import_error}</div>}
              <div className="text-xs text-gray-500">Location {row.shopify_location_id?.split('/').pop()} · {row.shopify_from} – {row.shopify_to} · {row.shopify_synced_at ? `synced ${new Date(row.shopify_synced_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}` : 'not synced yet'}</div>
            </dl>
          )}
        </section>
      </div>

      <section className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
        <h3 className="text-sm font-semibold">Edit with reason</h3>
        <p className="text-xs text-gray-500">{row.source === 'sheet' ? 'Sheet rows: figures and category can be changed.' : 'Snapshot rows: category and notes only. Figures come from POS.'}</p>
        <div className="space-y-3">
          {['category', 'notes', ...fields.map((f) => f.key)].filter((k) => edits.has(k)).map((k) => (
            <HistoryEditForm key={k} id={row.id} source={row.source} field={k} initial={String(row[k] ?? '')} />
          ))}
        </div>
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-4">
        <h3 className="text-sm font-semibold mb-2">Top colours (pairs by type)</h3>
        {byType.size === 0 ? <p className="text-sm text-gray-500">No Shopify colour data yet.</p> : (
          <div className="grid md:grid-cols-3 gap-4 text-sm">
            {[...byType.entries()].map(([type, colours]) => (
              <div key={type}>
                <p className="font-medium capitalize mb-1">{type}</p>
                <ul className="space-y-0.5">
                  {[...colours.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([c, q]) => (
                    <li key={c} className="flex justify-between"><span>{c}</span><span className="tabular-nums">{q}</span></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-4">
        <h3 className="text-sm font-semibold mb-2">Unmatched SKUs ({unmatched.length})</h3>
        {unmatched.length === 0 ? <p className="text-sm text-gray-500">Every SKU matched a product.</p> : (
          <ul className="text-sm divide-y divide-gray-100">
            {unmatched.map((u) => <li key={u.sku} className="flex justify-between py-1"><span className="font-mono text-xs">{u.sku}</span><span className="tabular-nums text-gray-600">{u.qty} sold · {fmt2(u.net)}</span></li>)}
          </ul>
        )}
      </section>

      <section className="bg-white border border-gray-200 rounded-xl p-4">
        <h3 className="text-sm font-semibold mb-2">Change log</h3>
        {(logs ?? []).length === 0 ? <p className="text-sm text-gray-500">No changes yet.</p> : (
          <ul className="text-sm space-y-1">
            {(logs ?? []).map((l) => (
              <li key={l.id}><span className="text-gray-500 text-xs">{new Date(l.created_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}</span> {l.field}: {l.old_value ?? '–'} → {l.new_value ?? '–'} <span className="text-gray-600">— {l.reason}</span></li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
