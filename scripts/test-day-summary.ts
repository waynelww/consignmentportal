// End-of-day summary texts. Run: npx tsx scripts/test-day-summary.ts
// Crew text must never carry profit, costs, fixed cost or the MVP.
import assert from 'node:assert/strict'
import { buildCrewSummary, buildManagementSummary, type DaySummaryInput, type ManagementExtras } from '../lib/events/day-summary'

const input: DaySummaryInput = {
  eventName: 'KL Bike',
  dayLabel: 'Sat 20 Dec',
  dayTeamSales: 1850,
  cumulativeSales: 2400,
  goal: 3260,
  bonusTiers: [20, 50, 100],
  people: [
    { name: 'Aini', sales: 900, tier: 2 },
    { name: 'Ben', sales: 700, tier: 1 },
    { name: 'Chong', sales: 250, tier: 0 },
  ],
  tomorrow: { label: 'Sun 21 Dec', perPerson: [600, 800, 1200] },
}

const crew = buildCrewSummary(input)
assert.ok(crew.startsWith('*KL Bike – Sales Sat 20 Dec* 📊'))
assert.ok(crew.includes('Team sales today: RM1,850'))
assert.ok(crew.includes('Team total so far: RM2,400 of the RM3,260 team goal (73%)'))
assert.ok(!crew.includes('Team goal reached'))
assert.ok(crew.includes('🥈 Aini: RM900 · Tier 2 (RM50)'))
assert.ok(crew.includes('Ben: RM700 · Tier 1 (RM20)'))
assert.ok(crew.includes('Chong: RM250 · no tier yet'))
assert.ok(crew.includes('Top 3 today: 1. Aini RM900  2. Ben RM700  3. Chong RM250'))
assert.ok(crew.includes('Tomorrow (Sun 21 Dec), per person: Tier 1 RM600 · Tier 2 RM800 · Tier 3 RM1,200'))
for (const banned of ['profit', 'cost', 'fixed', 'mvp', 'bonuses earned', 'write-off', 'stock sold']) {
  assert.ok(!crew.toLowerCase().includes(banned), `crew summary must not contain "${banned}"`)
}

// Goal reached: a line says so; the amount is still shown with no profit.
const reached = buildCrewSummary({ ...input, cumulativeSales: 3300 })
assert.ok(reached.includes('Team goal reached ✓'))

// Last event day: no tomorrow line; no target: no goal line.
const last = buildCrewSummary({ ...input, tomorrow: null, goal: null })
assert.ok(last.includes('No more event days after today.'))
assert.ok(last.includes('Team total so far: RM2,400'))

const extra: ManagementExtras = {
  fixedCost: 2260,
  profitSoFar: 140,
  bonusesSoFar: 120,
  mvp: { name: 'Aini', average: 450 },
  types: [{ label: 'Ankle', qty: 12 }, { label: 'Crew', qty: 0 }, { label: 'Kids', qty: 3 }],
  writeoffs: { entries: 2, qty: 3 },
  similar: { count: 4, low: 2000, high: 3500, median: 2700 },
  similarNote: null,
}
const mgmt = buildManagementSummary(input, extra)
assert.ok(mgmt.startsWith('*Management · KL Bike – Sales Sat 20 Dec* 📊'))
assert.ok(mgmt.includes('Fixed cost: RM2,260'))
assert.ok(mgmt.includes('Sales needed to unlock bonuses: RM3,260'))
assert.ok(mgmt.includes('Profit so far (sales − fixed cost): RM140'))
assert.ok(mgmt.includes('Bonuses earned so far: RM120'))
assert.ok(mgmt.includes('MVP leader so far: Aini (RM450 a day average)'))
assert.ok(mgmt.includes('Stock sold Sat 20 Dec: Ankle 12 · Kids 3'))
assert.ok(mgmt.includes('Write-offs Sat 20 Dec: 3 pairs (2 entries)'))
assert.ok(mgmt.includes('Similar past events (4): expected RM2,000 – RM3,500 in total sales, median RM2,700'))

// No target saved: costs say so, nothing invented.
const noTarget = buildManagementSummary(input, { ...extra, fixedCost: null, profitSoFar: null, mvp: null, similar: null, similarNote: 'Test event: not compared with past events' })
assert.ok(noTarget.includes('Costs: no target saved for this event'))
assert.ok(noTarget.includes('MVP leader so far: none yet (needs 2 days)'))
assert.ok(noTarget.includes('Test event: not compared with past events'))

console.log('✓ day summary tests passed')
