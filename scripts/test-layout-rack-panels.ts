// Tests for 3 or 4 panels on a pegboard rack: hooks, pairs, parts, the 3D panel count, trimming
// (Manual racks), Auto refill, stripping on non-pegboard fixtures, validation and history lines.
// Pure: no database, no browser. Run: npx tsx scripts/test-layout-rack-panels.ts
import assert from 'node:assert/strict'
import { DEFAULT_HOOK_PAIRS, layoutHooks } from '../lib/layout/hooks'
import { applyAutoRacks, type Rankings } from '../lib/layout/auto-colours'
import { materialiseHooks, pegboardPanels, rackHooks, rackPanels, trimToFit, withoutStrayPanels, type HookSeat } from '../lib/layout/rack-hooks'
import { rackSummary, setRackPanels } from '../lib/layout/rack-panel'
import { hookedPairsFor } from '../lib/layout/outputs'
import { buildPartsList } from '../lib/layout/parts-list'
import type { PartDef } from '../lib/layout/parts'
import { PEG, pegboardGeometry, pegboardSpecFor } from '../lib/layout/racks'
import { diffLayout } from '../lib/layout/diff'
import { LayoutContentSchema } from '../lib/layout/validate'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log('ok -', name)
}

const CELL = { size: 0.5, unit: 'm' as const }
const CELL_M = 0.5
const LAYOUT = layoutHooks({})
const CAT: Record<string, string> = { A: 'ankle', B: 'crew', C: 'half', D: 'crew' }
const categoryOf = (pid: string) => CAT[pid] ?? 'other'

// A 4-panel rack (recipe), a 2 m tall, with a stand and 4 pegboard panels, like the starter recipe.
const RECIPE4 = [
  { part_id: 'stand', qty: 2, role: 'stand' as const },
  { part_id: 'pb-reg', qty: 4, role: 'pegboard' as const },
]
const RACK: FixtureDef = {
  id: 'fx-rack', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', height: null, style: 'pegboard',
  recipe: RECIPE4, quantity_owned: 2, display_capacity: 0, color: null, photo_url: null, notes: null, active: true, accessories: [],
}
// A recipe with 3 pegboard panels: the toggle is not offered on it.
const RACK3: FixtureDef = { ...RACK, id: 'fx-rack3', name: 'Short rack', recipe: [{ part_id: 'stand', qty: 2, role: 'stand' }, { part_id: 'pb-reg', qty: 3, role: 'pegboard' }] }
const TABLE: FixtureDef = { ...RACK, id: 'fx-table', name: 'Table', style: 'counter', recipe: undefined, display_capacity: 0 }
const DEFS = new Map<string, FixtureDef>([[RACK.id, RACK], [RACK3.id, RACK3], [TABLE.id, TABLE]])

function rack(over: Partial<PlacedFixture> = {}): PlacedFixture {
  return {
    id: 'r1', fixture_id: 'fx-rack', x: 0, y: 0, rotation: 0, types: ['ankle', 'crew'], product_ids: [],
    patches: false, colour_mode: 'manual', hooks: {}, ...over,
  }
}
function layout(items: PlacedFixture[], extra: Partial<LayoutContent> = {}): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, cell: CELL, booth: { width: 7, depth: 7, unit: 'm' }, items, zones: [], ...extra }
}
const ranks = (ids: string[]) => ids.map((colour, i) => ({ colour, score: 100 - i, source: 'history' as const, pairs: 100 - i, eventDays: 3 }))

// ── Hooks ─────────────────────────────────────────────────────────────────────────

test('panels: a rack with no panels saved runs 4 (the recipe count) and holds 24 hooks, as before', () => {
  assert.equal(rackPanels(rack(), RACK), 4)
  const r = rackSummary(rack({ hooks: { A: 4 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(r.total, 24)
})

test('panels: 3 panels holds 18 hooks (3 × 6), and the header total follows', () => {
  const it = rack({ panels: 3, product_ids: ['A'], hooks: { A: 4 } })
  assert.equal(rackPanels(it, RACK), 3)
  const r = rackSummary(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(r.total, 18)
  assert.equal(r.used, 4)
})

test('panels: 3 panels with 7 hooks per board holds 21', () => {
  const it = rack({ panels: 3, hooks_per_board: 7 })
  assert.equal(rackSummary(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 21)
})

test('panels: a 3-panel rack cannot hand out more than 18 hooks', () => {
  const it = rack({ panels: 3, product_ids: ['A', 'B'], hooks: { A: 12, B: 12 } })
  const r = rackHooks(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(r.limits.panels, 3)
  assert.ok((r.hooks.A ?? 0) + (r.hooks.B ?? 0) <= 18)
})

// ── Pairs (hooks × pairs per hook, by type) ───────────────────────────────────────

test('pairs: 3 panels follow the hook rules: ankle 8 per hook, crew 6 per hook', () => {
  const it = rack({ panels: 3, product_ids: ['A', 'B'], hooks: { A: 2, B: 3 } })
  const pairs = hookedPairsFor(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(pairs.A, 2 * 8)
  assert.equal(pairs.B, 3 * 6)
})

test('pairs: the same hooks on 4 panels give the same pairs (panels change room, not the per-hook rate)', () => {
  const four = hookedPairsFor(rack({ product_ids: ['C'], hooks: { C: 3 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  const three = hookedPairsFor(rack({ panels: 3, product_ids: ['C'], hooks: { C: 3 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(four.C, three.C)
})

// ── Parts list: the panel line and the hooks line follow the rack ───────────────

const PARTS: PartDef[] = [
  { id: 'stand', name: 'Rack stand (2 m)', size_variant: 'regular', kind: 'equipment', qty_owned: 0, photo_url: null, notes: null, active: true },
  { id: 'pb-reg', name: 'Pegboard panel – regular', size_variant: 'regular', kind: 'equipment', qty_owned: 0, photo_url: null, notes: null, active: true },
  { id: 'hook-med', name: 'Hook – medium', size_variant: 'regular', kind: 'consumable', qty_owned: 0, photo_url: null, notes: null, active: true },
] as PartDef[]

function partsFor(items: PlacedFixture[]) {
  const content = layout(items)
  const list = buildPartsList({ content, fixtures: [RACK, RACK3, TABLE], parts: PARTS, cellMetres: CELL_M })
  return { list, line: (n: string) => list.lines.find((l) => l.name === n)! }
}

test('parts: a 3-panel rack needs 3 pegboard panels and 18 hooks', () => {
  const { list, line } = partsFor([rack({ panels: 3 })])
  assert.equal(line('Pegboard panel – regular').needed, 3)
  assert.equal(line('Hook – medium').needed, 18)
  assert.equal(list.hook_notes[0].panels, 3)
  assert.equal(list.hook_notes[0].hooks, 18)
  assert.equal(list.hook_notes[0].text, 'Regular rack: 3 panels × 6 hooks = 18 Hook – medium')
})

test('parts: a 4-panel rack (and an old rack with no panels) still needs 4 panels and 24 hooks', () => {
  assert.equal(partsFor([rack()]).line('Pegboard panel – regular').needed, 4)
  assert.equal(partsFor([rack({ panels: 4 })]).line('Hook – medium').needed, 24)
})

test('parts: a 3-panel rack next to a 4-panel rack adds up to 7 panels', () => {
  const { line } = partsFor([rack({ panels: 3 }), rack({ id: 'r2', x: 4, panels: 4 })])
  assert.equal(line('Pegboard panel – regular').needed, 7)
  assert.equal(line('Hook – medium').needed, 18 + 24)
})

// ── 3D view: 3 panels drawn, the top space left empty ─────────────────────────────

test('3D: 3 panels draw 3 pegboards and 18 hook points; the top space is left empty', () => {
  const def4 = pegboardSpecFor({ def: RACK, cellMetres: CELL_M, hooksPerBoard: 6, partName: () => '' })
  const def3 = pegboardSpecFor({ def: RACK, cellMetres: CELL_M, hooksPerBoard: 6, partName: () => '', panels: 3 })
  assert.equal(def3.panels, 3)
  assert.equal(def3.slots, 4)
  const g4 = pegboardGeometry(def4)
  const g3 = pegboardGeometry(def3)
  assert.equal(g4.panelCount, 4)
  assert.equal(g3.panelCount, 3)
  assert.equal(g3.hooks.length, 18)
  const boards3 = g3.boxes.filter((b) => b.kind === 'pegboard')
  const boards4 = g4.boxes.filter((b) => b.kind === 'pegboard')
  assert.equal(boards3.length, 3)
  assert.equal(boards4.length, 4)
  // Same rack height: the top 3-panel board sits one slot lower than the top 4-panel board.
  const slot = (boards4[3].y1 + PEG.gap / 2 - (boards4[0].y0 - PEG.gap / 2)) / 4
  const topOf4 = Math.max(...boards4.map((b) => b.y1))
  const topOf3 = Math.max(...boards3.map((b) => b.y1))
  assert.ok(Math.abs((topOf4 - topOf3) - slot) < 1e-9, `top gap ${topOf4 - topOf3} vs slot ${slot}`)
})

test('3D: the rack with no panels set draws 4 panels, as before', () => {
  const spec = pegboardSpecFor({ def: RACK, cellMetres: CELL_M, hooksPerBoard: 6, partName: () => '', panels: rackPanels(rack(), RACK) })
  assert.equal(pegboardGeometry(spec).panelCount, 4)
})

// ── Trimming (Manual racks) ───────────────────────────────────────────────────────

const SEATS: HookSeat[] = [
  { id: 'A', board: null, hooks: 0 },
  { id: 'B', board: null, hooks: 0 },
  { id: 'C', board: null, hooks: 0 },
]

test('trim: over the new limit, hooks come off the colour with the most first, one at a time', () => {
  // 3 panels × 6 = 18. A8 B7 C7 = 22: four hooks go, the largest first, ending A6 B6 C6.
  const r = trimToFit(SEATS, { A: 8, B: 7, C: 7 }, { panels: 3, perBoard: 6 })
  assert.deepEqual(r.hooks, { A: 6, B: 6, C: 6 })
  assert.equal(r.trimmed, 4)
})

test('trim: nothing to take off when it already fits', () => {
  const r = trimToFit(SEATS, { A: 6, B: 6, C: 6 }, { panels: 3, perBoard: 6 })
  assert.deepEqual(r.hooks, { A: 6, B: 6, C: 6 })
  assert.equal(r.trimmed, 0)
})

test('trim: a colour pinned to a board is trimmed by that board', () => {
  const seats: HookSeat[] = [{ id: 'A', board: 1, hooks: 0 }, { id: 'B', board: 1, hooks: 0 }, { id: 'C', board: null, hooks: 0 }]
  // Board 1 holds 6: A4 + B4 = 8 is over it, so two come off the colours on that board, the larger first.
  const r = trimToFit(seats, { A: 4, B: 4, C: 2 }, { panels: 3, perBoard: 6 })
  assert.equal((r.hooks.A ?? 0) + (r.hooks.B ?? 0) <= 6, true)
  assert.equal(r.hooks.C, 2)
})

test('setRackPanels: a Manual rack goes 4 → 3, trims from the top colour, keeps Manual, and says how many came off', () => {
  const before = rack({ product_ids: ['A', 'B', 'C'], hooks: { A: 8, B: 7, C: 7 }, colour_mode: 'manual' })
  const { item, trimmed } = setRackPanels(before, RACK, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(item.panels, 3)
  assert.deepEqual(item.hooks, { A: 6, B: 6, C: 6 })
  assert.equal(trimmed, 4)
  assert.equal(item.colour_mode, 'manual')
  assert.equal(item.product_ids.length, 3)
})

test('setRackPanels: going back to 4 needs no trim, and the field is dropped (missing = 4)', () => {
  const three = rack({ panels: 3, product_ids: ['A'], hooks: { A: 5 } })
  const { item, trimmed } = setRackPanels(three, RACK, 4, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(trimmed, 0)
  assert.equal(item.panels, undefined)
  assert.equal(item.hooks?.A, 5)
})

test('setRackPanels: a 3-panel layout with no colours changes nothing but the panels', () => {
  const { item, trimmed } = setRackPanels(rack(), RACK, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(trimmed, 0)
  assert.equal(item.panels, 3)
})

// ── Auto racks refill to the smaller capacity ─────────────────────────────────────

test('Auto: a rack that goes to 3 panels refills to 18 hooks, not 24, and keeps Auto', () => {
  const colours = Array.from({ length: 40 }, (_, i) => `C${i + 1}`)
  const rankings: Rankings = new Map([['ankle', ranks(colours)], ['crew', ranks(colours)]])
  const auto = rack({ id: 'a1', colour_mode: 'auto', product_ids: colours.slice(0, 24), hooks: Object.fromEntries(colours.slice(0, 24).map((c) => [c, 1])) })
  const { item } = setRackPanels(auto, RACK, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(item.colour_mode, 'auto')
  const content = materialiseHooks(layout([item]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: new Set(['a1']) })
  const out = res.content.items[0]
  assert.equal(out.colour_mode, 'auto')
  const total = Object.values(out.hooks ?? {}).reduce((s, n) => s + n, 0)
  assert.equal(total, 18)
  assert.equal(res.changed.length, 1)
})

// ── Stripping and validation ──────────────────────────────────────────────────────

test('strip: panels is dropped on a table, and on a rack whose recipe is not 4 panels; kept on a 4-panel rack', () => {
  const content = layout([
    rack({ id: 'rk', panels: 3 }),
    rack({ id: 'rk3', fixture_id: 'fx-rack3', x: 4, panels: 3 }),
    rack({ id: 'tb', fixture_id: 'fx-table', x: 0, y: 4, panels: 3 }),
  ])
  const out = withoutStrayPanels(content, DEFS)
  const byId = new Map(out.items.map((i) => [i.id, i]))
  assert.equal(byId.get('rk')?.panels, 3)
  assert.equal('panels' in (byId.get('rk3') ?? {}), false)
  assert.equal('panels' in (byId.get('tb') ?? {}), false)
  assert.equal(withoutStrayPanels(out, DEFS), out, 'nothing to strip returns the same object')
})

test('validation: panels must be 3 or 4 (zod)', () => {
  const base = (panels: unknown) => LayoutContentSchema.safeParse(layout([{ ...rack(), panels } as unknown as PlacedFixture]))
  assert.equal(base(3).success, true)
  assert.equal(base(4).success, true)
  assert.equal(base(undefined).success, true)
  assert.equal(base(2).success, false)
  assert.equal(base(5).success, false)
  assert.equal(base(3.5).success, false)
})

test('old layouts: a rack saved before panels existed loads unchanged and has no panels field', () => {
  const old = rack({ hooks: { A: 3 }, product_ids: ['A'] })
  const m = materialiseHooks(layout([old]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  assert.equal(m.items[0].panels, undefined)
  assert.equal(m.items[0].hooks?.A, 3)
  assert.equal(pegboardPanels(RACK), 4)
})

// ── History line ──────────────────────────────────────────────────────────────────

const names = {
  fixtureName: (id: string) => DEFS.get(id)?.name ?? 'Fixture',
  colourLabel: (pid: string) => pid,
  rackPanels: (item: PlacedFixture) => (pegboardPanels(DEFS.get(item.fixture_id)) > 0 ? rackPanels(item, DEFS.get(item.fixture_id)) : undefined),
}

test('history: "Regular rack 1: panels 4 → 3" when a rack goes to 3 panels', () => {
  const prev = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })])
  const next = layout([rack({ panels: 3, product_ids: ['A'], hooks: { A: 2 } })])
  assert.ok(diffLayout(prev, next, names).includes('Regular rack 1: panels 4 → 3'))
})

test('history: no panels line when the count does not change (missing and 4 are the same)', () => {
  const prev = layout([rack({ hooks: { A: 2 }, product_ids: ['A'] })])
  const next = layout([rack({ panels: 4, hooks: { A: 2 }, product_ids: ['A'] })])
  assert.equal(diffLayout(prev, next, names).some((l) => l.includes('panels')), false)
})

test('history: the trim shows as hook lines too, after the panel line', () => {
  const prev = layout([rack({ product_ids: ['A', 'B', 'C'], hooks: { A: 8, B: 7, C: 7 } })])
  const { item } = setRackPanels(prev.items[0], RACK, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  const lines = diffLayout(prev, layout([item]), { ...names, colourLabel: (p) => p })
  assert.equal(lines[0], 'Regular rack 1: panels 4 → 3')
  assert.ok(lines.some((l) => l.startsWith('Regular rack 1: A 8 → 6 hooks')))
})

console.log(`\ntest-layout-rack-panels: ${passed} tests passed`)
