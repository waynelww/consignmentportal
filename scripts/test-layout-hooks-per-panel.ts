// Tests for hooks per panel (6 or 7), set on each pegboard rack. A rack with no value of its own uses the
// layout default. Covers: hooks, pairs, the parts list hooks line, the 3D hook count, trimming (Manual) and
// refilling (Auto) on a change, the layout default for racks without a value, the history line, and old
// layouts (which must not change until someone edits). Pure: no database, no browser.
// Run: npx tsx scripts/test-layout-hooks-per-panel.ts
import assert from 'node:assert/strict'
import { DEFAULT_HOOK_PAIRS, itemHooks, layoutHooks } from '../lib/layout/hooks'
import { applyAutoRacks, type Rankings } from '../lib/layout/auto-colours'
import { materialiseHooks, pegboardPanels, rackHooks, rackPanels } from '../lib/layout/rack-hooks'
import { rackSummary, setRackHooksPerPanel, toggleRackColour } from '../lib/layout/rack-panel'
import { hookedPairsFor } from '../lib/layout/outputs'
import { buildPartsList } from '../lib/layout/parts-list'
import type { PartDef } from '../lib/layout/parts'
import { pegboardGeometry, pegboardSpecFor } from '../lib/layout/racks'
import { diffLayout } from '../lib/layout/diff'
import { LayoutContentSchema } from '../lib/layout/validate'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let passed = 0
let failed = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    passed++
    console.log('ok -', name)
  } catch (e) {
    failed++
    console.log('FAIL -', name)
    console.log('      ', (e as Error).message)
  }
}

const CELL = { size: 0.5, unit: 'm' as const }
const CELL_M = 0.5
const LAYOUT = layoutHooks({}) // the default for a new layout: 6 per panel, medium
const CAT: Record<string, string> = { A: 'ankle', B: 'crew', C: 'half', D: 'crew' }
const categoryOf = (pid: string) => CAT[pid] ?? 'other'

// A 4-panel rack (recipe), like the starter recipe, and a 3-panel recipe.
const RECIPE4 = [
  { part_id: 'stand', qty: 2, role: 'stand' as const },
  { part_id: 'pb-reg', qty: 4, role: 'pegboard' as const },
]
const RACK: FixtureDef = {
  id: 'fx-rack', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', height: null, style: 'pegboard',
  recipe: RECIPE4, quantity_owned: 2, display_capacity: 0, color: null, photo_url: null, notes: null, active: true, accessories: [],
}
const RACK3: FixtureDef = { ...RACK, id: 'fx-rack3', name: 'Short rack', recipe: [{ part_id: 'stand', qty: 2, role: 'stand' }, { part_id: 'pb-reg', qty: 3, role: 'pegboard' }] }
const DEFS = new Map<string, FixtureDef>([[RACK.id, RACK], [RACK3.id, RACK3]])

// The rack is set to 4 stock panels (24 hooks at 6); with nothing stored it would run the default 3.
function rack(over: Partial<PlacedFixture> = {}): PlacedFixture {
  return {
    id: 'r1', fixture_id: 'fx-rack', x: 0, y: 0, rotation: 0, panels: 4, types: ['ankle', 'crew'], product_ids: [],
    patches: false, colour_mode: 'manual', hooks: {}, ...over,
  }
}
function layout(items: PlacedFixture[], extra: Partial<LayoutContent> = {}): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, cell: CELL, booth: { width: 7, depth: 7, unit: 'm' }, items, zones: [], ...extra }
}
const ranks = (ids: string[]) => ids.map((colour, i) => ({ colour, score: 100 - i, source: 'history' as const, pairs: 100 - i, eventDays: 3 }))

const PARTS: PartDef[] = [
  { id: 'stand', name: 'Rack stand (2 m)', size_variant: 'regular', kind: 'equipment', qty_owned: 0, photo_url: null, notes: null, active: true },
  { id: 'pb-reg', name: 'Pegboard panel – regular', size_variant: 'regular', kind: 'equipment', qty_owned: 0, photo_url: null, notes: null, active: true },
  { id: 'hook-med', name: 'Hook – medium', size_variant: 'regular', kind: 'consumable', qty_owned: 0, photo_url: null, notes: null, active: true },
] as PartDef[]

function partsFor(content: LayoutContent) {
  const list = buildPartsList({ content, fixtures: [RACK, RACK3], parts: PARTS, cellMetres: CELL_M })
  return { list, line: (n: string) => list.lines.find((l) => l.name === n)! }
}

const names = {
  fixtureName: (id: string) => DEFS.get(id)?.name ?? 'Fixture',
  colourLabel: (pid: string) => pid,
  rackPanels: (item: PlacedFixture) => (pegboardPanels(DEFS.get(item.fixture_id)) > 0 ? rackPanels(item, DEFS.get(item.fixture_id)) : undefined),
}

const set = (it: PlacedFixture, n: 6 | 7, layoutDefault = LAYOUT) =>
  setRackHooksPerPanel(it, RACK, n, layoutDefault, DEFAULT_HOOK_PAIRS, categoryOf)

// ── Per rack: hooks ─────────────────────────────────────────────────────────────────

test('per rack: a rack with no value of its own runs the layout default (6): 24 hooks on 4 panels', () => {
  assert.equal(rackSummary(rack(), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 24)
})

test('per rack: setting 7 saves it on the rack and the header total follows: 4 × 7 = 28', () => {
  const { item } = set(rack({ product_ids: ['A'], hooks: { A: 2 } }), 7)
  assert.equal(item.hooks_per_board, 7)
  assert.equal(rackSummary(item, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
})

test('per rack: 3 stock panels at 7 per panel hold 21 (3 × 7)', () => {
  const it = rack({ panels: 3, hooks_per_board: 7 })
  assert.equal(rackSummary(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 21)
})

test('per rack: a rack at 7 cannot hand out more than 28 hooks; a rack at 6 cannot hand out more than 24', () => {
  const at7 = rackHooks(rack({ hooks_per_board: 7, product_ids: ['A', 'B'], hooks: { A: 20, B: 20 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal((at7.hooks.A ?? 0) + (at7.hooks.B ?? 0), 28)
  const at6 = rackHooks(rack({ hooks_per_board: 6, product_ids: ['A', 'B'], hooks: { A: 20, B: 20 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal((at6.hooks.A ?? 0) + (at6.hooks.B ?? 0), 24)
})

test('per rack: a colour pinned to Board 1 is capped by that board: 6 at 6 per panel, 7 at 7 per panel', () => {
  const at6 = rack({ product_ids: ['A'], hooks: { A: 6 } })
  const at7 = rack({ product_ids: ['A'], hooks: { A: 6 }, hooks_per_board: 7 })
  const pinned6 = { ...at6, boards: { A: 1 } }
  const pinned7 = { ...at7, boards: { A: 1 } }
  // A colour pinned to board 1 is capped by that board: 6 at 6 per panel, 7 at 7 per panel.
  assert.equal(rackHooks(pinned6, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks.A, 6)
  const seven = rackHooks({ ...pinned7, hooks: { A: 9 } }, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(seven.hooks.A, 7)
})

// ── Pairs ───────────────────────────────────────────────────────────────────────────

test('pairs: the per-hook rate does not change at 7 per panel: ankle 8, crew 6 per hook', () => {
  const it = rack({ hooks_per_board: 7, product_ids: ['A', 'B'], hooks: { A: 2, B: 3 } })
  const pairs = hookedPairsFor(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(pairs.A, 2 * 8)
  assert.equal(pairs.B, 3 * 6)
})

test('pairs: the same colour gives the same pairs at 6 and at 7 per panel (only the room changes)', () => {
  const at6 = hookedPairsFor(rack({ product_ids: ['C'], hooks: { C: 3 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  const at7 = hookedPairsFor(rack({ hooks_per_board: 7, product_ids: ['C'], hooks: { C: 3 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(at6.C, at7.C)
})

// ── Parts list hooks line ───────────────────────────────────────────────────────────

test('parts: a rack at 7 per panel needs 28 medium hooks, and the hooks line says so', () => {
  const { list, line } = partsFor(layout([rack({ hooks_per_board: 7 })]))
  assert.equal(line('Hook – medium').needed, 28)
  assert.equal(list.hook_notes[0].per_board, 7)
  assert.equal(list.hook_notes[0].hooks, 28)
  assert.equal(list.hook_notes[0].text, 'Regular rack: 4 stock panels × 7 hooks = 28 Hook – medium')
})

test('parts: the layout default still applies to a rack with no value (6 → 24 hooks)', () => {
  const { line } = partsFor(layout([rack()]))
  assert.equal(line('Hook – medium').needed, 24)
})

test('parts: each rack counts its own hooks per panel: a 7 rack and a 6 rack on one layout need 28 + 24', () => {
  const { line } = partsFor(layout([rack({ id: 'a', hooks_per_board: 7 }), rack({ id: 'b', hooks_per_board: 6 })]))
  assert.equal(line('Hook – medium').needed, 52)
})

// ── 3D: hooks drawn per panel (the same value pegboard-view passes to the spec) ─────

test('3D: a rack at 7 per panel draws 7 hooks on each of its 4 panels (28)', () => {
  const content = layout([rack({ hooks_per_board: 7 })])
  const item = content.items[0]
  const perBoard = itemHooks(item, layoutHooks(content)).perBoard
  assert.equal(perBoard, 7)
  const g = pegboardGeometry(pegboardSpecFor({ def: RACK, cellMetres: CELL_M, hooksPerBoard: perBoard, partName: () => '', stockPanels: rackPanels(item, RACK) }))
  assert.equal(g.hooks.length, 28)
  assert.equal(g.panelCount, 4)
})

test('3D: 3 stock panels at 7 per panel draw 21 hooks; a rack with no value still draws 24', () => {
  const content = layout([rack({ panels: 3, hooks_per_board: 7 }), rack({ id: 'b' })])
  const [seven, dflt] = content.items
  const g3 = pegboardGeometry(pegboardSpecFor({ def: RACK, cellMetres: CELL_M, hooksPerBoard: itemHooks(seven, layoutHooks(content)).perBoard, partName: () => '', stockPanels: rackPanels(seven, RACK) }))
  assert.equal(g3.hooks.length, 21)
  const gd = pegboardGeometry(pegboardSpecFor({ def: RACK, cellMetres: CELL_M, hooksPerBoard: itemHooks(dflt, layoutHooks(content)).perBoard, partName: () => '', stockPanels: rackPanels(dflt, RACK) }))
  assert.equal(gd.hooks.length, 24)
})

// ── Trimming (Manual) and refilling (Auto) on a change ──────────────────────────────

test('trim: 7 → 6 on a Manual rack takes hooks off the colour with the most first, until it fits 24', () => {
  const before = rack({ hooks_per_board: 7, product_ids: ['A', 'B', 'C'], hooks: { A: 12, B: 8, C: 8 }, colour_mode: 'manual' })
  const { item, trimmed } = set(before, 6)
  assert.equal(item.hooks_per_board, 6)
  assert.deepEqual(item.hooks, { A: 8, B: 8, C: 8 })
  assert.equal(trimmed, 4)
  assert.equal(item.colour_mode, 'manual')
  assert.deepEqual(item.product_ids, ['A', 'B', 'C'])
})

test('trim: 6 → 7 never trims: the hooks stay and the rack has room for more', () => {
  const before = rack({ product_ids: ['A', 'B'], hooks: { A: 12, B: 12 }, colour_mode: 'manual' })
  const { item, trimmed } = set(before, 7)
  assert.equal(trimmed, 0)
  assert.deepEqual(item.hooks, { A: 12, B: 12 })
  assert.equal(rackSummary(item, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
})

test('trim: a colour pinned to Board 1 is trimmed by its board (7 → 6 keeps board 1 at 6)', () => {
  const before = rack({ hooks_per_board: 7, product_ids: ['A', 'B'], hooks: { A: 7, B: 2 }, boards: { A: 1 }, colour_mode: 'manual' })
  const { item, trimmed } = set(before, 6)
  assert.equal(item.hooks?.A, 6)
  assert.equal(item.hooks?.B, 2)
  assert.equal(trimmed, 1)
  assert.equal(item.boards?.A, 1, 'the pin stays: 7 → 6 does not move a colour between boards')
})

test('per rack: a new colour gets a hook from the room that 7 per panel adds; at 6 the same rack is full', () => {
  const full = rack({ product_ids: ['A'], hooks: { A: 24 }, colour_mode: 'manual' })
  assert.equal(toggleRackColour(full, 'B', RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks?.B, 0, 'at 6 the rack holds 24 and all are given out')
  const at7 = set(full, 7).item
  assert.equal(rackSummary(at7, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
  assert.equal(toggleRackColour(at7, 'B', RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks?.B, 1, 'at 7 there are 4 free hooks')
})

test('Auto: 7 → 6 refills an Auto rack to 24 hooks, not 28, and keeps Auto', () => {
  const colours = Array.from({ length: 40 }, (_, i) => `C${i + 1}`)
  const rankings: Rankings = new Map([['ankle', ranks(colours)], ['crew', ranks(colours)]])
  const auto = rack({ id: 'a1', hooks_per_board: 7, colour_mode: 'auto', product_ids: colours.slice(0, 28), hooks: Object.fromEntries(colours.slice(0, 28).map((c) => [c, 1])) })
  const { item } = set(auto, 6)
  assert.equal(item.colour_mode, 'auto')
  const content = materialiseHooks(layout([item]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: new Set(['a1']) })
  const out = res.content.items[0]
  assert.equal(out.colour_mode, 'auto')
  assert.equal(out.hooks_per_board, 6)
  assert.equal(Object.values(out.hooks ?? {}).reduce((s, n) => s + n, 0), 24)
  assert.equal(res.changed.length, 1)
})

test('Auto: 6 → 7 refills an Auto rack to 28 hooks and keeps Auto', () => {
  const colours = Array.from({ length: 40 }, (_, i) => `C${i + 1}`)
  const rankings: Rankings = new Map([['ankle', ranks(colours)], ['crew', ranks(colours)]])
  const auto = rack({ id: 'a1', colour_mode: 'auto', product_ids: colours.slice(0, 24), hooks: Object.fromEntries(colours.slice(0, 24).map((c) => [c, 1])) })
  const { item } = set(auto, 7)
  const content = materialiseHooks(layout([item]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: new Set(['a1']) })
  const out = res.content.items[0]
  assert.equal(out.colour_mode, 'auto')
  assert.equal(Object.values(out.hooks ?? {}).reduce((s, n) => s + n, 0), 28)
})

// ── Layout default still applies to racks without a value ───────────────────────────

test('layout default: a rack with no value follows the layout (7 in an old layout: 28 hooks)', () => {
  const at7Layout = layoutHooks({ hooks_per_board: 7 })
  assert.equal(rackSummary(rack(), RACK, at7Layout, DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
})

test('layout default: a rack with its own 6 stays at 6 when the layout default is 7', () => {
  const at7Layout = layoutHooks({ hooks_per_board: 7 })
  assert.equal(rackSummary(rack({ hooks_per_board: 6 }), RACK, at7Layout, DEFAULT_HOOK_PAIRS, categoryOf).total, 24)
})

// ── History line ────────────────────────────────────────────────────────────────────

test('history: "Regular rack 1: hooks per panel 6 → 7" when a rack goes to 7', () => {
  const prev = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })])
  const next = layout([rack({ hooks_per_board: 7, product_ids: ['A'], hooks: { A: 2 } })])
  assert.ok(diffLayout(prev, next, names).includes('Regular rack 1: hooks per panel 6 → 7'))
})

test('history: "Regular rack 1: hooks per panel 7 → 6", then the trimmed hook lines', () => {
  const prev = layout([rack({ hooks_per_board: 7, product_ids: ['A', 'B', 'C'], hooks: { A: 12, B: 8, C: 8 }, colour_mode: 'manual' })])
  const { item } = set(prev.items[0], 6)
  const lines = diffLayout(prev, layout([item]), names)
  assert.equal(lines[0], 'Regular rack 1: hooks per panel 7 → 6')
  assert.ok(lines.includes('Regular rack 1: A 12 → 8 hooks'))
})

test('history: no hooks-per-panel line when the rack already ran at that value (6 saved = the layout default 6)', () => {
  const prev = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })])
  const next = layout([rack({ hooks_per_board: 6, product_ids: ['A'], hooks: { A: 2 } })])
  assert.equal(diffLayout(prev, next, names).some((l) => l.includes('hooks per panel')), false)
})

test('history: a layout-default change to 7 reads on each rack that has no value of its own', () => {
  const prev = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })])
  const next = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })], { hooks_per_board: 7 })
  assert.ok(diffLayout(prev, next, names).includes('Regular rack 1: hooks per panel 6 → 7'))
})

test('history: a rack with its own 6 does not change when the layout default moves 6 → 7', () => {
  const prev = layout([rack({ hooks_per_board: 6, product_ids: ['A'], hooks: { A: 2 } })])
  const next = layout([rack({ hooks_per_board: 6, product_ids: ['A'], hooks: { A: 2 } })], { hooks_per_board: 7 })
  assert.equal(diffLayout(prev, next, names).some((l) => l.includes('hooks per panel')), false)
})

// ── Old layouts ─────────────────────────────────────────────────────────────────────

test('old layout saved at 7 on the layout: racks with no value run 7 (28 hooks), and nothing is written onto them', () => {
  const old = layout([rack({ auto_pairs: true })], { hooks_per_board: 7 })
  const after = materialiseHooks(old, DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  assert.equal(after.items[0].hooks_per_board, undefined, 'no own value is written')
  assert.equal(after.hooks_per_board, 7, 'the layout default stays 7')
  assert.equal(rackSummary(after.items[0], RACK, layoutHooks(after), DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
})

test('old layout: an unchanged save of a layout at 7 is not a change (no history line)', () => {
  const content = layout([rack({ hooks: { A: 3 }, product_ids: ['A'] })], { hooks_per_board: 7 })
  assert.deepEqual(diffLayout(content, content, names), [])
})

test('old layout: a rack with its own value keeps it when the layout default is changed back to 6', () => {
  const content = layout([rack({ hooks_per_board: 7, hooks: { A: 2 }, product_ids: ['A'] })], { hooks_per_board: 6 })
  const after = materialiseHooks(content, DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  assert.equal(after.items[0].hooks_per_board, 7)
  assert.equal(rackSummary(after.items[0], RACK, layoutHooks(after), DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
})

test('validation: hooks_per_board on a rack must be 6 or 7 (zod)', () => {
  const base = (v: unknown) => LayoutContentSchema.safeParse(layout([{ ...rack(), hooks_per_board: v } as unknown as PlacedFixture]))
  assert.equal(base(6).success, true)
  assert.equal(base(7).success, true)
  assert.equal(base(null).success, true)
  assert.equal(base(undefined).success, true)
  assert.equal(base(5).success, false)
  assert.equal(base(8).success, false)
})

test('a 3-panel recipe (no stock panel toggle) at 7 per panel holds 21 hooks', () => {
  const it = rack({ hooks_per_board: 7 })
  assert.equal(pegboardPanels(RACK3), 3)
  assert.equal(rackSummary(it, RACK3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 21)
})

console.log(`\ntest-layout-hooks-per-panel: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
