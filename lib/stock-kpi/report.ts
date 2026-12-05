// Builds the weekly stock KPI report from stock_daily_snapshots and renders
// the email body. Sent every Monday by the 09:00 MYT low-stock job; also
// available on demand at /api/cron/stock-kpi?action=report.

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '@/lib/restock/wayne-api'
import { addDays, evaluateWeek, type KpiSettings, type SkuResult, type SnapshotRow, type WeekResult } from './evaluate'
import { KIOSK_LOCATIONS, kioskKey, kioskLastSales } from './snapshot'

/** How far back streaks are read from snapshots; older out-of-stock runs fall back to the last-sale estimate. */
const HISTORY_DAYS = 90

/**
 * For items out of stock on their last recorded day: the date they most
 * likely hit 0 (last sale, or last restock if later). Used only when the run
 * reaches back past the recorded history.
 */
async function estimateOutSince(db: SupabaseClient, rows: SnapshotRow[], weekEnd: string): Promise<Map<string, string>> {
  const latest = new Map<string, SnapshotRow>()
  for (const r of rows) {
    const k = `${r.location_key}|${r.item_key}`
    const prev = latest.get(k)
    if (!prev || r.snapshot_date > prev.snapshot_date) latest.set(k, r)
  }
  const outNow = [...latest.values()].filter((r) => r.status === 'out_of_stock')
  const est = new Map<string, string>()

  const storeOut = new Map<string, string[]>()
  for (const r of outNow) {
    if (r.location_kind !== 'store') continue
    const storeId = r.location_key.slice('store:'.length)
    storeOut.set(storeId, [...(storeOut.get(storeId) ?? []), r.item_key])
  }
  for (const [storeId, productIds] of storeOut) {
    const [sales, inv] = await Promise.all([
      fetchAll<{ product_id: string; sale_date: string }>((from, to) => db.from('sales')
        .select('product_id, sale_date').eq('store_id', storeId).in('product_id', productIds)
        .order('sale_date', { ascending: false }).range(from, to)),
      db.from('store_inventory').select('product_id, last_restocked_at').eq('store_id', storeId).in('product_id', productIds),
    ])
    const lastSale = new Map<string, string>()
    for (const s of sales) if (!lastSale.has(s.product_id)) lastSale.set(s.product_id, s.sale_date.slice(0, 10))
    for (const pid of productIds) {
      const restock = (inv.data ?? []).find((x) => x.product_id === pid)?.last_restocked_at as string | null | undefined
      const candidates = [lastSale.get(pid), restock?.slice(0, 10)].filter((d): d is string => !!d && d <= weekEnd)
      if (candidates.length) est.set(`store:${storeId}|${pid}`, candidates.sort().pop()!)
    }
  }

  for (const loc of KIOSK_LOCATIONS) {
    const key = kioskKey(loc.id)
    if (!outNow.some((r) => r.location_key === key)) continue
    const last = await kioskLastSales(db, loc.id, addDays(weekEnd, -365))
    for (const r of outNow) {
      if (r.location_key !== key) continue
      const d = last.get(r.item_key)
      if (d && d <= weekEnd) est.set(`${key}|${r.item_key}`, d)
    }
  }
  return est
}

export async function buildWeeklyReport(db: SupabaseClient, settings: KpiSettings, weekStart: string, weekEnd: string): Promise<WeekResult> {
  const from = addDays(weekStart, -HISTORY_DAYS)
  const rows = await fetchAll<SnapshotRow>((a, b) => db.from('stock_daily_snapshots')
    .select('snapshot_date, location_key, location_kind, location_name, item_key, sku, product_name, on_hand, benchmark, threshold, status')
    .gte('snapshot_date', from).lte('snapshot_date', weekEnd)
    .order('snapshot_date').order('location_key').order('item_key')
    .range(a, b))
  for (const r of rows) {
    r.benchmark = Number(r.benchmark)
    r.threshold = Number(r.threshold)
  }
  const outSince = await estimateOutSince(db, rows, weekEnd)
  const week = evaluateWeek(rows, weekStart, weekEnd, settings, outSince)

  // The true start of tracking, which may be earlier than the loaded window.
  const { data: first } = await db.from('stock_daily_snapshots')
    .select('snapshot_date').order('snapshot_date').limit(1).maybeSingle()
  week.tracking_started = (first?.snapshot_date as string | undefined) ?? week.tracking_started
  return week
}

// ── Email ──────────────────────────────────────────────────────────────────

const MAX_SKUS_PER_LOCATION = 25
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function shortDate(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

function badge(pass: boolean): string {
  return pass
    ? '<span style="display:inline-block;padding:2px 10px;border-radius:999px;background:#dcfce7;color:#166534;font-weight:bold;font-size:12px;">PASS</span>'
    : '<span style="display:inline-block;padding:2px 10px;border-radius:999px;background:#fee2e2;color:#991b1b;font-weight:bold;font-size:12px;">FAIL</span>'
}

/** "Out 12 days (since 21 Nov)" and similar. */
export function describeProblem(s: SkuResult): string {
  if (s.streak_status === null) {
    const parts = []
    if (s.days_out_in_week) parts.push(`out ${s.days_out_in_week} day${s.days_out_in_week === 1 ? '' : 's'}`)
    if (s.days_low_in_week) parts.push(`below level ${s.days_low_in_week} day${s.days_low_in_week === 1 ? '' : 's'}`)
    return `Back in stock (was ${parts.join(', ')} this week)`
  }
  const what = s.streak_status === 'out' ? 'Out of stock' : 'Below level'
  const days = `${s.streak_days}${s.streak_open_ended ? '+' : ''} day${s.streak_days === 1 && !s.streak_open_ended ? '' : 's'}`
  const since = s.streak_estimated
    ? `last sold ${shortDate(s.streak_since!)}`
    : `since ${s.streak_open_ended ? 'at least ' : ''}${shortDate(s.streak_since!)}`
  return `${what} ${days} (${since})`
}

export function renderWeeklyReport(week: WeekResult, settings: KpiSettings): { subject: string; body: string } {
  const range = `${shortDate(week.week_start)} – ${shortDate(week.week_end)}`
  const failed = week.locations.filter((l) => !l.pass)
  const subject = week.locations.length === 0
    ? `Weekly stock KPI ${range}: no data yet`
    : week.pass
      ? `Weekly stock KPI ${range}: PASS (${week.overall_in_stock_pct}% in stock)`
      : `Weekly stock KPI ${range}: FAIL, ${failed.length} of ${week.locations.length} locations`

  const cell = 'padding:8px 6px;border-top:1px solid #eee;font-size:13px;color:#111;vertical-align:top;'
  const head = 'padding:6px;font-size:11px;color:#666;text-align:left;text-transform:uppercase;letter-spacing:0.5px;'

  const summaryRows = week.locations.map((l) => `
    <tr>
      <td style="${cell}"><strong>${esc(l.location_name)}</strong></td>
      <td style="${cell}text-align:right;">${l.in_stock_pct}%</td>
      <td style="${cell}text-align:right;">${l.failing.length} of ${l.skus_tracked}</td>
      <td style="${cell}text-align:right;">${l.longest_out_days ? `${l.longest_out_days}d` : '–'}</td>
      <td style="${cell}text-align:right;">${badge(l.pass)}</td>
    </tr>`).join('')

  const details = failed.map((l) => {
    const shown = l.failing.slice(0, MAX_SKUS_PER_LOCATION)
    const more = l.failing.length - shown.length
    const skuRows = shown.map((s) => `
      <tr>
        <td style="${cell}font-family:monospace;font-size:12px;">${esc(s.sku ?? '—')}</td>
        <td style="${cell}">${esc(s.product_name ?? 'Unknown product')}</td>
        <td style="${cell}text-align:right;white-space:nowrap;">${s.on_hand_now} / ${fmtNum(s.benchmark)}</td>
        <td style="${cell}${s.status_now === 'out_of_stock' ? 'color:#b91c1c;font-weight:bold;' : ''}">${esc(describeProblem(s))}</td>
      </tr>`).join('')
    return `
      <h3 style="margin:28px 0 4px;font-size:16px;color:#111;">${esc(l.location_name)} ${badge(false)}</h3>
      <p style="margin:0 0 8px;font-size:13px;color:#b91c1c;">Failed: ${esc(l.reasons.join('; '))}</p>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        <tr><th style="${head}">SKU</th><th style="${head}">Product</th><th style="${head}text-align:right;">Now / level</th><th style="${head}">Problem</th></tr>
        ${skuRows}
      </table>
      ${more > 0 ? `<p style="margin:6px 0 0;font-size:12px;color:#666;">+ ${more} more SKU${more === 1 ? '' : 's'} with lower severity.</p>` : ''}`
  }).join('')

  const tracking = week.tracking_started && week.tracking_started > week.week_start
    ? `<p style="margin:16px 0 0;font-size:12px;color:#666;">Daily tracking started ${shortDate(week.tracking_started)}, so this week has ${week.days_recorded} recorded day${week.days_recorded === 1 ? '' : 's'}. A "+" means the problem started on or before the first recorded day. "Last sold" dates are estimates from the sales record.</p>`
    : `<p style="margin:16px 0 0;font-size:12px;color:#666;">${week.days_recorded} recorded days this week. A "+" means the problem started before the recorded history. "Last sold" dates are estimates from the sales record.</p>`

  const body = `
    <h2 style="margin:0 0 6px;font-size:22px;color:#111;">Weekly Stock KPI: ${week.locations.length === 0 ? 'no data yet' : week.pass ? 'PASS' : 'FAIL'}</h2>
    <p style="margin:0 0 16px;font-size:14px;color:#444;">${range}. ${week.locations_passed} of ${week.locations.length} locations passed; ${week.overall_in_stock_pct}% of SKU-days in stock overall.</p>
    <div style="background:#f8f8f6;border:1px solid #eee;border-radius:6px;padding:12px 14px;font-size:13px;color:#333;line-height:1.55;margin-bottom:18px;">
      <strong>Benchmark.</strong> A location passes when at least <strong>${settings.targetPct}%</strong> of its SKUs were in stock across the week
      and no SKU was out of stock for more than <strong>${settings.maxDaysOut} days</strong>.
      Stores: a SKU is below level at or under the low-stock threshold of its stocked level, out at 0.
      Kiosks: a SKU is below level under ${settings.retailMinPairs} pairs, out at 0; only SKUs the kiosk carries are counted.
    </div>
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
      <tr><th style="${head}">Location</th><th style="${head}text-align:right;">In stock</th><th style="${head}text-align:right;">SKUs with issues</th><th style="${head}text-align:right;">Longest out</th><th style="${head}text-align:right;">Result</th></tr>
      ${summaryRows}
    </table>
    ${details}
    ${tracking}
  `
  return { subject, body }
}
