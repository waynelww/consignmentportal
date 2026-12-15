// Event close report figures and CSV. Run: npx tsx scripts/test-close-report.ts
import assert from 'node:assert/strict'
import { buildCloseReport, closeReportCsv, type CloseReportInput, type ReportSale } from '../lib/events/close-report'

const line = (sku: string, qty: number, price: number, isPair = true) => ({ sku, name: sku, qty, stock_qty: qty, unit_price: price, category: 'crew', is_pair: isPair })
const sale = (id: string, staff: string, name: string, day: string, total: number, extra: Partial<ReportSale> = {}): ReportSale => ({
  id, staff_id: staff, staff_name: name, event_day: day, total, voided_at: null, discount_amount: 0, discount_label: null,
  payment_method: 'cash', items: [line('C1', 2, total / 2)], ...extra,
})

const base: CloseReportInput = {
  eventName: 'KL Bike', status: 'closed', isTest: false,
  days: ['2026-12-18', '2026-12-19'],
  sales: [
    sale('s1', 'a', 'Aini', '2026-12-18', 1000),
    sale('s2', 'b', 'Ben', '2026-12-18', 1200),
    sale('s3', 'a', 'Aini', '2026-12-19', 800),
    sale('s4', 'b', 'Ben', '2026-12-19', 500, { voided_at: '2026-12-19T12:00:00Z' }),
  ],
  personDays: [
    { staff_id: 'a', name: 'Aini', day: '2026-12-18', total: 1000, tier: 2, bonus: 50 },
    { staff_id: 'b', name: 'Ben', day: '2026-12-18', total: 1200, tier: 2, bonus: 50 },
    { staff_id: 'a', name: 'Aini', day: '2026-12-19', total: 800, tier: 1, bonus: 20 },
  ],
  fixedCost: 2260, profitUnlock: 1000,
  mvp: { staff_id: 'a', name: 'Aini', average: 900, days: 2 }, mvpReward: 100,
  writeoffs: [
    { event_day: '2026-12-18', staff: 'Ben', sku: 'C1', name: 'C1', qty: 2, reason_label: 'Damaged', voided: false },
    { event_day: '2026-12-18', staff: 'Ben', sku: 'C1', name: 'C1', qty: 5, reason_label: 'Damaged', voided: true },
  ],
  items: [{ sku: 'C1', name: 'Crew 1', added: 30, sold_pos: 7, sold_outside: 0, removed: 0, written_off: 2, returned: 18, left: 3 }],
  pack: { lines: [{ name: 'Hook – medium', needed: 24, returned: 20, missing: 4 }, { name: 'Foamboard 3', needed: 2, returned: 2, missing: 0 }], losses: [{ name: 'Hook – medium', qty: 1, reason: 'Snapped', by: 'Wayne', at: '2026-12-20' }] },
  photos: { out: 3, back: 0 },
  similar: { count: 4, low: 2000, high: 3500, median: 2700 },
}

const r = buildCloseReport(base)
// Live sales only: 1000 + 1200 + 800 = 3000 (the voided 500 is out).
assert.equal(r.headline.totalSales, 3000)
assert.equal(r.headline.pairs, 6)
assert.equal(r.headline.profit, 3000 - 2260)
assert.equal(r.headline.teamGoal, 3260)
assert.equal(r.headline.goalReached, false)
assert.equal(r.headline.goalDay, null)
assert.equal(r.headline.similarPosition, 'within')

// Goal at 2,500: reached on day 2 (day 1 is 2,200).
const hit = buildCloseReport({ ...base, fixedCost: 1500 })
assert.equal(hit.headline.teamGoal, 2500)
assert.equal(hit.headline.goalReached, true)
assert.equal(hit.headline.goalDay, '2026-12-19')

// By day: crew = part-timers with a live sale that day.
assert.deepEqual(r.byDay.map((d) => [d.day, d.sales, d.crew]), [['2026-12-18', 2200, 2], ['2026-12-19', 800, 1]])
assert.equal(r.byDay[0].perCrew, 1100)

// Part-timers: Aini worked 2 days, total 1800, average 900, best day 18 Dec; Ben's voided sale is not counted.
const aini = r.partTimers.find((p) => p.name === 'Aini')!
const ben = r.partTimers.find((p) => p.name === 'Ben')!
assert.equal(aini.daysWorked, 2)
assert.equal(aini.total, 1800)
assert.equal(aini.averagePerDay, 900)
assert.deepEqual(aini.bestDay, { day: '2026-12-18', total: 1000 })
assert.equal(ben.total, 1200)
assert.equal(ben.daysWorked, 1)
assert.equal(aini.bonusTotal, 70)
assert.equal(aini.mvpReward, 100)
assert.equal(aini.payable, 170)
assert.equal(ben.mvpReward, 0)
assert.equal(ben.payable, 50)
assert.equal(r.bonusTotal, 120)
assert.deepEqual(r.mvpPayable, { name: 'Aini', reward: 100 })

// Stock: pairs by type, write-offs skip the voided entry, packing shows only lines missing on pack-back.
assert.ok(r.stock.types.length > 0)
assert.equal(r.stock.totals.sold, 7)
assert.equal(r.stock.totals.returned, 18)
assert.equal(r.writeoffs.entries, 1)
assert.equal(r.writeoffs.qty, 2)
assert.deepEqual(r.packing?.missingOnBack.map((l) => l.name), ['Hook – medium'])
assert.equal(r.packing?.losses.length, 1)

// No target saved: costs and goal are unknown, not zero.
const noTarget = buildCloseReport({ ...base, fixedCost: null, mvp: null, similar: null, pack: null, photos: null })
assert.equal(noTarget.headline.profit, null)
assert.equal(noTarget.headline.teamGoal, null)
assert.equal(noTarget.headline.similarPosition, null)
assert.equal(noTarget.partTimers.find((p) => p.name === 'Aini')!.mvpReward, 0)
assert.equal(noTarget.packing, null)

// CSV: sections, quoting, and the figures.
const csv = closeReportCsv(base, r)
assert.ok(csv.startsWith('Headline\nmeasure,value\n'))
assert.ok(csv.includes('Total sales (RM),3000'))
assert.ok(csv.includes('Part-timers\nname,days worked'))
assert.ok(csv.includes('Aini,2,1800,900,2026-12-18,1000,70,100,170'))
assert.ok(csv.includes('Packing: missing on pack-back'))
assert.ok(!csv.includes('Ben,2026-12-19,500'), 'voided sale must not appear')
assert.ok(csv.includes('Packing photos\nstage,count\nPack-out,3'))
const quoted = closeReportCsv({ ...base, eventName: 'Bike, "KL"' }, r)
assert.ok(quoted.includes('Event,"Bike, ""KL"""'))

console.log('✓ close report tests passed')
