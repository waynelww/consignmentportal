// Unit test for the weekly stock KPI (lib/stock-kpi).
// Run: npx tsx scripts/test-stock-kpi.ts
import assert from 'node:assert/strict'
import {
  addDays, daysInclusive, evaluateWeek, lastCompletedWeek, DEFAULT_KPI_SETTINGS,
  type KpiStatus, type SnapshotRow,
} from '../lib/stock-kpi/evaluate'
import { parseKpiSettings } from '../lib/stock-kpi/settings'
import { describeProblem, renderWeeklyReport } from '../lib/stock-kpi/report'

// ── Dates ─────────────────────────────────────────────────────────────────
assert.equal(daysInclusive('2026-12-01', '2026-12-01'), 1)
assert.equal(daysInclusive('2026-11-28', '2026-12-03'), 6)
assert.equal(addDays('2026-12-31', 1), '2027-01-01')
// 2026-12-07 is a Monday → week just ended is Mon 30 Nov – Sun 6 Dec.
assert.deepEqual(lastCompletedWeek('2026-12-07'), { start: '2026-11-30', end: '2026-12-06' })
assert.deepEqual(lastCompletedWeek('2026-12-10'), { start: '2026-11-30', end: '2026-12-06' }, 'mid-week still reports the last full week')
assert.deepEqual(lastCompletedWeek('2026-12-06'), { start: '2026-11-23', end: '2026-11-29' }, 'Sunday reports the week before')

// ── Settings ──────────────────────────────────────────────────────────────
assert.deepEqual(parseKpiSettings([]), DEFAULT_KPI_SETTINGS)
const s = parseKpiSettings([
  { key: 'monthly_report_email', value: 'boss@example.com' },
  { key: 'low_stock_alert_email', value: 'ops@example.com' },
  { key: 'stock_kpi_target_pct', value: '120' },
  { key: 'stock_kpi_max_days_out', value: 'x' },
])
assert.equal(s.reportEmail, 'boss@example.com', 'falls back to the monthly report recipient')
assert.equal(s.ccEmail, 'ops@example.com', 'cc falls back to the low-stock alert recipient')
assert.equal(s.targetPct, 100, 'target capped at 100')
assert.equal(s.maxDaysOut, 3, 'invalid value falls back')
assert.equal(parseKpiSettings([
  { key: 'stock_kpi_report_email', value: 'A@x.com' }, { key: 'stock_kpi_cc_email', value: 'a@x.com' },
]).ccEmail, null, 'no cc when it repeats the recipient')

// ── Evaluation ────────────────────────────────────────────────────────────
const week = { start: '2026-11-30', end: '2026-12-06' }
const dates = Array.from({ length: 7 }, (_, i) => addDays(week.start, i))

function row(date: string, loc: string, item: string, status: KpiStatus, on_hand = status === 'out_of_stock' ? 0 : status === 'low_stock' ? 1 : 6): SnapshotRow {
  return {
    snapshot_date: date, location_key: loc, location_kind: loc.startsWith('store:') ? 'store' : 'retail',
    location_name: loc, item_key: item, sku: item.toUpperCase(), product_name: `Sock ${item}`,
    on_hand, benchmark: 6, threshold: 3, status,
  }
}
const settings = { targetPct: 95, maxDaysOut: 3 }

// Store A: perfect week → PASS at 100%.
const perfect = dates.flatMap((d) => ['a1', 'a2'].map((i) => row(d, 'store:A', i, 'in_stock')))
let r = evaluateWeek(perfect, week.start, week.end, settings)
assert.equal(r.pass, true)
assert.equal(r.locations[0].in_stock_pct, 100)
assert.equal(r.locations[0].failing.length, 0)

// Store B: b1 out Thu–Sun (4 days) → exceeds the 3-day limit and drops the rate.
const storeB = dates.flatMap((d, i) => [
  row(d, 'store:B', 'b1', i >= 3 ? 'out_of_stock' : 'in_stock'),
  row(d, 'store:B', 'b2', 'in_stock'),
])
r = evaluateWeek([...perfect, ...storeB], week.start, week.end, settings)
const B = r.locations.find((l) => l.location_key === 'store:B')!
assert.equal(r.pass, false, 'one failing location fails the business')
assert.equal(r.locations[0].location_key, 'store:B', 'failing locations listed first')
assert.equal(B.pass, false)
assert.equal(B.longest_out_days, 4)
assert.equal(B.in_stock_pct, Math.round((10 / 14) * 1000) / 10)
assert.equal(B.failing[0].streak_since, '2026-12-03')
assert.equal(B.failing[0].streak_days, 4)
assert.equal(B.failing[0].days_out_in_week, 4)
assert.equal(describeProblem(B.failing[0]), 'Out of stock 4 days (since 3 Dec)')

// Out for exactly the limit (3 days) passes the out-of-stock rule; rate still decides.
const atLimit = dates.flatMap((d, i) => Array.from({ length: 20 }, (_, n) =>
  row(d, 'store:C', `c${n}`, n === 0 && i >= 4 ? 'out_of_stock' : 'in_stock')))
r = evaluateWeek(atLimit, week.start, week.end, settings)
assert.equal(r.locations[0].longest_out_days, 3)
assert.equal(r.locations[0].pass, true, `3 of 140 SKU-days out = ${r.locations[0].in_stock_pct}% ≥ 95%`)

// Low (below level) counts against the rate but not the out-of-stock limit.
const lowOnly = dates.flatMap((d) => [row(d, 'store:D', 'd1', 'low_stock'), row(d, 'store:D', 'd2', 'in_stock')])
r = evaluateWeek(lowOnly, week.start, week.end, settings)
assert.equal(r.locations[0].longest_out_days, 0)
assert.equal(r.locations[0].in_stock_pct, 50)
assert.equal(r.locations[0].pass, false)
assert.equal(describeProblem(r.locations[0].failing[0]), 'Below level 7+ days (since at least 30 Nov)', 'runs back to the first recorded day')

// Recovered during the week: listed, but no open run.
const recovered = dates.map((d, i) => row(d, 'store:E', 'e1', i < 2 ? 'out_of_stock' : 'in_stock'))
r = evaluateWeek(recovered, week.start, week.end, settings)
assert.equal(r.locations[0].failing[0].streak_status, null)
assert.equal(describeProblem(r.locations[0].failing[0]), 'Back in stock (was out 2 days this week)')

// History before the week extends the run; a last-sale estimate extends it further
// only when the run reaches the first recorded day.
const history = [...['2026-11-27', '2026-11-28', '2026-11-29'], ...dates].map((d) => row(d, 'store:F', 'f1', 'out_of_stock'))
r = evaluateWeek(history, week.start, week.end, settings)
assert.equal(r.locations[0].failing[0].streak_since, '2026-11-27')
assert.equal(r.locations[0].failing[0].streak_open_ended, true)
assert.equal(r.locations[0].failing[0].streak_days, 10)
r = evaluateWeek(history, week.start, week.end, settings, new Map([['store:F|f1', '2026-11-10']]))
assert.equal(r.locations[0].failing[0].streak_since, '2026-11-10')
assert.equal(r.locations[0].failing[0].streak_estimated, true)
assert.equal(r.locations[0].failing[0].streak_days, 27)
assert.equal(describeProblem(r.locations[0].failing[0]), 'Out of stock 27 days (last sold 10 Nov)')
const broken = [row('2026-11-27', 'store:F', 'f1', 'in_stock'), ...history.slice(1)]
r = evaluateWeek(broken, week.start, week.end, settings, new Map([['store:F|f1', '2026-11-10']]))
assert.equal(r.locations[0].failing[0].streak_since, '2026-11-28', 'estimate ignored when the run starts inside the history')

// A day the kiosk wasn't recorded (Shopify down) neither breaks nor counts.
const kiosk = dates.filter((_, i) => i !== 3).map((d) => row(d, 'shopify:1', 'k1', 'out_of_stock'))
const storeEveryDay = dates.map((d) => row(d, 'store:A', 'a1', 'in_stock'))
r = evaluateWeek([...kiosk, ...storeEveryDay], week.start, week.end, settings)
const K = r.locations.find((l) => l.location_key === 'shopify:1')!
assert.equal(K.sku_days, 6)
assert.equal(K.failing[0].streak_since, '2026-11-30')
assert.equal(r.days_recorded, 7)

// Items only carried before the week are left out.
const old = [row('2026-11-20', 'store:G', 'g1', 'out_of_stock'), ...dates.map((d) => row(d, 'store:G', 'g2', 'in_stock'))]
r = evaluateWeek(old, week.start, week.end, settings)
assert.equal(r.locations[0].skus_tracked, 1)

// No data → not a pass.
r = evaluateWeek([], week.start, week.end, settings)
assert.equal(r.pass, false)
assert.equal(r.locations.length, 0)

// ── Email renders ─────────────────────────────────────────────────────────
r = evaluateWeek([...perfect, ...storeB], week.start, week.end, settings)
const email = renderWeeklyReport(r, { ...DEFAULT_KPI_SETTINGS, ...settings })
assert.match(email.subject, /FAIL, 1 of 2 locations/)
assert.match(email.body, /Out of stock 4 days \(since 3 Dec\)/)
assert.match(email.body, /Failed: .*out of stock 4 days \(limit 3\)/)

console.log('✓ all stock KPI tests passed')
