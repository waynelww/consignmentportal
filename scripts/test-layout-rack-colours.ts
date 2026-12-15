// Tests for "a colour is on one pegboard rack only": Auto never repeats a colour across racks and respects
// Manual racks, the picker blocks colours another rack has, old duplicates warn but load and save, a new
// duplicate is refused, and tables / boxes are left out. Pure: no database, no browser.
// Run: npx tsx scripts/test-layout-rack-colours.ts
import assert from 'node:assert/strict'
import { DEFAULT_HOOK_PAIRS, layoutHooks } from '../lib/layout/hooks'
import { applyAutoRacks, planAutoRack, type Rankings } from '../lib/layout/auto-colours'
import { materialiseHooks } from '../lib/layout/rack-hooks'
import { coloursOnOtherRacks, colourHolders, duplicateColours, duplicateWarnings, duplicateWarningsOn, newDuplicateMessages, racksInPlanOrder, rackName } from '../lib/layout/rack-colours'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log('ok -', name)
}

const CELL = { size: 0.5, unit: 'm' as const }
const LAYOUT = layoutHooks({})
const CAT: Record<string, string> = {}
const categoryOf = (pid: string) => CAT[pid] ?? 'ankle'
const label = (pid: string) => pid.replace(/^C(\d+)$/, 'Colour $1').replace(/^AQUA$/, 'Aqua Blue')

const RACK: FixtureDef = {
  id: 'fx-rack', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', height: null, style: 'pegboard',
  recipe: [{ part_id: 'stand', qty: 2, role: 'stand' }, { part_id: 'pb-reg', qty: 4, role: 'pegboard' }],
  quantity_owned: 2, display_capacity: 0, color: null, photo_url: null, notes: null, active: true, accessories: [],
}
const TABLE: FixtureDef = { ...RACK, id: 'fx-table', name: 'Table', style: 'counter', recipe: undefined, display_capacity: 20 }
const DEFS = new Map<string, FixtureDef>([[RACK.id, RACK], [TABLE.id, TABLE]])

function rack(id: string, x: number, y: number, over: Partial<PlacedFixture> = {}): PlacedFixture {
  return {
    id, fixture_id: 'fx-rack', x, y, rotation: 0, types: ['ankle'], product_ids: [],
    patches: false, colour_mode: 'auto', ...over,
  }
}
function layout(items: PlacedFixture[]): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, cell: CELL, booth: { width: 7, depth: 7, unit: 'm' }, items, zones: [] }
}
const ranks = (ids: string[]) => ids.map((colour, i) => ({ colour, score: 1000 - i, source: 'history' as const, pairs: 1000 - i, eventDays: 3 }))
const colours = (n: number, prefix = 'C') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`)

// ── Plan order ──────────────────────────────────────────────────────────────────────

test('plan order: top-left first (row by row from the top, then left to right)', () => {
  const items = [rack('c', 0, 5), rack('b', 4, 0), rack('a', 0, 0)]
  assert.deepEqual(racksInPlanOrder(items).map((i) => i.id), ['a', 'b', 'c'])
})

test('names: racks are numbered among racks of the same fixture, as in the change log', () => {
  const content = layout([rack('a', 0, 0), rack('b', 4, 0)])
  assert.equal(rackName(content, content.items[1], DEFS), 'Regular rack 2')
})

// ── Auto never repeats a colour ─────────────────────────────────────────────────────

test('Auto: racks are filled in plan order and never share a colour (top-left gets the best)', () => {
  // 3 Auto racks of 24 hooks each: 60 colours split 24 / 24 / 12 in plan order. Items are listed out of order.
  const rankings: Rankings = new Map([['ankle', ranks(colours(60))]])
  const content = layout([rack('r3', 0, 4), rack('r2', 4, 0), rack('r1', 0, 0)])
  const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: null })
  const by = new Map(res.content.items.map((i) => [i.id, i.product_ids]))
  assert.ok(by.get('r1')!.includes('C1'), 'top-left rack takes the best seller')
  assert.ok(by.get('r2')!.includes('C25'), 'the next rack takes the next best that is not taken')
  assert.ok(by.get('r3')!.includes('C49'))
  const all = [...by.values()].flat()
  assert.equal(new Set(all).size, all.length, 'no colour on two racks')
  assert.equal(duplicateColours(res.content, DEFS).size, 0)
})

test('Auto: never takes a colour that a Manual rack has', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(30))]])
  const manual = rack('m', 4, 0, { colour_mode: 'manual', product_ids: ['C1', 'C2'], hooks: { C1: 1, C2: 1 } })
  const auto = rack('a', 0, 0)
  const res = applyAutoRacks(layout([auto, manual]), { defs: DEFS, rankings, final: false, only: null })
  const a = res.content.items.find((i) => i.id === 'a')!
  assert.equal(a.product_ids.includes('C1') || a.product_ids.includes('C2'), false)
  assert.equal(a.product_ids[0], 'C3', 'the first two best are the Manual rack\'s, so Auto starts at the third')
  // The Manual rack is not touched.
  assert.deepEqual(res.content.items.find((i) => i.id === 'm'), manual)
})

test('Auto: a colour another Auto rack keeps (not refreshed this time) is also left alone', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(30))]])
  const keep = rack('keep', 4, 0, { product_ids: ['C1'], hooks: { C1: 2 } })
  const auto = rack('a', 0, 0)
  const res = applyAutoRacks(layout([auto, keep]), { defs: DEFS, rankings, final: false, only: new Set(['a']) })
  assert.equal(res.content.items.find((i) => i.id === 'a')!.product_ids.includes('C1'), false)
  assert.deepEqual(res.content.items.find((i) => i.id === 'keep'), keep)
})

test('Auto: an old duplicate is fixed on refresh; the first rack in plan order keeps the colour', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(30))]])
  const first = rack('first', 0, 0, { product_ids: ['C1'], hooks: { C1: 2 } })
  const second = rack('second', 4, 0, { product_ids: ['C1'], hooks: { C1: 2 } })
  const res = applyAutoRacks(layout([second, first]), { defs: DEFS, rankings, final: false, only: null })
  const holders = colourHolders(res.content, DEFS).get('C1') ?? []
  assert.deepEqual(holders.map((h) => h.id), ['first'])
  assert.ok(res.changed.includes('second'))
  assert.equal(res.content.items.find((i) => i.id === 'second')!.product_ids.includes('C1'), false)
})

test('Auto: a rack with no type is left as it is, and its colours still count as taken', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(30))]])
  const untyped = rack('u', 0, 0, { types: [], product_ids: ['C1'], hooks: { C1: 1 } })
  const other = rack('o', 4, 0)
  assert.equal(planAutoRack(untyped, RACK, LAYOUT, rankings), null)
  const res = applyAutoRacks(layout([untyped, other]), { defs: DEFS, rankings, final: false, only: null })
  assert.equal(res.content.items.find((i) => i.id === 'o')!.product_ids.includes('C1'), false)
})

test('Auto: on a panel change the rack refills and still avoids other racks\' colours', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(60))]])
  const a = rack('a', 0, 0, { product_ids: colours(24), hooks: Object.fromEntries(colours(24).map((c) => [c, 1])), panels: 3 })
  const b = rack('b', 4, 0, { product_ids: ['C60'], hooks: { C60: 1 }, colour_mode: 'manual' })
  const content = materialiseHooks(layout([a, b]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: new Set(['a']) })
  const out = res.content.items.find((i) => i.id === 'a')!
  assert.equal(Object.values(out.hooks ?? {}).reduce((s, n) => s + n, 0), 18)
  assert.equal(out.product_ids.includes('C60'), false)
})

// ── Picker ────────────────────────────────────────────────────────────────────────────

test('picker: a colour on another rack is blocked there, labelled with that rack', () => {
  const content = layout([rack('r1', 0, 0, { product_ids: ['C1', 'C2'] }), rack('r2', 4, 0, { product_ids: ['C3'] })])
  const blocked = coloursOnOtherRacks(content, DEFS, 'r2')
  assert.equal(blocked.get('C1'), 'Regular rack 1')
  assert.equal(blocked.get('C2'), 'Regular rack 1')
  assert.equal(blocked.has('C3'), false, 'its own colour is not blocked')
  assert.equal(blocked.has('C9'), false)
})

test('picker: a rack\'s own colours are never blocked on it', () => {
  const content = layout([rack('r1', 0, 0, { product_ids: ['C1'] }), rack('r2', 4, 0)])
  assert.equal(coloursOnOtherRacks(content, DEFS, 'r1').has('C1'), false)
})

test('picker: a table or box holding a colour does not block it on a rack', () => {
  const table = rack('t', 0, 4, { fixture_id: 'fx-table', types: [], product_ids: ['C9'] })
  const content = layout([table, rack('r1', 4, 0)])
  assert.equal(coloursOnOtherRacks(content, DEFS, 'r1').has('C9'), false)
  assert.equal(colourHolders(content, DEFS).has('C9'), false)
})

// ── Old duplicates: warn, load and save ───────────────────────────────────────────────

const OLD: LayoutContent = layout([
  rack('m1', 0, 0, { colour_mode: 'manual', product_ids: ['AQUA'], hooks: { AQUA: 2 } }),
  rack('m2', 4, 0, { colour_mode: 'manual', product_ids: ['AQUA'], hooks: { AQUA: 2 } }),
])

test('old duplicates: the Plan and the rack panel warn in one line each', () => {
  assert.deepEqual(duplicateWarnings(OLD, DEFS, label), ['Aqua Blue is on 2 racks'])
  assert.deepEqual(duplicateWarningsOn(OLD, DEFS, 'm1', label), ['Aqua Blue is on 2 racks'])
  assert.deepEqual(duplicateWarningsOn(OLD, DEFS, 'm2', label), ['Aqua Blue is on 2 racks'])
})

test('old duplicates: a rack without the colour shows no warning', () => {
  const content = layout([...OLD.items, rack('other', 0, 4, { colour_mode: 'manual', product_ids: ['C5'], hooks: { C5: 1 } })])
  assert.deepEqual(duplicateWarningsOn(content, DEFS, 'other', label), [])
})

test('old duplicates: a save that keeps them is allowed (nothing new)', () => {
  assert.deepEqual(newDuplicateMessages(OLD, OLD, DEFS, label), [])
})

test('old duplicates: a save that changes other things and keeps the same duplicate is allowed', () => {
  const next = layout([
    { ...OLD.items[0], x: 1 },
    OLD.items[1],
  ])
  assert.deepEqual(newDuplicateMessages(OLD, next, DEFS, label), [])
})

test('old duplicates: taking the colour off one rack is allowed and clears the warning', () => {
  const next = layout([OLD.items[0], { ...OLD.items[1], product_ids: [], hooks: {} }])
  assert.deepEqual(newDuplicateMessages(OLD, next, DEFS, label), [])
  assert.deepEqual(duplicateWarnings(next, DEFS, label), [])
})

test('old duplicates: Manual racks are left alone when Auto runs', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(30))]])
  const res = applyAutoRacks(OLD, { defs: DEFS, rankings, final: false, only: null })
  assert.deepEqual(res.changed, [])
  assert.deepEqual(res.content.items, OLD.items)
})

// ── A new duplicate is refused ─────────────────────────────────────────────────────────

test('new duplicate: adding a colour another rack has is refused, naming both racks', () => {
  const prev = layout([rack('r1', 0, 0, { colour_mode: 'manual', product_ids: ['AQUA'], hooks: { AQUA: 2 } }), rack('r2', 4, 0, { colour_mode: 'manual' })])
  const next = layout([prev.items[0], rack('r2', 4, 0, { colour_mode: 'manual', product_ids: ['AQUA'], hooks: { AQUA: 1 } })])
  const msgs = newDuplicateMessages(prev, next, DEFS, label)
  assert.equal(msgs.length, 1)
  assert.match(msgs[0], /Aqua Blue is on Regular rack 1 and Regular rack 2/)
})

test('new duplicate: a brand-new layout with the same colour on two racks is refused', () => {
  const next = layout([rack('r1', 0, 0, { colour_mode: 'manual', product_ids: ['AQUA'] }), rack('r2', 4, 0, { colour_mode: 'manual', product_ids: ['AQUA'] })])
  assert.equal(newDuplicateMessages(null, next, DEFS, label).length, 1)
})

test('new duplicate: a table or box with the same colour is not a duplicate', () => {
  const prev = layout([rack('r1', 0, 0, { colour_mode: 'manual', product_ids: ['AQUA'] })])
  const next = layout([...prev.items, rack('t', 0, 4, { fixture_id: 'fx-table', types: [], product_ids: ['AQUA'] })])
  assert.deepEqual(newDuplicateMessages(prev, next, DEFS, label), [])
})

// ── Sanity ────────────────────────────────────────────────────────────────────────────

test('planner: a colour a rack already holds is not counted as taken against itself', () => {
  const rankings: Rankings = new Map([['ankle', ranks(colours(30))]])
  const plan = planAutoRack(rack('a', 0, 0, { product_ids: ['C1'], hooks: { C1: 1 } }), RACK, LAYOUT, rankings, new Set())
  assert.equal(plan?.product_ids[0], 'C1')
})

console.log(`\ntest-layout-rack-colours: ${passed} tests passed`)
