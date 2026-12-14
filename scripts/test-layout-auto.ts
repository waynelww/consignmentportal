// Tests for Auto colours on pegboard racks: ranking order, collab/patch exclusion, hook limits,
// Manual / Final / Back to auto, no-op saves, and the Manual switch. Pure: no database.
// Run: npx tsx scripts/test-layout-auto.ts
import assert from 'node:assert/strict'
import { rankTypeColours, allocateHooks, isRecentEvent, monthsBefore, type HistoryEventColours } from '../lib/event-history/ranking'
import { applyAutoRacks, autoLine, autoReason, planAutoRack, rackLabel, type Rankings } from '../lib/layout/auto-colours'
import { colourModeOf, enforceManualSwitch, normaliseColourModes, withManualSwitch } from '../lib/layout/colour-mode'
import { isLayoutColour } from '../lib/layout/validate'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log('ok -', name)
}

const TODAY = '2026-12-14'
const ev = (key: string, category: string, endDate: string, days: number, pairs: Record<string, number>): HistoryEventColours => ({
  key, category, endDate, days, pairs: new Map(Object.entries(pairs)),
})
const RECENT = '2026-11-01'  // within six months of TODAY
const OLD = '2026-03-01'     // older than six months

// ---- ranking -------------------------------------------------------------

test('ranking: six months back is the cut-off, recent events are inside it', () => {
  assert.equal(monthsBefore(TODAY, 6), '2026-06-14')
  assert.equal(isRecentEvent(RECENT, TODAY), true)
  assert.equal(isRecentEvent(OLD, TODAY), false)
})

test('ranking: a recent event counts double (order flips against the unweighted order)', () => {
  // White sold 4 pairs in 2 days recently (2/day); Black sold 6 in 2 days long ago (3/day).
  // Weighted: White 2*2 / 2 + 0 = 1.33 ... White wins. Unweighted would give Black first.
  const events = [ev('r', 'bazaar', RECENT, 2, { White: 4 }), ev('o', 'bazaar', OLD, 2, { Black: 6 })]
  const out = rankTypeColours({ colours: ['Black', 'White'], events, eventCategory: 'bazaar', today: TODAY, salesPairs: new Map() })
  assert.deepEqual(out.map((o) => o.colour), ['White', 'Black'])
  assert.equal(out[0].source, 'history')
})

test('ranking: same-category events are used when at least 3 of them have colour data', () => {
  const mall = [ev('m1', 'mall', OLD, 2, { Red: 10 }), ev('m2', 'mall', OLD, 2, { Red: 10 }), ev('m3', 'mall', OLD, 2, { Red: 10 })]
  const bazaar = [ev('b1', 'bazaar', RECENT, 2, { Blue: 100 }), ev('b2', 'bazaar', RECENT, 2, { Blue: 100 })]
  const out = rankTypeColours({ colours: ['Blue', 'Red'], events: [...mall, ...bazaar], eventCategory: 'mall', today: TODAY, salesPairs: new Map() })
  assert.equal(out[0].colour, 'Red', 'Blue only sold at bazaars, which are not used for a mall')
  assert.equal(out.find((o) => o.colour === 'Blue')?.source, 'none')
})

test('ranking: fewer than 3 same-category events falls back to all events', () => {
  const mall = [ev('m1', 'mall', OLD, 2, { Red: 10 }), ev('m2', 'mall', OLD, 2, { Red: 10 })]
  const bazaar = [ev('b1', 'bazaar', RECENT, 2, { Blue: 100 })]
  const out = rankTypeColours({ colours: ['Blue', 'Red'], events: [...mall, ...bazaar], eventCategory: 'mall', today: TODAY, salesPairs: new Map() })
  assert.equal(out[0].colour, 'Blue', 'with only two mall events, all events count')
})

test('ranking: top-up from consignment sales (last 90 days) when fewer than 5 colours have history', () => {
  const events = [ev('h', 'bazaar', RECENT, 2, { Black: 8, White: 4 })]
  const sales = new Map([['Pink', 30], ['Grey', 10], ['Teal', 5], ['Navy', 1], ['Black', 99]])
  const out = rankTypeColours({ colours: ['Black', 'White', 'Pink', 'Grey', 'Teal', 'Navy', 'Olive'], events, eventCategory: 'bazaar', today: TODAY, salesPairs: sales })
  assert.deepEqual(out.map((o) => o.colour), ['Black', 'White', 'Pink', 'Grey', 'Teal', 'Navy', 'Olive'])
  assert.deepEqual(out.map((o) => o.source), ['history', 'history', 'sales', 'sales', 'sales', 'none', 'none'])
  assert.equal(out[2].pairs, 30)
})

test('ranking: no top-up when five or more colours have history', () => {
  const events = [ev('h', 'bazaar', RECENT, 2, { A: 1, B: 2, C: 3, D: 4, E: 5 })]
  const out = rankTypeColours({ colours: ['A', 'B', 'C', 'D', 'E', 'F'], events, eventCategory: 'bazaar', today: TODAY, salesPairs: new Map([['F', 500]]) })
  assert.equal(out.find((o) => o.colour === 'F')?.source, 'none', 'sales do not push out history once five colours have it')
})

test('ranking: every other colour of the type follows, so the rack is never empty', () => {
  const out = rankTypeColours({ colours: ['A1', 'A2', 'A3'], events: [], eventCategory: 'other', today: TODAY, salesPairs: new Map() })
  assert.deepEqual(out.map((o) => o.colour), ['A1', 'A2', 'A3'])
  assert.ok(out.every((o) => o.source === 'none' && o.score === 0))
})

test('hooks: when every score is zero the spare hooks are still shared (rack fills)', () => {
  const h = allocateHooks([{ colour: 'A', score: 0 }, { colour: 'B', score: 0 }, { colour: 'C', score: 0 }], 7)
  assert.equal([...h.values()].reduce((s, v) => s + v, 0), 7)
  assert.ok([...h.values()].every((v) => v >= 2))
})

test('reasons: text for history, sales and no-sales colours', () => {
  assert.equal(autoReason({ colour: 'x', score: 7, source: 'history', pairs: 42, eventDays: 6 }), 'Sold 42 pairs over 6 past event days')
  assert.equal(autoReason({ colour: 'x', score: 0, source: 'history', pairs: 3, eventDays: 1 }), 'Sold 3 pairs over 1 past event day')
  assert.equal(autoReason({ colour: 'x', score: 0.3, source: 'sales', pairs: 27, eventDays: 0 }), 'Sold 27 pairs in consignment stores, last 90 days')
  assert.equal(autoReason({ colour: 'x', score: 0, source: 'none', pairs: 0, eventDays: 0 }), 'No sales yet: kept so the rack is not empty')
})

// ---- collab and patches ---------------------------------------------------

test('colours: collab and patch products are never offered', () => {
  assert.equal(isLayoutColour({ sku: 'A9', name: 'Plain Series - Ankle - Classic Black', category: 'ankle', is_active: true }), true)
  assert.equal(isLayoutColour({ sku: 'A9', name: 'Xocks x Luwis — Socks', category: 'ankle', is_active: true }), false)
  assert.equal(isLayoutColour({ sku: 'A9', name: 'We Want Jam x Xocks (Adults)', category: 'ankle', is_active: true }), false)
  assert.equal(isLayoutColour({ sku: 'A9', name: 'Plain Series - Ankle - Classic Black', category: 'ankle', is_active: false }), false)
  assert.equal(isLayoutColour({ sku: 'A9', name: 'Patches Series', category: 'ankle', is_active: true }), false)
})

// ---- helpers for the rack tests ------------------------------------------

const PANEL_DEF = { id: 'f-reg', name: 'Regular rack', recipe: [{ part_id: 's', qty: 2, role: 'stand' }, { part_id: 'p', qty: 2, role: 'pegboard' }] } as unknown as FixtureDef
const ONE_PANEL_DEF = { id: 'f-short', name: 'Short rack', recipe: [{ part_id: 'p', qty: 1, role: 'pegboard' }] } as unknown as FixtureDef
const BOX_DEF = { id: 'f-box', name: 'Bin', recipe: [] } as unknown as FixtureDef
const defs = new Map<string, FixtureDef>([[PANEL_DEF.id, PANEL_DEF], [ONE_PANEL_DEF.id, ONE_PANEL_DEF], [BOX_DEF.id, BOX_DEF]])

function rack(over: Partial<PlacedFixture> = {}): PlacedFixture {
  return { id: 'r1', fixture_id: 'f-reg', x: 0, y: 0, rotation: 0, types: ['crew'], product_ids: [], patches: false, colour_mode: 'auto', ...over }
}
function content(items: PlacedFixture[]): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, items }
}
function rankingsFor(colours: string[], scores?: number[]): Rankings {
  const picks = colours.map((c, i) => ({ colour: c, score: scores ? scores[i] : 10 - i, source: 'history' as const, pairs: 10, eventDays: 2 }))
  return new Map([['crew', picks]] as const)
}

// ---- hooks never exceed the rack or a pinned board -----------------------

test('auto rack: hooks never exceed the rack (2 panels × 6 = 12)', () => {
  const plan = planAutoRack(rack(), PANEL_DEF, { perBoard: 6, type: 'medium' }, rankingsFor(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N']))!
  const total = Object.values(plan.hooks).reduce((s, v) => s + v, 0)
  assert.equal(total, 12)
  assert.equal(plan.product_ids.length, 12, 'only as many colours as the rack has hooks')
  assert.ok(plan.product_ids.every((c) => (plan.hooks[c] ?? 0) >= 1))
})

test('auto rack: a colour pinned to board 1 never gets more than the board holds', () => {
  const item = rack({ boards: { A: 1 } })
  const plan = planAutoRack(item, PANEL_DEF, { perBoard: 6, type: 'medium' }, rankingsFor(['A', 'B', 'C']))!
  assert.ok((plan.hooks.A ?? 0) <= 6)
  assert.equal(plan.boards.A, 1, 'the pin is kept for a chosen colour')
  const total = Object.values(plan.hooks).reduce((s, v) => s + v, 0)
  assert.equal(total, 12, 'the rack still fills with the other colours')
})

test('auto rack: better sellers get more hooks, at least one each', () => {
  const plan = planAutoRack(rack(), PANEL_DEF, { perBoard: 6, type: 'medium' }, rankingsFor(['A', 'B', 'C'], [30, 10, 0]))!
  assert.ok(plan.hooks.A > plan.hooks.B && plan.hooks.B >= plan.hooks.C && plan.hooks.C >= 1)
})

test('auto rack: mixed types are interleaved so each type is shown', () => {
  const rankings: Rankings = new Map([
    ['crew', [{ colour: 'C1', score: 9, source: 'history', pairs: 1, eventDays: 1 }, { colour: 'C2', score: 8, source: 'history', pairs: 1, eventDays: 1 }]],
    ['half', [{ colour: 'H1', score: 1, source: 'history', pairs: 1, eventDays: 1 }]],
  ])
  const plan = planAutoRack(rack({ types: ['crew', 'half'] }), ONE_PANEL_DEF, { perBoard: 6, type: 'medium' }, rankings)!
  assert.deepEqual(plan.product_ids, ['C1', 'H1', 'C2'], 'round by round: best crew, best half, then the next crew')
})

// ---- Auto / Manual / Back to auto / Final ----------------------------------

test('Manual racks are untouched by auto', () => {
  const manual = rack({ colour_mode: 'manual', product_ids: ['X'], hooks: { X: 2 } })
  const c = content([manual])
  const out = applyAutoRacks(c, { defs, rankings: rankingsFor(['A', 'B']), final: false, only: null })
  assert.equal(out.changed.length, 0)
  assert.equal(out.content.items[0].product_ids[0], 'X')
  assert.deepEqual(out.content.items[0].hooks, { X: 2 })
})

test('Back to auto restores: the rack is filled again from the ranking', () => {
  const manual = rack({ colour_mode: 'manual', product_ids: ['X'], hooks: { X: 2 } })
  const back = { ...manual, colour_mode: 'auto' as const }
  const out = applyAutoRacks(content([back]), { defs, rankings: rankingsFor(['A', 'B']), final: false, only: new Set(['r1']) })
  assert.deepEqual(out.changed, ['r1'])
  assert.deepEqual(out.content.items[0].product_ids, ['A', 'B'])
  assert.equal(out.content.items[0].colour_mode, 'auto')
})

test('only: auto touches just the racks asked for', () => {
  const a = rack({ id: 'r1' })
  const b = rack({ id: 'r2' })
  const out = applyAutoRacks(content([a, b]), { defs, rankings: rankingsFor(['A']), final: false, only: new Set(['r2']) })
  assert.deepEqual(out.changed, ['r2'])
  assert.deepEqual(out.content.items[0].product_ids, [])
})

test('Final layout: nothing changes, not even Auto racks', () => {
  const c = content([rack()])
  const out = applyAutoRacks(c, { defs, rankings: rankingsFor(['A']), final: true, only: null })
  assert.equal(out.changed.length, 0)
  assert.equal(out.content, c, 'same object back')
})

test('no new version when nothing changed: a second run is a no-op', () => {
  const first = applyAutoRacks(content([rack()]), { defs, rankings: rankingsFor(['A', 'B']), final: false, only: null })
  assert.equal(first.changed.length, 1)
  const second = applyAutoRacks(first.content, { defs, rankings: rankingsFor(['A', 'B']), final: false, only: null })
  assert.equal(second.changed.length, 0, 'same ranking gives the same racks, so nothing to save')
  assert.ok(second.plans['r1'], 'the reasons are still returned for the screen')
})

test('input content is never mutated (unsaved edits are kept as they are)', () => {
  const c = content([rack()])
  const snapshot = JSON.stringify(c)
  applyAutoRacks(c, { defs, rankings: rankingsFor(['A']), final: false, only: null })
  assert.equal(JSON.stringify(c), snapshot)
})

test('auto history line names the rack, its number and type', () => {
  const c = content([rack({ id: 'a' }), rack({ id: 'b', types: ['half'] })])
  assert.equal(rackLabel(c, c.items[1], defs), 'Regular rack 2 (Half)', 'second rack of its fixture, type half')
  const out = applyAutoRacks(content([rack({ id: 'a', types: ['half'] })]), { defs, rankings: new Map([['half', [{ colour: 'H', score: 1, source: 'history', pairs: 4, eventDays: 2 }]]]), final: false, only: null })
  assert.deepEqual(out.lines, ['Auto colours: Regular rack 1 (Half) refreshed from latest sales'])
  assert.equal(autoLine('Regular rack 1 (Half)'), 'Auto colours: Regular rack 1 (Half) refreshed from latest sales')
})

test('boxes and racks without a pegboard are never filled', () => {
  const box = rack({ id: 'bx', fixture_id: 'f-box' })
  const out = applyAutoRacks(content([box]), { defs, rankings: rankingsFor(['A']), final: false, only: null })
  assert.equal(out.changed.length, 0)
})

// ---- modes ----------------------------------------------------------------

test('old racks: with colours load as Manual, without colours as Auto, new racks are Auto', () => {
  const old = rack({ id: 'o1', colour_mode: undefined, product_ids: ['A'] })
  const empty = rack({ id: 'o2', colour_mode: undefined, product_ids: [] })
  assert.equal(colourModeOf(old), 'manual')
  assert.equal(colourModeOf(empty), 'auto')
  const n = normaliseColourModes(content([old, empty]))
  assert.deepEqual(n.items.map((i) => i.colour_mode), ['manual', 'auto'])
})

test('Manual switch: a hand change makes an Auto rack Manual; an unchanged fill stays Auto', () => {
  const prev = rack({ product_ids: ['A'], hooks: { A: 3 } })
  assert.equal(withManualSwitch(prev, { ...prev, hooks: { A: 4 } }).colour_mode, 'manual')
  assert.equal(withManualSwitch(prev, { ...prev, product_ids: ['A', 'B'], hooks: { A: 3, B: 1 } }).colour_mode, 'manual')
  assert.equal(withManualSwitch(prev, { ...prev, boards: { A: 1 } }).colour_mode, 'manual')
  assert.equal(withManualSwitch(prev, { ...prev }).colour_mode, 'auto')
  assert.equal(withManualSwitch({ ...prev, colour_mode: 'manual' }, { ...prev }).colour_mode, 'manual', 'Manual stays Manual')
})

test('server guard: a save that changes an Auto rack without the auto result makes it Manual', () => {
  const prev = content([rack({ product_ids: ['A'], hooks: { A: 3 }, colour_mode: 'auto' })])
  const handEdit = content([rack({ product_ids: ['A', 'Z'], hooks: { A: 3, Z: 1 }, colour_mode: 'auto' })])
  assert.equal(enforceManualSwitch(prev, handEdit, new Set()).items[0].colour_mode, 'manual')
  assert.equal(enforceManualSwitch(prev, handEdit, new Set(['r1'])).items[0].colour_mode, 'auto', 'the auto result itself stays Auto')
  const unchanged = content([rack({ product_ids: ['A'], hooks: { A: 3 }, colour_mode: 'auto' })])
  assert.equal(enforceManualSwitch(prev, unchanged, new Set()).items[0].colour_mode, 'auto')
})

test('server guard: a Manual rack cannot become Auto with changed colours unless auto filled them', () => {
  const prev = content([rack({ product_ids: ['A'], hooks: { A: 3 }, colour_mode: 'manual' })])
  const changedAuto = content([rack({ product_ids: ['B'], hooks: { B: 3 }, colour_mode: 'auto' })])
  assert.equal(enforceManualSwitch(prev, changedAuto, new Set()).items[0].colour_mode, 'manual')
  assert.equal(enforceManualSwitch(prev, changedAuto, new Set(['r1'])).items[0].colour_mode, 'auto', 'Back to auto refilled it')
  const sameAuto = content([rack({ product_ids: ['A'], hooks: { A: 3 }, colour_mode: 'auto' })])
  assert.equal(enforceManualSwitch(prev, sameAuto, new Set()).items[0].colour_mode, 'auto', 'an unchanged rack the user set back to Auto')
  const stillManual = content([rack({ product_ids: ['A'], hooks: { A: 3 }, colour_mode: 'manual' })])
  assert.equal(enforceManualSwitch(prev, stillManual, new Set()).items[0].colour_mode, 'manual')
})

console.log(`\ntest-layout-auto: ${passed} tests passed`)
