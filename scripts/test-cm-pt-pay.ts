// Unit tests for CM PT pay: pay rules, Shopify parsing, sheet layout / write plan / read-back, import.
// No database, no network. Invented names and numbers only.
// Run: npx tsx scripts/test-cm-pt-pay.ts
import assert from 'node:assert/strict'
import {
  addDays, bucketByMytHour, combineKioskWeeks, commissionFor, computeWeek, dayKind, isThursday, lastFinishedWeek, maskAccount,
  payoutList, shiftSalesSen, weekLabel, weekStartOf, type HourlySale, type PtStaff, type RosterSlot,
} from '../lib/cm/pt-pay'
import { PT_SHIFTS, shiftHours, shiftTimeLabel } from '../lib/cm/pt-pay-config'
import { parseShopifyHourly, ptOrdersQuery, ptSalesQuery, PtSalesError } from '../lib/cm/pt-pay-shopify'
import { CM_TILL_START, SHOPIFY_ORDERS_WINDOW_DAYS, kioskSourceFor, salesSourceFor } from '../lib/cm/pt-pay-config'
import { mergeSources, orderSaleSen, ordersOutOfWindow, ordersToHourly, salesSourceText, suggestRoster, tillToHourly, type ShopifyOrderNode } from '../lib/cm/pt-pay-sources'
import { COL, findBlocks, locateWeek, mergeRanges, monthHeader, parseImport, planWrite, SheetLayoutError, verifyWrite, type Grid } from '../lib/cm/pt-pay-sheet'

let passed = 0
const results: string[] = []
function test(name: string, fn: () => void) {
  try { fn(); passed++; results.push(`PASS ${name}`); console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; results.push(`FAIL ${name}`) }
}

// MYT hour h on day d → UTC hour stamp.
const utc = (day: string, h: number) => new Date(Date.parse(`${day}T00:00:00Z`) + (h - 8) * 3600_000).toISOString().replace('.000Z', 'Z')
const sale = (day: string, h: number, s: number): HourlySale => ({ h: utc(day, h), s })

const A: PtStaff = { id: '00000000-0000-4000-8000-00000000000a', name: 'Test Aina', bank_name: 'Bank One', bank_account_no: '1111222233334444', active: true }
const B: PtStaff = { id: '00000000-0000-4000-8000-00000000000b', name: 'Test Badrul', bank_name: 'Bank Two', bank_account_no: '0099887766', active: true }
const C: PtStaff = { id: '00000000-0000-4000-8000-00000000000c', name: 'Test Chong', bank_name: '', bank_account_no: null, active: true }
const STAFF = [A, B, C]
const WEEK = '2026-12-17' // Thu 17 Dec – Wed 23 Dec 2026. Sat 19, Sun 20.
const r = (day: string, shift: 'morning' | 'evening', p: PtStaff | null): RosterSlot => ({ business_day: day, shift, staff_id: p?.id ?? null })

// ── Week bounds and config ───────────────────────────────────────────────────
test('pay week is Thursday to Wednesday', () => {
  assert.equal(isThursday(WEEK), true)
  assert.equal(isThursday('2026-12-18'), false)
  assert.equal(weekStartOf('2026-12-23'), WEEK) // Wednesday → its Thursday
  assert.equal(weekStartOf('2026-12-24'), '2026-12-24') // Thursday is its own start
  assert.equal(weekStartOf('2026-12-20'), WEEK)
  assert.equal(addDays(WEEK, 6), '2026-12-23')
  assert.equal(weekLabel(WEEK), '17/12 - 23/12')
  assert.throws(() => computeWeek({ weekStart: '2026-12-18', hourly: [], roster: [], staff: STAFF }), /Thursday/)
})

test('shift times and hours (config)', () => {
  assert.equal(dayKind('2026-12-19'), 'weekend'); assert.equal(dayKind('2026-12-20'), 'weekend'); assert.equal(dayKind('2026-12-21'), 'weekday')
  assert.equal(shiftHours('weekday', 'morning'), 6); assert.equal(shiftHours('weekday', 'evening'), 6)
  assert.equal(shiftHours('weekend', 'morning'), 7); assert.equal(shiftHours('weekend', 'evening'), 7)
  assert.equal(shiftTimeLabel('weekday', 'morning'), '10am–4pm'); assert.equal(shiftTimeLabel('weekend', 'evening'), '3pm–10pm')
  assert.deepEqual(PT_SHIFTS.weekend.morning, { start: 10, end: 17 })
})

test('cron picks the week that just ended (Wed 22:10 MYT) and not an unfinished one', () => {
  assert.equal(lastFinishedWeek(new Date('2026-12-23T14:10:00Z')), WEEK) // Wed 22:10 MYT
  assert.equal(lastFinishedWeek(new Date('2026-12-23T13:00:00Z')), '2026-12-10') // Wed 21:00 MYT: not finished yet
  assert.equal(lastFinishedWeek(new Date('2026-12-26T04:00:00Z')), WEEK) // Sat after
})

test('UTC hours become MYT hours (+8), crossing midnight', () => {
  const b = bucketByMytHour([{ h: '2026-12-17T02:00:00Z', s: 10 }, { h: '2026-12-17T16:00:00Z', s: 5 }, { h: '2026-12-17T02:30:00', s: 1.25 }])
  assert.equal(b.get('2026-12-17')![10], 1125) // 02:00Z = 10am MYT (no zone given = UTC)
  assert.equal(b.get('2026-12-18')![0], 500) // 16:00Z = midnight MYT next day
})

// ── Commission tiers ─────────────────────────────────────────────────────────
test('commission tiers incl. exactly RM400 / RM600 / RM1,200 (highest only)', () => {
  assert.equal(commissionFor(0), 0)
  assert.equal(commissionFor(399.99), 0)
  assert.equal(commissionFor(400), 20)
  assert.equal(commissionFor(599.99), 20)
  assert.equal(commissionFor(600), 50)
  assert.equal(commissionFor(1199.99), 50)
  assert.equal(commissionFor(1200), 100)
  assert.equal(commissionFor(5000), 100)
  assert.equal(commissionFor(0.1 + 399.9), 20) // float noise does not drop a tier
})

// ── Weekday shift ────────────────────────────────────────────────────────────
test('weekday shift: 6 h, RM60 base, hour 15 is morning, hour 16 is evening', () => {
  const day = '2026-12-17'
  const res = computeWeek({ weekStart: WEEK, hourly: [sale(day, 10, 100), sale(day, 15, 300.5), sale(day, 16, 250), sale(day, 21, 200)], roster: [r(day, 'morning', A), r(day, 'evening', B)], staff: STAFF })
  const m = res.lines.find((l) => l.shift === 'morning')!, e = res.lines.find((l) => l.shift === 'evening')!
  assert.deepEqual([m.staff_name, m.hours, m.sales, m.base_pay, m.commission_tier, m.pay, m.note], ['Test Aina', 6, 400.5, 60, 20, 80, '20 incentive'])
  assert.deepEqual([e.staff_name, e.hours, e.sales, e.base_pay, e.commission_tier, e.pay, e.note], ['Test Badrul', 6, 450, 60, 20, 80, '20 incentive'])
  assert.equal(res.total_pay, 160)
  assert.equal(res.total_sales, 850.5)
})

// ── Weekend overlap split ────────────────────────────────────────────────────
test('weekend: 7 h, RM70 base, 3–5pm (hours 15+16) split 50/50 (RM300 → RM150 each)', () => {
  const day = '2026-12-19' // Saturday
  const res = computeWeek({ weekStart: WEEK, hourly: [sale(day, 11, 200), sale(day, 15, 100), sale(day, 16, 200), sale(day, 18, 50)], roster: [r(day, 'morning', A), r(day, 'evening', B)], staff: STAFF })
  const m = res.lines.find((l) => l.shift === 'morning')!, e = res.lines.find((l) => l.shift === 'evening')!
  assert.equal(m.sales, 350); assert.equal(e.sales, 200)
  assert.equal(m.hours, 7); assert.equal(m.base_pay, 70); assert.equal(m.pay, 70)
  assert.equal(res.days.find((d) => d.business_day === day)!.overlap_sales, 300)
  const split = shiftSalesSen([...Array(15).fill(0), 1, 0, ...Array(7).fill(0)], 'weekend') // 1 sen overlap
  assert.equal(split.morning + split.evening, 1)
  assert.deepEqual([split.morning, split.evening], [1, 0]) // odd sen goes to morning; never lost
})

test('weekend overlap can lift each shift into a tier on its own half', () => {
  const day = '2026-12-20' // Sunday
  const res = computeWeek({ weekStart: WEEK, hourly: [sale(day, 12, 300), sale(day, 15, 200), sale(day, 19, 300)], roster: [r(day, 'morning', A), r(day, 'evening', B)], staff: STAFF })
  const m = res.lines.find((l) => l.shift === 'morning')!, e = res.lines.find((l) => l.shift === 'evening')!
  assert.equal(m.sales, 400); assert.equal(m.commission_tier, 20); assert.equal(m.pay, 90)
  assert.equal(e.sales, 400); assert.equal(e.commission_tier, 20); assert.equal(e.pay, 90)
})

// ── Full day ─────────────────────────────────────────────────────────────────
test('full day weekday: 12 h, RM120 + each shift its own tier; pay on morning line, evening pay blank', () => {
  const day = '2026-12-21' // Monday
  const res = computeWeek({ weekStart: WEEK, hourly: [sale(day, 10, 650), sale(day, 17, 1250)], roster: [r(day, 'morning', A), r(day, 'evening', A)], staff: STAFF })
  const m = res.lines.find((l) => l.shift === 'morning')!, e = res.lines.find((l) => l.shift === 'evening')!
  assert.deepEqual([m.hours, m.base_pay, m.sales, m.commission_tier, m.pay, m.full_day, m.note], [12, 120, 650, 50, 270, true, '50 incentive'])
  assert.deepEqual([e.hours, e.base_pay, e.sales, e.commission_tier, e.pay, e.full_day, e.note], [null, null, 1250, 100, null, true, '100 incentive'])
  // Never judged on the day total (RM1,900 would be one RM100).
  assert.equal(res.per_pt[0].pay, 270); assert.equal(res.per_pt[0].hours, 12); assert.equal(res.per_pt[0].shifts, 2)
})

test('full day weekend: 12 h (not 14), RM120, overlap split, different tiers per shift', () => {
  const day = '2026-12-19'
  const res = computeWeek({ weekStart: WEEK, hourly: [sale(day, 10, 300), sale(day, 16, 400), sale(day, 20, 200)], roster: [r(day, 'morning', B), r(day, 'evening', B)], staff: STAFF })
  const m = res.lines.find((l) => l.shift === 'morning')!, e = res.lines.find((l) => l.shift === 'evening')!
  assert.equal(m.sales, 500); assert.equal(m.commission_tier, 20)
  assert.equal(e.sales, 400); assert.equal(e.commission_tier, 20)
  assert.equal(m.hours, 12); assert.equal(m.base_pay, 120); assert.equal(m.pay, 160); assert.equal(e.pay, null)
  const res2 = computeWeek({ weekStart: WEEK, hourly: [sale(day, 10, 1300), sale(day, 20, 100)], roster: [r(day, 'morning', B), r(day, 'evening', B)], staff: STAFF })
  assert.equal(res2.lines[0].commission_tier, 100); assert.equal(res2.lines[1].commission_tier, 0); assert.equal(res2.lines[0].pay, 220)
})

// ── Flags ────────────────────────────────────────────────────────────────────
test('sales with nobody rostered: no pay line, flagged', () => {
  const day = '2026-12-22'
  const res = computeWeek({ weekStart: WEEK, hourly: [sale(day, 11, 123.45)], roster: [r(day, 'evening', A)], staff: STAFF })
  assert.equal(res.lines.length, 1)
  assert.equal(res.lines[0].shift, 'evening')
  const f = res.flags.find((x) => x.kind === 'no_pt')
  assert.ok(f && f.kind === 'no_pt' && f.sales === 123.45 && f.shift === 'morning')
  assert.equal(res.unassigned_sales, 123.45)
})

test('rostered PT with RM0 sales still gets base pay, flagged', () => {
  const res = computeWeek({ weekStart: WEEK, hourly: [], roster: [r('2026-12-18', 'morning', A)], staff: STAFF })
  assert.equal(res.lines[0].pay, 60); assert.equal(res.lines[0].sales, 0); assert.equal(res.lines[0].commission_tier, 0)
  assert.ok(res.flags.some((f) => f.kind === 'zero_sales'))
})

test('missing bank details, inactive PT, unknown PT, sales outside shift hours are flagged', () => {
  const day = '2026-12-18'
  const res = computeWeek({
    weekStart: WEEK, hourly: [sale(day, 9, 30), sale(day, 22, 20)],
    roster: [r(day, 'morning', C), { business_day: day, shift: 'evening', staff_id: '00000000-0000-4000-8000-0000000000ff' }, r('2026-12-21', 'morning', { ...A, id: A.id })],
    staff: [A, B, C].map((s) => (s.id === A.id ? { ...s, active: false } : s)),
  })
  const kinds = res.flags.map((f) => f.kind)
  assert.ok(kinds.includes('missing_bank')); assert.ok(kinds.includes('inactive_pt')); assert.ok(kinds.includes('unknown_pt')); assert.ok(kinds.includes('outside_hours'))
  assert.equal(res.total_sales, 50); assert.equal(res.unassigned_sales, 50)
})

test('week spanning two months and a new year (31 Dec – 6 Jan)', () => {
  const ws = '2026-12-31'
  assert.equal(isThursday(ws), true)
  const res = computeWeek({ weekStart: ws, hourly: [sale('2026-12-31', 11, 400), sale('2027-01-01', 20, 600), sale('2027-01-03', 15, 1200)], roster: [r('2026-12-31', 'morning', A), r('2027-01-01', 'evening', B), r('2027-01-03', 'morning', A), r('2027-01-03', 'evening', B)], staff: STAFF })
  assert.equal(res.week_end, '2027-01-06')
  assert.deepEqual(res.lines.map((l) => [l.business_day, l.shift, l.sales, l.pay]), [
    ['2026-12-31', 'morning', 400, 80], ['2027-01-01', 'evening', 600, 110], ['2027-01-03', 'morning', 600, 120], ['2027-01-03', 'evening', 600, 120],
  ])
  assert.equal(res.total_pay, 430)
  assert.equal(weekLabel(ws), '31/12 - 6/1')
})

test('money is exact to the sen (no float drift over many hours)', () => {
  const hourly: HourlySale[] = []
  for (let h = 10; h < 16; h++) hourly.push(sale('2026-12-17', h, 66.67))
  const res = computeWeek({ weekStart: WEEK, hourly, roster: [r('2026-12-17', 'morning', A)], staff: STAFF })
  assert.equal(res.lines[0].sales, 400.02)
  assert.equal(res.total_sales, 400.02)
})

test('per-PT totals, payout list and masking', () => {
  const res = computeWeek({ weekStart: WEEK, hourly: [], roster: [r('2026-12-17', 'morning', A), r('2026-12-18', 'evening', A), r('2026-12-19', 'morning', B)], staff: STAFF })
  assert.deepEqual(res.per_pt.map((p) => [p.staff_name, p.shifts, p.hours, p.pay]), [['Test Aina', 2, 12, 120], ['Test Badrul', 1, 7, 70]])
  const pay = payoutList(res.per_pt, STAFF)
  assert.deepEqual(pay[1], { staff_id: B.id, name: 'Test Badrul', bank_name: 'Bank Two', bank_account_no: '0099887766', total: 70 })
  assert.equal(maskAccount('1111222233334444'), '•••• 4444'); assert.equal(maskAccount(''), ''); assert.equal(maskAccount('12'), '•••• 12')
})

// ── Shopify ──────────────────────────────────────────────────────────────────
test('ShopifyQL query is exactly the spec, for the kiosk location and Thu..Wed', () => {
  assert.equal(ptSalesQuery(WEEK), "FROM sales SHOW total_sales WHERE pos_location_name = 'Central Market (Kiosk)' TIMESERIES hour SINCE 2026-12-17 UNTIL 2026-12-23")
})

test('ShopifyQL parse: object rows, array rows, JSON string, parseErrors', () => {
  const cols = [{ name: 'hour', dataType: 'HOUR_TIMESTAMP' }, { name: 'total_sales', dataType: 'MONEY' }]
  assert.deepEqual(parseShopifyHourly({ parseErrors: [], tableData: { columns: cols, rows: [{ hour: '2026-12-17T02:00:00Z', total_sales: '10.50' }, { hour: '2026-12-17T02:00:00Z', total_sales: '1.25' }] } }), [{ h: '2026-12-17T02:00:00Z', s: 11.75 }])
  assert.deepEqual(parseShopifyHourly({ parseErrors: [], tableData: { columns: cols, rows: [['2026-12-17T03:00:00', 5]] } }), [{ h: '2026-12-17T03:00:00Z', s: 5 }])
  assert.deepEqual(parseShopifyHourly({ parseErrors: [], tableData: { columns: cols, rows: JSON.stringify([{ hour: '2026-12-17T10:00:00+08:00', total_sales: 2 }]) } }), [{ h: '2026-12-17T02:00:00Z', s: 2 }])
  assert.throws(() => parseShopifyHourly({ parseErrors: ['Syntax error at SHOW'], tableData: null }), (e: unknown) => e instanceof PtSalesError && /Syntax error/.test((e as Error).message))
  assert.throws(() => parseShopifyHourly({ parseErrors: [], tableData: { columns: cols, rows: [{ hour: 'not a date', total_sales: 1 }] } }), PtSalesError)
})

// ── Sales source by date ─────────────────────────────────────────────────────
const LATER = new Date('2027-01-20T00:00:00Z') // every day of these weeks has ended
const sh = (hourly: HourlySale[]) => ({ hourly, method: 'orders' as const, detail: 'test' })
test('source per day: CM_TILL_START is 2026-12-29; 28 Dec = Shopify, 29 Dec on = till', () => {
  assert.equal(CM_TILL_START, '2026-12-29')
  assert.equal(salesSourceFor('2026-12-27'), 'shopify'); assert.equal(salesSourceFor('2026-12-28'), 'shopify')
  assert.equal(salesSourceFor('2026-12-29'), 'till'); assert.equal(salesSourceFor('2027-01-05'), 'till')
})

test('week fully before the switch: all Shopify, till ignored, no source flags', () => {
  const m = mergeSources({ weekStart: WEEK, shopify: sh([sale('2026-12-17', 11, 100)]), till: [sale('2026-12-17', 12, 999)], now: LATER })
  assert.deepEqual(m.day_sources.map((d) => d.source), Array(7).fill('shopify'))
  assert.deepEqual(m.hourly, [{ h: utc('2026-12-17', 11), s: 100, src: 'shopify' }])
  assert.deepEqual(m.flags, [])
  assert.equal(salesSourceText(m.day_sources), 'Sales: Shopify POS 17–23 Dec')
  assert.throws(() => mergeSources({ weekStart: WEEK, shopify: { error: 'down' }, till: [], now: LATER }), /down/)
})

test('week spanning the switch (Thu 24 – Wed 30 Dec): Shopify 24–28, till 29–30, flags', () => {
  const m = mergeSources({
    weekStart: '2026-12-24',
    // 28 Dec is still a Shopify day: its Shopify sale counts and its till sale is ignored.
    shopify: sh([sale('2026-12-24', 11, 300), sale('2026-12-28', 21, 40), sale('2026-12-29', 12, 80), sale('2026-12-29', 13, 5.5)]),
    till: [sale('2026-12-26', 11, 777), sale('2026-12-28', 11, 555), sale('2026-12-29', 11, 450)],
    now: LATER,
  })
  assert.deepEqual(m.day_sources.map((d) => `${d.business_day.slice(8)}:${d.source}`), ['24:shopify', '25:shopify', '26:shopify', '27:shopify', '28:shopify', '29:till', '30:till'])
  assert.deepEqual(m.hourly.map((x) => [x.h, x.s, x.src]), [
    [utc('2026-12-24', 11), 300, 'shopify'], [utc('2026-12-28', 21), 40, 'shopify'], [utc('2026-12-29', 11), 450, 'till'],
  ])
  assert.deepEqual(m.flags, [{ kind: 'shopify_after_till', business_day: '2026-12-29', sales: 85.5 }, { kind: 'till_no_sales', business_day: '2026-12-30' }])
  assert.equal(salesSourceText(m.day_sources), 'Sales: Shopify POS 24–28 Dec · XCMS till 29–30 Dec')
  // Pay uses only the counted hours; source flags come first.
  const res = computeWeek({ weekStart: '2026-12-24', hourly: m.hourly, roster: [r('2026-12-29', 'morning', A)], staff: STAFF, sourceFlags: m.flags })
  assert.equal(res.total_sales, 790)
  assert.equal(res.flags[0].kind, 'shopify_after_till')
})

test('week fully after the switch: all till; Shopify failure only flags', () => {
  const m = mergeSources({ weekStart: '2026-12-31', shopify: { error: 'Shopify refused the token (HTTP 403).' }, till: [sale('2026-12-31', 11, 600), sale('2027-01-02', 21, 1200)], now: LATER })
  assert.deepEqual(m.day_sources.map((d) => d.source), Array(7).fill('till'))
  assert.deepEqual(m.hourly.map((x) => x.src), ['till', 'till'])
  assert.deepEqual(m.flags.map((f) => f.kind), ['shopify_check_failed', 'till_no_sales', 'till_no_sales', 'till_no_sales', 'till_no_sales', 'till_no_sales'])
  assert.equal(salesSourceText(m.day_sources), 'Sales: XCMS till 31 Dec–6 Jan')
})

test('till days not yet ended are never flagged "no till sales"', () => {
  // Wed 30 Dec 13:00 MYT: 29 (first till day) has ended (no sales → flagged), 30 is running.
  const now = new Date('2026-12-30T05:00:00Z')
  const m = mergeSources({ weekStart: '2026-12-24', shopify: sh([]), till: [], now })
  assert.deepEqual(m.flags, [{ kind: 'till_no_sales', business_day: '2026-12-29' }])
  // Exactly MYT midnight after 30 Dec: 30 has ended now.
  const m2 = mergeSources({ weekStart: '2026-12-24', shopify: sh([]), till: [], now: new Date('2026-12-30T16:00:00Z') })
  assert.deepEqual(m2.flags.map((f) => 'business_day' in f && f.business_day), ['2026-12-29', '2026-12-30'])
  // A week fully in the future: no flags at all.
  assert.deepEqual(mergeSources({ weekStart: '2027-01-07', shopify: sh([]), till: [], now }).flags, [])
})

test('Shopify 60-day orders window: a week starting over 59 days ago needs read_all_orders', () => {
  assert.equal(SHOPIFY_ORDERS_WINDOW_DAYS, 60)
  // Week 17 Dec starts 2026-12-16T16:00Z. 59 days later is 2027-02-13T16:00Z.
  assert.equal(ordersOutOfWindow('2026-12-17', new Date('2027-02-13T15:59:00Z')), false)
  assert.equal(ordersOutOfWindow('2026-12-17', new Date('2027-02-13T16:01:00Z')), true)
  assert.equal(ordersOutOfWindow('2026-12-17', new Date('2026-12-24T00:00:00Z')), false)
  assert.equal(ordersOutOfWindow('2026-10-29', new Date('2027-01-07T15:00:00Z')), true)
})

const ord = (o: Partial<ShopifyOrderNode> & { at: string; cur: string; orig?: string; ref?: string; loc?: string | null }): ShopifyOrderNode => ({
  processedAt: o.at, cancelledAt: o.cancelledAt ?? null, test: o.test ?? false,
  retailLocation: o.loc === null ? null : { name: o.loc ?? 'Central Market (Kiosk)' },
  currentTotalPriceSet: { shopMoney: { amount: o.cur } }, totalPriceSet: { shopMoney: { amount: o.orig ?? o.cur } }, totalRefundedSet: { shopMoney: { amount: o.ref ?? '0.00' } },
})
test('Shopify orders → hourly: current total minus refunds, by processedAt hour; cancelled/test/other location skipped', () => {
  // Returned item (current already lower), money-only refund (current unchanged), removal before pay.
  assert.equal(orderSaleSen(ord({ at: 'x', cur: '30.00', orig: '50.00', ref: '20.00' })), 3000)
  assert.equal(orderSaleSen(ord({ at: 'x', cur: '50.00', orig: '50.00', ref: '15.50' })), 3450)
  assert.equal(orderSaleSen(ord({ at: 'x', cur: '40.00', orig: '50.00', ref: '0' })), 4000)
  assert.equal(orderSaleSen(ord({ at: 'x', cur: '0.00', orig: '20.00', ref: '25.00' })), 0)
  const res = ordersToHourly([
    ord({ at: '2026-12-17T03:10:00Z', cur: '45.90' }),
    ord({ at: '2026-12-17T03:55:00+00:00', cur: '50.00', orig: '50.00', ref: '10.00' }), // refund → 40
    ord({ at: '2026-12-17T11:05:00+08:00', cur: '12.00' }), // 03:05Z, same hour
    ord({ at: '2026-12-17T04:00:00Z', cur: '9.99', cancelledAt: '2026-12-17T05:00:00Z' }),
    ord({ at: '2026-12-17T04:00:00Z', cur: '9.99', test: true }),
    ord({ at: '2026-12-17T04:00:00Z', cur: '9.99', loc: 'Online Store HQ' }),
    ord({ at: '2026-12-17T04:00:00Z', cur: '9.99', loc: null }),
    ord({ at: '2026-12-17T05:30:00Z', cur: '20.00' }),
  ], 'Central Market (Kiosk)')
  assert.deepEqual(res.hourly, [{ h: '2026-12-17T03:00:00Z', s: 97.9, src: 'shopify' }, { h: '2026-12-17T05:00:00Z', s: 20, src: 'shopify' }])
  assert.deepEqual([res.counted, res.cancelled, res.test, res.other_location], [4, 1, 1, 2])
  assert.equal(ptOrdersQuery(WEEK), "processed_at:>='2026-12-16T16:00:00Z' processed_at:<'2026-12-23T16:00:00Z' test:false -status:cancelled")
})

test('till sums: not test, not voided, by MYT hour of created_at on the business day', () => {
  const h = tillToHourly([
    { business_day: '2026-12-29', created_at: '2026-12-29T03:15:00Z', total: '45.00' },
    { business_day: '2026-12-29', created_at: '2026-12-29T11:40:00+08:00', total: 10.5 },
    { business_day: '2026-12-29', created_at: '2026-12-29T03:20:00Z', total: '99.00', is_test: true },
    { business_day: '2026-12-29', created_at: '2026-12-29T03:25:00Z', total: '88.00', voided_at: '2026-12-29T03:30:00Z' },
    { business_day: '2026-12-29', created_at: '2026-12-29T13:59:00Z', total: '7.00' }, // 21:59 MYT
  ])
  assert.deepEqual(h, [{ h: '2026-12-29T03:00:00Z', s: 55.5, src: 'till' }, { h: '2026-12-29T13:00:00Z', s: 7, src: 'till' }])
})

test('roster suggestions: most minutes inside the shift (≥30), till days only, weekend hours', () => {
  const at = (day: string, h: number, m = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + ((h - 8) * 60 + m) * 60_000).toISOString()
  const s = suggestRoster('2026-12-24', [
    { staff_id: A.id, business_day: '2026-12-28', from: at('2026-12-28', 10), to: at('2026-12-28', 22) }, // 28 Dec is a Shopify day: ignored
    { staff_id: A.id, business_day: '2026-12-29', from: at('2026-12-29', 9, 50), to: at('2026-12-29', 16, 10) },
    { staff_id: B.id, business_day: '2026-12-29', from: at('2026-12-29', 15), to: at('2026-12-29', 22) },
    { staff_id: C.id, business_day: '2026-12-29', from: at('2026-12-29', 16), to: at('2026-12-29', 16, 20) }, // 20 min: too short
    { staff_id: C.id, business_day: '2026-12-30', from: at('2026-12-30', 12), to: at('2026-12-30', 13) },
    { staff_id: B.id, business_day: '2026-12-30', from: at('2026-12-30', 13), to: at('2026-12-30', 15) },
  ])
  assert.deepEqual(s.map((x) => [x.business_day, x.shift, x.staff_id, x.minutes, x.others.map((o) => [o.staff_id, o.minutes])]), [
    ['2026-12-29', 'morning', A.id, 360, [[B.id, 60]]],
    ['2026-12-29', 'evening', B.id, 360, []],
    ['2026-12-30', 'morning', B.id, 120, [[C.id, 60]]],
  ])
  // Weekend after the switch (Sat 2 Jan 2027): morning 10–17, evening 15–22 overlap.
  const w = suggestRoster('2026-12-31', [{ staff_id: A.id, business_day: '2027-01-02', from: at('2027-01-02', 14), to: at('2027-01-02', 18) }])
  assert.deepEqual(w.map((x) => [x.shift, x.minutes]), [['morning', 180], ['evening', 180]])
})

// ── Sheet ────────────────────────────────────────────────────────────────────
const HEADER = ['DATE', 'DAY', 'NAME', 'PHONE NO.']
const DAYN = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
/** A fake CM PT tab: month blocks for the given (year, month) list. Two rows per day. */
function fakeSheet(months: [number, number, string?][], fill?: (day: string, row: number, rowsArr: Grid) => void): Grid {
  const g: Grid = [['CM PT ROSTER']]
  for (const [y, m, label] of months) {
    g.push([label ?? ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEPT', 'OCT', 'NOV', 'DEC'][m - 1]])
    g.push([...HEADER])
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
    for (let d = 1; d <= days; d++) {
      const day = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
      g.push([d === 30 ? '30*' : String(d), DAYN[dow] + ' '])
      g.push([])
      fill?.(day, g.length - 2, g)
    }
    g.push([])
  }
  return g
}
const NOW = new Date('2026-12-24T04:00:00Z')

test('month headers: DEC / December / SEPT / March 2025; not words that are not months', () => {
  assert.deepEqual(monthHeader('DEC'), { month: 12, year: null })
  assert.deepEqual(monthHeader(' December '), { month: 12, year: null })
  assert.deepEqual(monthHeader('SEPT'), { month: 9, year: null })
  assert.deepEqual(monthHeader('March 2025'), { month: 3, year: 2025 })
  assert.equal(monthHeader('DATE'), null); assert.equal(monthHeader('MA'), null); assert.equal(monthHeader('DECK'), null)
})

test('blocks get years in order; the last DEC is 2026, the 2025 DEC is not used', () => {
  const g = fakeSheet([[2025, 11], [2025, 12], [2026, 1], [2026, 11], [2026, 12]])
  const b = findBlocks(g, NOW)
  assert.deepEqual(b.map((x) => `${x.year}-${x.month}`), ['2025-11', '2025-12', '2026-1', '2026-11', '2026-12'])
  const rows = locateWeek(g, WEEK, NOW)
  assert.equal(rows.length, 7)
  assert.ok(rows[0].row1 > b[4].headerRow) // in the 2026 DEC block
  assert.equal(g[rows[0].row1][0], '17'); assert.equal(rows[0].row2, rows[0].row1 + 1)
  { const gg = fakeSheet([[2026, 11], [2026, 12]]); assert.equal(gg[locateWeek(gg, '2026-11-26', NOW)[4].row1][0], '30*') } // "30*" is day 30
})

test('week spanning months: needs the next month block after this one; clear error if missing', () => {
  const g = fakeSheet([[2026, 1], [2026, 12]]) // JAN 2026 exists but no JAN 2027
  assert.throws(() => locateWeek(g, '2026-12-31', NOW), (e: unknown) => e instanceof SheetLayoutError && /No JAN 2027 block/.test((e as Error).message))
  const g2 = fakeSheet([[2026, 12], [2027, 1]])
  const rows = locateWeek(g2, '2026-12-31', NOW)
  assert.ok(rows[1].row1 > rows[0].row1) // 1 Jan after 31 Dec
})

test('day name mismatch (wrong year in a block) refuses to write', () => {
  const g = fakeSheet([[2025, 12, 'DEC 2026']]) // laid out for 2025 but labelled 2026
  assert.throws(() => locateWeek(g, WEEK, NOW), /should be THU/)
})

test('write plan: C only if empty, H–K per line, full-day evening blanks, O–R summary with =SUM and text account', () => {
  const g = fakeSheet([[2026, 12]], (day, row, arr) => { if (day === '2026-12-18') arr[row][COL.C] = 'Someone Else' })
  const res = computeWeek({ weekStart: WEEK, hourly: [sale('2026-12-17', 11, 450), sale('2026-12-21', 10, 650), sale('2026-12-21', 17, 1250)], roster: [r('2026-12-17', 'morning', A), r('2026-12-18', 'morning', B), r('2026-12-21', 'morning', A), r('2026-12-21', 'evening', A)], staff: STAFF })
  const payout = payoutList(res.per_pt, STAFF)
  const plan = planWrite({ grid: g, weekStart: WEEK, lines: res.lines, payout, now: NOW })
  const rows = locateWeek(g, WEEK, NOW)
  const thu = rows[0].row1 + 1, fri = rows[1].row1 + 1, mon = rows[4].row1 + 1
  const ranges = plan.updates.map((u) => u.range)
  assert.ok(ranges.includes(`'CM PT'!C${thu}:C${thu}`))
  assert.ok(!ranges.includes(`'CM PT'!C${fri}:C${fri}`)) // not overwritten
  assert.ok(plan.warnings.some((w) => /Someone Else/.test(w)))
  assert.deepEqual(plan.updates.find((u) => u.range === `'CM PT'!H${thu}:K${thu}`)!.values, [[6, 450, 80, '20 incentive']])
  assert.deepEqual(plan.updates.find((u) => u.range === `'CM PT'!H${mon}:K${mon}`)!.values, [[12, 650, 270, '50 incentive']])
  assert.deepEqual(plan.updates.find((u) => u.range === `'CM PT'!H${mon + 1}:K${mon + 1}`)!.values, [['', 1250, '', '100 incentive']])
  // Summary: label on the row above Thursday, then one row per PT.
  assert.equal(plan.summary.label_row, thu - 1)
  assert.deepEqual(plan.updates.find((u) => u.range === `'CM PT'!O${thu - 1}:R${thu - 1}`)!.values, [['17/12 - 23/12', '', '', '']])
  assert.deepEqual(plan.updates.find((u) => u.range === `'CM PT'!O${thu}:R${thu}`)!.values, [['Test Aina', "'1111222233334444", 'Bank One', `=SUM(J${thu},J${mon})`]])
  assert.deepEqual(plan.updates.find((u) => u.range === `'CM PT'!O${thu + 1}:R${thu + 1}`)!.values, [['Test Badrul', "'0099887766", 'Bank Two', `=SUM(J${fri})`]])
  // Never touches columns A, B, D–G or L–N.
  for (const u of plan.updates) assert.match(u.range, /^'CM PT'!(C\d+:C\d+|H\d+:K\d+|O\d+:R\d+)$/)
})

test('write plan: O–R not empty → next empty rows; a label XCMS did not write → refuse; XCMS rewrite in place', () => {
  const g = fakeSheet([[2026, 12]])
  const thu0 = locateWeek(g, WEEK, NOW)[0].row1
  g[thu0][COL.O] = 'old note'
  const res = computeWeek({ weekStart: WEEK, hourly: [], roster: [r('2026-12-17', 'morning', A)], staff: STAFF })
  const payout = payoutList(res.per_pt, STAFF)
  const p1 = planWrite({ grid: g, weekStart: WEEK, lines: res.lines, payout, now: NOW })
  assert.equal(p1.summary.label_row, thu0 + 2) // label row thu0-1+1… first 2 free rows after "old note"
  assert.ok(p1.warnings.some((w) => /not empty/.test(w)))
  const g2 = fakeSheet([[2026, 12]]); g2[thu0 + 5] = g2[thu0 + 5] ?? []; g2[thu0 + 5][COL.O] = '17/12 - 23/12'
  assert.throws(() => planWrite({ grid: g2, weekStart: WEEK, lines: res.lines, payout, now: NOW }), /did not write/)
  const p3 = planWrite({ grid: g2, weekStart: WEEK, lines: res.lines, payout, now: NOW, prevSummary: { label_row: thu0 + 6, rows: 3, label: '17/12 - 23/12' } })
  assert.equal(p3.summary.label_row, thu0) // own old rows cleared; summary at its normal place
  assert.ok(p3.updates.some((u) => u.range === `'CM PT'!O${thu0 + 6}:R${thu0 + 6}` && u.values[0].every((v) => v === '')))
})

test('read-back check: numbers, text account without apostrophe, formulas; mismatches reported', () => {
  const g = fakeSheet([[2026, 12]])
  const res = computeWeek({ weekStart: WEEK, hourly: [sale('2026-12-17', 11, 450)], roster: [r('2026-12-17', 'morning', A)], staff: STAFF })
  const plan = planWrite({ grid: g, weekStart: WEEK, lines: res.lines, payout: payoutList(res.per_pt, STAFF), now: NOW })
  const back: Grid = g.map((row) => [...row])
  for (const u of plan.updates) {
    const m = u.range.match(/!([A-Z])(\d+):([A-Z])\d+$/)!
    const c0 = m[1].charCodeAt(0) - 65, rr = Number(m[2]) - 1
    back[rr] = back[rr] ?? []
    u.values[0].forEach((v, i) => { back[rr][c0 + i] = typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v })
  }
  assert.deepEqual(verifyWrite(back, plan.expect), [])
  const thu = locateWeek(g, WEEK, NOW)[0].row1
  back[thu][COL.J] = 79
  const bad = verifyWrite(back, plan.expect)
  assert.equal(bad.length, 1); assert.match(bad[0], new RegExp(`^J${thu + 1}: expected 80`))
})

test('mergeRanges keeps columns apart (E is never fetched)', () => {
  const g = mergeRanges([{ startCol: 0, values: [['1', 'THU', 'X']] }, { startCol: 7, values: [[6, 100]] }, { startCol: 14, values: [['lbl']] }])
  assert.equal(g[0][2], 'X'); assert.equal(g[0][4], undefined); assert.equal(g[0][7], 6); assert.equal(g[0][14], 'lbl')
})

test('import: unique names (case/space-insensitive), latest phone/bank, recent flag, no header words', () => {
  const g = fakeSheet([[2026, 10], [2026, 11], [2026, 12]], (day, row, arr) => {
    if (day === '2026-10-01') { arr[row][2] = 'Test Old'; arr[row][3] = '0100000001'; arr[row][5] = '5550001'; arr[row][6] = 'Bank Old' }
    if (day === '2026-10-02') { arr[row][2] = 'test  aina'; arr[row][3] = '0100000002'; arr[row][5] = '9990001'; arr[row][6] = 'Bank A' }
    if (day === '2026-12-03') { arr[row][2] = 'Test Aina'; arr[row][3] = '0100000003'; arr[row][5] = "'9990002"; arr[row][6] = '' }
    if (day === '2026-12-04') { arr[row + 1][2] = 'NAME' }
  })
  const rows = parseImport(g, NOW)
  assert.deepEqual(rows.map((x) => x.name), ['Test Aina', 'Test Old'])
  const a = rows[0]
  assert.deepEqual([a.phone, a.bank_account_no, a.bank_name, a.shifts, a.recent], ['0100000003', '9990002', 'Bank A', 2, true])
  assert.equal(rows[1].recent, false)
})

// ── Kiosks ──────────────────────────────────────────────────────────────────
test('kiosk sales source: CM = Shopify before CM_TILL_START then till; another kiosk = till from its own start, nothing before', () => {
  const cm = kioskSourceFor({ code: 'cm', till_start: '2026-12-29' })
  assert.equal(cm, salesSourceFor)
  assert.equal(cm('2026-12-28'), 'shopify'); assert.equal(cm('2026-12-29'), 'till')
  const sw = kioskSourceFor({ code: 'sunway', till_start: '2027-01-01' })
  assert.deepEqual(['2026-12-28', '2026-12-31', '2027-01-01', '2027-02-01'].map(sw), ['none', 'none', 'till', 'till'])
  // A 'none' day: no Shopify, no till, no flags, nothing to suggest.
  const m = mergeSources({ weekStart: '2026-12-31', shopify: null, till: [sale('2026-12-31', 11, 50), sale('2027-01-01', 11, 70)], now: new Date('2027-01-10T00:00:00Z'), sourceFor: sw })
  assert.deepEqual(m.hourly.map((h) => h.s), [70], 'a sale before the till start is not counted')
  assert.deepEqual(m.flags.map((f) => [f.kind, (f as { business_day?: string }).business_day]), [['till_no_sales', '2027-01-02'], ['till_no_sales', '2027-01-03'], ['till_no_sales', '2027-01-04'], ['till_no_sales', '2027-01-05'], ['till_no_sales', '2027-01-06']])
  assert.equal(salesSourceText(m.day_sources), 'Sales: not open 31 Dec · XCMS till 1–6 Jan')
  assert.deepEqual(suggestRoster('2026-12-24', [{ staff_id: A.id, business_day: '2026-12-29', from: utc('2026-12-29', 10), to: utc('2026-12-29', 16) }], sw), [])
})

test('combine kiosks: lines and days labelled, tiers stay per shift per kiosk, one total per PT, bank flag once, two-kiosk clash flagged', () => {
  const day = '2026-12-17' // Thursday
  const cmW = computeWeek({ weekStart: WEEK, hourly: [sale(day, 11, 450)], roster: [r(day, 'morning', A), r('2026-12-18', 'morning', C)], staff: STAFF })
  const swW = computeWeek({ weekStart: WEEK, hourly: [sale(day, 18, 650), sale('2026-12-19', 12, 99)], roster: [r(day, 'evening', A), r('2026-12-18', 'morning', C)], staff: STAFF })
  const c = combineKioskWeeks([{ kiosk_id: 'k-cm', kiosk: 'CM', result: cmW }, { kiosk_id: 'k-sw', kiosk: 'Sunway', result: swW }], STAFF)
  assert.deepEqual(c.lines.map((l) => [l.business_day, l.kiosk, l.shift, l.staff_name, l.commission_tier, l.pay]), [
    [day, 'CM', 'morning', 'Test Aina', 20, 80],
    [day, 'Sunway', 'evening', 'Test Aina', 50, 110], // 650 alone: CM's 450 is not added
    ['2026-12-18', 'CM', 'morning', 'Test Chong', 0, 60],
    ['2026-12-18', 'Sunway', 'morning', 'Test Chong', 0, 60],
  ])
  assert.deepEqual(c.per_pt.map((p) => [p.staff_name, p.shifts, p.hours, p.sales, p.pay]), [['Test Aina', 2, 12, 1100, 190], ['Test Chong', 2, 12, 0, 120]])
  assert.equal(c.total_pay, 310); assert.equal(c.total_sales, 450 + 650 + 99); assert.equal(c.unassigned_sales, 99)
  assert.equal(c.days.length, 14); assert.deepEqual([...new Set(c.days.map((d) => d.kiosk))], ['CM', 'Sunway'])
  const kinds = c.flags.map((f) => `${f.kind}:${f.kiosk ?? ''}`).sort()
  assert.deepEqual(kinds, ['missing_bank:', 'no_pt:Sunway', 'two_kiosks:', 'zero_sales:CM', 'zero_sales:Sunway'])
  // One kiosk only = the kiosk's own result, labelled.
  const one = combineKioskWeeks([{ kiosk_id: 'k-cm', kiosk: 'CM', result: cmW }], STAFF)
  assert.equal(one.total_pay, cmW.total_pay); assert.deepEqual(one.per_pt, cmW.per_pt)
  assert.deepEqual(one.flags.map((f) => f.kind).sort(), cmW.flags.map((f) => f.kind).sort())
  assert.throws(() => combineKioskWeeks([], STAFF))
})

test('sheet: another kiosk\'s shifts go below the weekly summary with the kiosk first; R adds them; CM rows untouched', () => {
  const g = fakeSheet([[2026, 12]], () => {})
  const lines = [
    { business_day: '2026-12-17', shift: 'morning' as const, staff_id: A.id, staff_name: A.name, hours: 6, sales: 450, base_pay: 60, commission: 20, commission_tier: 20 as const, pay: 80, full_day: false, note: '20 incentive', kiosk: 'CM' },
    { business_day: '2026-12-17', shift: 'evening' as const, staff_id: A.id, staff_name: A.name, hours: 6, sales: 650, base_pay: 60, commission: 50, commission_tier: 50 as const, pay: 110, full_day: false, note: '50 incentive', kiosk: 'Sunway' },
  ]
  const plan = planWrite({ grid: g, weekStart: WEEK, lines, payout: payoutList([{ staff_id: A.id, staff_name: A.name, shifts: 2, hours: 12, sales: 1100, commission: 70, pay: 190 }], STAFF), now: NOW })
  assert.equal(plan.summary.rows, 3)
  const or = new Map(plan.updates.filter((u) => /!O/.test(u.range)).map((u) => [Number(u.range.match(/!O(\d+):/)![1]), u.values[0]]))
  const swRow = plan.summary.label_row + 2
  assert.deepEqual(or.get(swRow), ['Sunway · Thu 17/12 · Evening', 'Test Aina', '6h · RM650.00', 110])
  assert.match(String(or.get(swRow - 1)![3]), new RegExp(`^=SUM\\(J\\d+,R${swRow}\\)$`))
  // Only one H–K write (the CM morning row); the CM evening row is not written.
  assert.equal(plan.updates.filter((u) => /!H\d+:K/.test(u.range)).length, 1)
})

console.log(`\n${passed}/${results.length} passed`)
