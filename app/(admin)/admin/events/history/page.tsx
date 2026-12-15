import Link from 'next/link'
import { createServiceClient } from '@/lib/supabase/server'
import { requireHistoryAdmin } from '@/lib/event-history/page-access'
import { summarise } from '@/lib/event-history/summary'
import { loadTestEventIds, withoutTestRows } from '@/lib/events/test-events'
import { CATEGORIES, profit, salesPerDay, normalizeCategory } from '@/lib/event-history/rules'
import { FiltersToggle, ResponsiveTable, MobileCard, MobileCardList } from '@/components/shared/mobile'

export const dynamic = 'force-dynamic'

const SORTS = ['start_date', 'name', 'sales', 'profit', 'sales_per_day', 'pairs', 'category', 'diff'] as const
type Sort = (typeof SORTS)[number]
const fmt = (n: number) => 'RM' + Math.round(n).toLocaleString('en-US')
const fmt2 = (n: number) => 'RM' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default async function EventHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireHistoryAdmin()
  const sp = await searchParams
  const year = sp.year ?? 'all'
  const category = sp.category ?? 'all'
  const sort: Sort = (SORTS as readonly string[]).includes(sp.sort ?? '') ? (sp.sort as Sort) : 'start_date'
  const dir = sp.dir === 'asc' ? 'asc' : 'desc'

  const svc = await createServiceClient()
  const { data: hist } = await svc.from('event_history').select('*')
  // Test events never appear in history (events.is_test).
  const testIds = await loadTestEventIds(svc)
  const data = withoutTestRows(hist ?? [], testIds)
  const all = (data ?? []).map((r) => ({
    ...r,
    sales: Number(r.sales), rental: Number(r.rental), pt_cost: Number(r.pt_cost), ft_cost: Number(r.ft_cost),
    delivery: Number(r.delivery), shopify_sales: r.shopify_sales == null ? null : Number(r.shopify_sales),
    category: normalizeCategory(r.category),
    profit: profit({ sales: Number(r.sales), rental: Number(r.rental), pt_cost: Number(r.pt_cost), ft_cost: Number(r.ft_cost), delivery: Number(r.delivery) }),
    spd: salesPerDay(Number(r.sales), r.days),
    diff: r.shopify_sales == null ? null : Number(r.shopify_sales) - Number(r.sales),
  }))

  const years = [...new Set(all.map((r) => r.start_date.slice(0, 4)))].sort().reverse()
  const rows = all
    .filter((r) => (year === 'all' || r.start_date.startsWith(year)) && (category === 'all' || r.category === category))
    .sort((a, b) => {
      const key = (r: typeof a): string | number => {
        switch (sort) {
          case 'name': return r.name.toLowerCase()
          case 'sales': return r.sales
          case 'profit': return r.profit
          case 'sales_per_day': return r.spd
          case 'pairs': return r.pairs
          case 'category': return r.category
          case 'diff': return r.diff ?? -Infinity
          default: return r.start_date
        }
      }
      const ka = key(a), kb = key(b)
      const cmp = ka < kb ? -1 : ka > kb ? 1 : 0
      return dir === 'asc' ? cmp : -cmp
    })

  const s = summarise(rows)
  const link = (col: Sort) => {
    const q = new URLSearchParams({ year, category, sort: col, dir: sort === col && dir === 'desc' ? 'asc' : 'desc' })
    return `?${q.toString()}`
  }
  const th = (col: Sort, label: string) => (
    <th className="py-2 px-2 text-left font-medium"><Link href={link(col)} className="tap hover:underline">{label}{sort === col ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}</Link></th>
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-gray-900">Event history</h2>
          <p className="text-xs text-gray-500">Sheet figures are the reference for profit. Shopify figures are read-only and shown for comparison.</p>
        </div>
        <Link href="/admin/events" className="tap text-sm text-gray-600 hover:underline">← Events</Link>
      </div>

      <FiltersToggle active={(year !== 'all' ? 1 : 0) + (category !== 'all' ? 1 : 0)}>
      <form className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">Year
          <select name="year" defaultValue={year} className="border border-gray-200 rounded-lg px-2 py-1.5 bg-white">
            <option value="all">All</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select></label>
        <label className="flex flex-col gap-1">Category
          <select name="category" defaultValue={category} className="border border-gray-200 rounded-lg px-2 py-1.5 bg-white">
            <option value="all">All</option>{CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
        <input type="hidden" name="sort" value={sort} /><input type="hidden" name="dir" value={dir} />
        <button className="border border-gray-200 rounded-lg px-3 py-1.5 hover:bg-gray-50">Apply</button>
      </form>
      </FiltersToggle>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Total sales" value={fmt(s.totalSales)} />
        <Stat label="Total profit" value={fmt(s.totalProfit)} />
        <Stat label="Events in profit / loss" value={`${s.inProfit} / ${s.inLoss}`} />
        <Stat label="Events" value={String(s.events)} />
        <Stat label="Median sales per day" value={fmt(s.medianSalesPerDay)} />
        <Stat label="Median sales per part-timer day" value={fmt(s.medianSalesPerPtDay)} />
        <div className="bg-white border border-gray-200 rounded-xl p-3 col-span-2">
          <p className="text-xs text-gray-500">Pair mix ({s.pairs.toLocaleString()} pairs)</p>
          <p className="text-sm mt-1 flex flex-wrap gap-x-3">{s.pairMix.map((m) => (
            <span key={m.type}>{m.type} {(m.share * 100).toFixed(0)}%</span>
          ))}</p>
        </div>
      </div>

      {/* Phones: sort chips + one card per event; the table from 768 px. */}
      <div className="md:hidden flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-gray-500 mr-1">Sort:</span>
        {([['start_date', 'Dates'], ['name', 'Event'], ['sales', 'Sales'], ['profit', 'Profit'], ['sales_per_day', 'Sales/day'], ['pairs', 'Pairs']] as Array<[Sort, string]>).map(([col, label]) => (
          <Link key={col} href={link(col)}
            className={`px-3 py-1.5 rounded-full border ${sort === col ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]' : 'bg-white border-gray-200 text-gray-600'}`}>
            {label}{sort === col ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
          </Link>
        ))}
      </div>
      <ResponsiveTable className="bg-white border border-gray-200 rounded-xl" cards={
        <MobileCardList>
          {rows.map((r) => (
            <MobileCard key={r.id}
              title={<Link href={`/admin/events/history/${r.id}`} className="tap text-blue-700 hover:underline">{r.name}</Link>}
              subtitle={<span className="capitalize">{r.start_date} · {r.days} day{r.days === 1 ? '' : 's'} · {r.category}</span>}
              fields={[
                { label: 'Sheet sales', value: <span className="tabular-nums">{fmt2(r.sales)}</span> },
                { label: 'Profit', value: <span className={`tabular-nums ${r.profit < 0 ? 'text-red-600' : ''}`}>{fmt2(r.profit)}</span> },
              ]}
              more={[
                { label: 'Shopify sales', value: r.shopify_sales == null ? '–' : fmt2(r.shopify_sales) },
                { label: 'Diff', value: <span className={r.diff != null && Math.abs(r.diff) > 1 ? 'text-amber-700 font-semibold' : ''}>{r.diff == null ? '–' : (r.diff > 0 ? '+' : '') + fmt2(r.diff)}</span> },
                { label: 'Sales/day', value: fmt2(r.spd) },
                { label: 'Pairs', value: r.pairs },
                { label: 'Source', value: r.source },
              ]}
            />
          ))}
          {rows.length === 0 && <p className="py-6 text-center text-sm text-gray-400">No events match.</p>}
        </MobileCardList>
      }>
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              {th('start_date', 'Dates')}{th('name', 'Event')}{th('category', 'Category')}
              <th className="py-2 px-2 text-right font-medium">Days</th>
              {th('sales', 'Sheet sales')}
              <th className="py-2 px-2 text-right font-medium">Shopify sales</th>
              {th('diff', 'Diff')}
              {th('profit', 'Profit')}{th('sales_per_day', 'Sales/day')}{th('pairs', 'Pairs')}
              <th className="py-2 px-2 text-left font-medium">Source</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 hover:bg-gray-50">
                <td className="py-2 px-2 whitespace-nowrap">{r.start_date}</td>
                <td className="py-2 px-2"><Link href={`/admin/events/history/${r.id}`} className="font-medium text-blue-700 hover:underline">{r.name}</Link></td>
                <td className="py-2 px-2 capitalize">{r.category}</td>
                <td className="py-2 px-2 text-right">{r.days}</td>
                <td className="py-2 px-2 text-right tabular-nums">{fmt2(r.sales)}</td>
                <td className="py-2 px-2 text-right tabular-nums">{r.shopify_sales == null ? '–' : fmt2(r.shopify_sales)}</td>
                <td className={`py-2 px-2 text-right tabular-nums ${r.diff != null && Math.abs(r.diff) > 1 ? 'text-amber-700 font-semibold' : ''}`}>
                  {r.diff == null ? '–' : (r.diff > 0 ? '+' : '') + fmt2(r.diff)}
                </td>
                <td className={`py-2 px-2 text-right tabular-nums ${r.profit < 0 ? 'text-red-600' : ''}`}>{fmt2(r.profit)}</td>
                <td className="py-2 px-2 text-right tabular-nums">{fmt2(r.spd)}</td>
                <td className="py-2 px-2 text-right tabular-nums">{r.pairs}</td>
                <td className="py-2 px-2 text-xs text-gray-500">{r.source}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={11} className="py-6 text-center text-gray-400">No events match.</td></tr>}
          </tbody>
        </table>
      </ResponsiveTable>
      <p className="text-xs text-gray-400">Amber difference = Shopify and sheet differ by more than RM1. Profit uses the sheet figure.</p>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-lg font-bold tabular-nums mt-1">{value}</p>
    </div>
  )
}
