// Weekly stock KPI: pure maths over the daily snapshots. Loaders live in
// snapshot.ts / report.ts; this file has no I/O so it can be unit-tested
// (scripts/test-stock-kpi.ts).
//
// Benchmark:
//   - Each day, every SKU a location carries is in stock, low (below its
//     level) or out (0 pairs). Stores use the low-stock rule from
//     lib/restock/low-stock.ts; kiosks use a minimum pairs per SKU.
//   - A location PASSES the week when at least targetPct% of its SKU-days
//     were in stock AND no SKU has been out of stock for more than
//     maxDaysOut calendar days.
//   - The business passes when every location passes.

export type KpiStatus = 'in_stock' | 'low_stock' | 'out_of_stock'
export type LocationKind = 'store' | 'retail'

export interface SnapshotRow {
  snapshot_date: string // YYYY-MM-DD (Malaysia)
  location_key: string
  location_kind: LocationKind
  location_name: string
  item_key: string
  sku: string | null
  product_name: string | null
  on_hand: number
  benchmark: number
  threshold: number
  status: KpiStatus
}

export interface KpiSettings {
  targetPct: number // 0–100: share of SKU-days that must be in stock
  maxDaysOut: number // longest allowed out-of-stock run, calendar days
  retailMinPairs: number // kiosk SKU is low under this many pairs
  reportEmail: string
  ccEmail: string | null
}

export const DEFAULT_KPI_SETTINGS: KpiSettings = {
  targetPct: 95,
  maxDaysOut: 3,
  retailMinPairs: 2,
  reportEmail: 'info@xocks.co',
  ccEmail: null,
}

export interface SkuResult {
  item_key: string
  sku: string | null
  product_name: string | null
  status_now: KpiStatus
  on_hand_now: number
  benchmark: number
  days_out_in_week: number
  days_low_in_week: number
  /** Current failing run, counted in calendar days to the last day of the week. */
  streak_days: number
  streak_status: 'out' | 'low' | null // null = in stock on the last day
  streak_since: string | null
  /** True when the run starts at the first recorded day and no earlier date is known. */
  streak_open_ended: boolean
  streak_estimated: boolean // start date came from the last sale, not a snapshot
}

export interface LocationResult {
  location_key: string
  location_name: string
  location_kind: LocationKind
  sku_days: number
  in_stock_days: number
  in_stock_pct: number
  skus_tracked: number
  failing: SkuResult[] // SKUs that were low or out on any day of the week, worst first
  longest_out_days: number
  pass: boolean
  reasons: string[]
}

export interface WeekResult {
  week_start: string
  week_end: string
  days_recorded: number
  tracking_started: string | null
  locations: LocationResult[] // failing locations first
  pass: boolean
  overall_in_stock_pct: number
  locations_passed: number
}

/** Calendar days from a to b inclusive (both YYYY-MM-DD). */
export function daysInclusive(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)
  return Math.round(ms / 86_400_000) + 1
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Monday–Sunday week that ended before `today` (YYYY-MM-DD). */
export function lastCompletedWeek(today: string): { start: string; end: string } {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay() // 0 Sun … 6 Sat
  const daysSinceMonday = (dow + 6) % 7
  const thisMonday = addDays(today, -daysSinceMonday)
  return { start: addDays(thisMonday, -7), end: addDays(thisMonday, -1) }
}

const SEVERITY: Record<KpiStatus, number> = { out_of_stock: 2, low_stock: 1, in_stock: 0 }

/**
 * @param rows     snapshots from (at least) the tracking start up to weekEnd
 * @param outSince last known date each currently-out item reached 0, keyed
 *                 `${location_key}|${item_key}` — used only when an out run
 *                 reaches back to the first recorded day.
 */
export function evaluateWeek(
  rows: SnapshotRow[],
  weekStart: string,
  weekEnd: string,
  settings: Pick<KpiSettings, 'targetPct' | 'maxDaysOut'>,
  outSince: ReadonlyMap<string, string> = new Map(),
): WeekResult {
  const upToEnd = rows.filter((r) => r.snapshot_date <= weekEnd)
  const runDates = [...new Set(upToEnd.map((r) => r.snapshot_date))].sort()
  const trackingStarted = runDates[0] ?? null
  const weekDates = runDates.filter((d) => d >= weekStart)
  // Days each location was actually recorded (kiosks can miss a day when
  // Shopify is unreachable; that day must not count against their SKUs).
  const locDates = new Map<string, string[]>()
  {
    const sets = new Map<string, Set<string>>()
    for (const r of upToEnd) {
      if (!sets.has(r.location_key)) sets.set(r.location_key, new Set())
      sets.get(r.location_key)!.add(r.snapshot_date)
    }
    for (const [k, s] of sets) locDates.set(k, [...s].sort())
  }

  const byItem = new Map<string, Map<string, SnapshotRow>>()
  const meta = new Map<string, SnapshotRow>()
  for (const r of upToEnd) {
    const k = `${r.location_key}|${r.item_key}`
    if (!byItem.has(k)) byItem.set(k, new Map())
    byItem.get(k)!.set(r.snapshot_date, r)
    const prev = meta.get(k)
    if (!prev || r.snapshot_date >= prev.snapshot_date) meta.set(k, r)
  }

  const locations = new Map<string, LocationResult>()
  for (const [k, days] of byItem) {
    const last = meta.get(k)!
    const inWeek = weekDates.filter((d) => days.has(d))
    if (inWeek.length === 0) continue // not carried during this week

    let loc = locations.get(last.location_key)
    if (!loc) {
      loc = {
        location_key: last.location_key,
        location_name: last.location_name,
        location_kind: last.location_kind,
        sku_days: 0, in_stock_days: 0, in_stock_pct: 100, skus_tracked: 0,
        failing: [], longest_out_days: 0, pass: true, reasons: [],
      }
      locations.set(last.location_key, loc)
    }
    loc.skus_tracked += 1

    let out = 0
    let low = 0
    for (const d of inWeek) {
      const st = days.get(d)!.status
      loc.sku_days += 1
      if (st === 'in_stock') loc.in_stock_days += 1
      else if (st === 'out_of_stock') out += 1
      else low += 1
    }

    // Walk back from the item's last recorded day in the week while it fails.
    // A day the location wasn't recorded neither breaks nor extends the run;
    // a recorded day where the item wasn't carried breaks it.
    const lastDay = inWeek[inWeek.length - 1]
    const lastRow = days.get(lastDay)!
    let streakStatus: SkuResult['streak_status'] = null
    let since: string | null = null
    let openEnded = false
    let estimated = false
    if (lastRow.status !== 'in_stock') {
      streakStatus = lastRow.status === 'out_of_stock' ? 'out' : 'low'
      const want = (s: KpiStatus) => (streakStatus === 'out' ? s === 'out_of_stock' : s !== 'in_stock')
      const dates = locDates.get(last.location_key)!
      since = lastDay
      for (let i = dates.indexOf(lastDay); i >= 0; i--) {
        const row = days.get(dates[i])
        if (!row || !want(row.status)) break
        since = dates[i]
        if (i === 0) openEnded = true
      }
      if (openEnded && streakStatus === 'out') {
        const est = outSince.get(k)
        if (est && est < since) {
          since = est
          estimated = true
          openEnded = false
        }
      }
    }
    const streakDays = since ? daysInclusive(since, lastDay) : 0

    if (out + low > 0) {
      loc.failing.push({
        item_key: last.item_key,
        sku: lastRow.sku,
        product_name: lastRow.product_name,
        status_now: lastRow.status,
        on_hand_now: lastRow.on_hand,
        benchmark: lastRow.benchmark,
        days_out_in_week: out,
        days_low_in_week: low,
        streak_days: streakDays,
        streak_status: streakStatus,
        streak_since: since,
        streak_open_ended: openEnded,
        streak_estimated: estimated,
      })
    }
    if (streakStatus === 'out') loc.longest_out_days = Math.max(loc.longest_out_days, streakDays)
  }

  let totalDays = 0
  let totalIn = 0
  for (const loc of locations.values()) {
    loc.in_stock_pct = loc.sku_days > 0 ? Math.round((loc.in_stock_days / loc.sku_days) * 1000) / 10 : 100
    if (loc.in_stock_pct < settings.targetPct) {
      loc.reasons.push(`${loc.in_stock_pct}% in stock (target ${settings.targetPct}%)`)
    }
    if (loc.longest_out_days > settings.maxDaysOut) {
      loc.reasons.push(`a SKU out of stock ${loc.longest_out_days} days (limit ${settings.maxDaysOut})`)
    }
    loc.pass = loc.reasons.length === 0
    loc.failing.sort((a, b) =>
      SEVERITY[b.status_now] - SEVERITY[a.status_now]
      || b.streak_days - a.streak_days
      || (a.sku ?? '').localeCompare(b.sku ?? ''))
    totalDays += loc.sku_days
    totalIn += loc.in_stock_days
  }

  const list = [...locations.values()].sort((a, b) =>
    Number(a.pass) - Number(b.pass) || a.in_stock_pct - b.in_stock_pct || a.location_name.localeCompare(b.location_name))
  const passed = list.filter((l) => l.pass).length

  return {
    week_start: weekStart,
    week_end: weekEnd,
    days_recorded: weekDates.length,
    tracking_started: trackingStarted,
    locations: list,
    pass: list.length > 0 && passed === list.length,
    overall_in_stock_pct: totalDays > 0 ? Math.round((totalIn / totalDays) * 1000) / 10 : 100,
    locations_passed: passed,
  }
}
