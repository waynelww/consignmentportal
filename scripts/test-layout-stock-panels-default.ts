// Tests for the stock-panel default (Vaernand, 17 Dec 2026): a 2 m rack (5 pegboard panels) hangs socks on the
// top 3 panels by default; the 4th is optional (stored `panels: 4`) and the 5th is always empty. A 4-panel recipe
// also defaults to 3. Short racks (3 panels) are unchanged. Old layouts without `panels` read as 3: Auto racks
// refill to 18 hooks, Manual racks are read trimmed (most hooks first) and a Board 4 pin reads as Any board.
// Pure: no database, no browser. Run: npx tsx scripts/test-layout-stock-panels-default.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_HOOK_PAIRS, layoutHooks } from '../lib/layout/hooks'
import { applyAutoRacks, type Rankings } from '../lib/layout/auto-colours'
import { DEFAULT_STOCK_PANELS, MAX_STOCK_PANELS, defaultStockPanels, materialiseHooks, rackHooks, rackPanels } from '../lib/layout/rack-hooks'
import { rackSummary, setRackPanels, stockPanelFit } from '../lib/layout/rack-panel'
import { hookedPairsFor } from '../lib/layout/outputs'
import { buildPartsList } from '../lib/layout/parts-list'
import type { PartDef } from '../lib/layout/parts'
import { pegboardGeometry, pegboardSpecFor } from '../lib/layout/racks'
import { boardOf } from '../lib/layout/boards'
import { diffLayout } from '../lib/layout/diff'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log('ok -', name)
}

const CELL_M = 0.5
const LAYOUT = layoutHooks({})
const CAT: Record<string, string> = { A: 'ankle', B: 'crew', C: 'half' }
const categoryOf = (pid: string) => CAT[pid] ?? 'crew'

const recipe = (panels: number) => [
  { part_id: 'stand', qty: 2, role: 'stand' as const },
  { part_id: 'pb-reg', qty: panels, role: 'pegboard' as const },
]
const RACK5: FixtureDef = {
  id: 'fx-rack5', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', height: null, style: 'pegboard',
  recipe: recipe(5), quantity_owned: 2, display_capacity: 0, color: null, photo_url: null, notes: null, active: true, accessories: [],
}
const WIDE5: FixtureDef = { ...RACK5, id: 'fx-wide5', name: 'Wide rack' }
const RACK4: FixtureDef = { ...RACK5, id: 'fx-rack4', recipe: recipe(4) }
const SHORT: FixtureDef = { ...RACK5, id: 'fx-short', name: 'Short regular rack', height: 1, recipe: recipe(3) }
const DEFS = new Map<string, FixtureDef>([[RACK5.id, RACK5], [WIDE5.id, WIDE5], [RACK4.id, RACK4], [SHORT.id, SHORT]])

function rack(over: Partial<PlacedFixture> = {}): PlacedFixture {
  return {
    id: 'r1', fixture_id: 'fx-rack5', x: 0, y: 0, rotation: 0, types: ['ankle', 'crew'], product_ids: [],
    patches: false, colour_mode: 'manual', hooks: {}, ...over,
  }
}
function layout(items: PlacedFixture[]): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, cell: { size: CELL_M, unit: 'm' }, booth: { width: 9, depth: 9, unit: 'm' }, items, zones: [] }
}
const PARTS: PartDef[] = [
  { id: 'stand', name: 'Rack stand (2 m)', size_variant: 'regular', kind: 'equipment', qty_owned: 0, photo_url: null, notes: null, active: true },
  { id: 'pb-reg', name: 'Pegboard panel – regular', size_variant: 'regular', kind: 'equipment', qty_owned: 0, photo_url: null, notes: null, active: true },
  { id: 'hook-med', name: 'Hook – medium', size_variant: 'regular', kind: 'consumable', qty_owned: 0, photo_url: null, notes: null, active: true },
] as PartDef[]
function partsFor(items: PlacedFixture[]) {
  const list = buildPartsList({ content: layout(items), fixtures: [...DEFS.values()], parts: PARTS, cellMetres: CELL_M })
  return { list, line: (n: string) => list.lines.find((l) => l.name === n)! }
}
const sum = (h: Record<string, number> | undefined) => Object.values(h ?? {}).reduce((s, n) => s + n, 0)
const names = {
  fixtureName: (id: string) => DEFS.get(id)?.name ?? 'Fixture',
  colourLabel: (p: string) => p,
  rackPanels: (i: PlacedFixture) => rackPanels(i, DEFS.get(i.fixture_id)),
}

test('constants: default 3, optional 4; defaultStockPanels 5 → 3, 4 → 3, 3 → 3, 2 → 2', () => {
  assert.equal(DEFAULT_STOCK_PANELS, 3)
  assert.equal(MAX_STOCK_PANELS, 4)
  assert.deepEqual([5, 4, 3, 2, 0].map(defaultStockPanels), [3, 3, 3, 2, 0])
})

test('5-panel recipe, no panels: 3 stock panels, 18 hooks; parts list 5 pegboard panels and 18 hooks', () => {
  for (const def of [RACK5, WIDE5]) {
    assert.equal(rackPanels(rack({ fixture_id: def.id }), def), 3)
    assert.equal(rackSummary(rack({ fixture_id: def.id }), def, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 18)
  }
  const { list, line } = partsFor([rack()])
  assert.equal(line('Pegboard panel – regular').needed, 5)
  assert.equal(line('Hook – medium').needed, 18)
  assert.equal(list.hook_notes[0].text, 'Regular rack: 3 stock panels × 6 hooks = 18 Hook – medium')
})

test('panels: 4 = 24 hooks (28 at 7 per panel); parts list still 5 pegboard panels', () => {
  assert.equal(rackSummary(rack({ panels: 4 }), RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 24)
  assert.equal(rackSummary(rack({ panels: 4, hooks_per_board: 7 }), RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
  const { line } = partsFor([rack({ panels: 4 })])
  assert.equal(line('Pegboard panel – regular').needed, 5)
  assert.equal(line('Hook – medium').needed, 24)
})

test('stored panels: 3 stays 3', () => {
  assert.equal(rackPanels(rack({ panels: 3 }), RACK5), 3)
  assert.equal(rackPanels(rack({ panels: 3 }), RACK4), 3)
})

test('the switch: choosing 4 saves panels: 4, choosing 3 removes the field', () => {
  const four = setRackPanels(rack(), RACK5, 4, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).item
  assert.equal(four.panels, 4)
  const three = setRackPanels(four, RACK5, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).item
  assert.equal('panels' in three, false)
})

test('history: "Regular rack 1: stock panels 3 → 4" and "4 → 3"', () => {
  const a = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })])
  const b = layout([rack({ panels: 4, product_ids: ['A'], hooks: { A: 2 } })])
  assert.deepEqual(diffLayout(a, b, names), ['Regular rack 1: stock panels 3 → 4'])
  assert.deepEqual(diffLayout(b, a, names), ['Regular rack 1: stock panels 4 → 3'])
})

test('old layout, Manual rack saved with 24 hooks: reads as 18, trimmed from the colour with the most first', () => {
  const old = rack({ product_ids: ['A', 'B', 'C'], hooks: { A: 10, B: 8, C: 6 } })
  const m = materialiseHooks(layout([old]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content.items[0]
  assert.equal(m.colour_mode, 'manual')
  assert.deepEqual(m.hooks, { A: 10, B: 8, C: 6 }, 'nothing is rewritten on load')
  const read = rackHooks(m, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks
  assert.deepEqual(read, { A: 6, B: 6, C: 6 })
  assert.equal(sum(read), 18)
  // Pairs follow the read hooks (ankle 8, crew 6, half 6).
  assert.deepEqual(hookedPairsFor(m, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf), { A: 48, B: 36, C: 36 })
  // The rack panel note: 6 hooks trimmed.
  assert.equal(stockPanelFit(m, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).trimmed, 6)
  // Set to 4, the saved hooks fit again and nothing is trimmed.
  assert.deepEqual(rackHooks({ ...m, panels: 4 }, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks, { A: 10, B: 8, C: 6 })
  assert.equal(stockPanelFit({ ...m, panels: 4 }, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).trimmed, 0)
})

test('old layout, Manual rack that already fits 18: nothing trimmed, no note', () => {
  const old = rack({ product_ids: ['A', 'B'], hooks: { A: 9, B: 9 } })
  assert.deepEqual(rackHooks(old, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks, { A: 9, B: 9 })
  assert.deepEqual(stockPanelFit(old, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf), { trimmed: 0, pinsOff: [] })
})

test('old layout, Auto rack saved with 24 hooks: the refresh refills it to 18 and it stays Auto', () => {
  const colours = Array.from({ length: 40 }, (_, i) => `C${i + 1}`)
  const ranks = colours.map((colour, i) => ({ colour, score: 100 - i, source: 'history' as const, pairs: 100 - i, eventDays: 3 }))
  const rankings: Rankings = new Map([['ankle', ranks], ['crew', ranks]])
  const old = rack({ id: 'a1', colour_mode: 'auto', product_ids: colours.slice(0, 12), hooks: Object.fromEntries(colours.slice(0, 12).map((c) => [c, 2])) })
  assert.equal(sum(old.hooks), 24)
  const content = materialiseHooks(layout([old]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
  const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: null })
  const out = res.content.items[0]
  assert.equal(out.colour_mode, 'auto')
  assert.equal(sum(out.hooks), 18)
  assert.deepEqual(res.changed, ['a1'])
})

test('Final layout: Auto does nothing (frozen)', () => {
  const colours = ['C1', 'C2']
  const rankings: Rankings = new Map([['ankle', colours.map((colour, i) => ({ colour, score: 10 - i, source: 'history' as const, pairs: 10, eventDays: 1 }))]])
  const old = rack({ id: 'a1', colour_mode: 'auto', product_ids: colours, hooks: { C1: 12, C2: 12 } })
  const res = applyAutoRacks(layout([old]), { defs: DEFS, rankings, final: true, only: null })
  assert.deepEqual(res.changed, [])
  assert.deepEqual(res.content.items[0].hooks, { C1: 12, C2: 12 })
})

test('board pins: a Board 4 pin reads as Any board at 3 (note), stays on Board 4 when the rack is set to 4', () => {
  const old = rack({ product_ids: ['A', 'B'], hooks: { A: 2, B: 2 }, boards: { A: 4, B: 1 } })
  assert.equal(boardOf(old, 'A', rackPanels(old, RACK5)), null)
  assert.equal(boardOf(old, 'B', rackPanels(old, RACK5)), 1)
  assert.deepEqual(stockPanelFit(old, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).pinsOff, [{ id: 'A', board: 4 }])
  const four = { ...old, panels: 4 as const }
  assert.equal(boardOf(four, 'A', rackPanels(four, RACK5)), 4)
  assert.deepEqual(stockPanelFit(four, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).pinsOff, [])
  // Going 4 → 3 by the switch moves the pin to Any board.
  const { item, movedPins } = setRackPanels(four, RACK5, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.deepEqual(movedPins, ['A'])
  assert.deepEqual(item.boards, { B: 1 })
})

test('3D: hooks on the top 3 panels, the bottom 2 bare; set to 4: the bottom 1 bare', () => {
  const geo = (it: PlacedFixture) =>
    pegboardGeometry(pegboardSpecFor({ def: RACK5, cellMetres: CELL_M, hooksPerBoard: 6, partName: () => '', stockPanels: rackPanels(it, RACK5) }))
  for (const [it, stocked] of [[rack(), 3], [rack({ panels: 4 }), 4]] as const) {
    const g = geo(it)
    const boards = g.boxes.filter((b) => b.kind === 'pegboard').sort((a, b) => b.y0 - a.y0) // top first
    assert.equal(boards.length, 5)
    assert.equal(g.hooks.length, stocked * 6)
    boards.forEach((b, k) => {
      const on = g.hooks.filter((h) => h.y >= b.y0 && h.y <= b.y1).length
      assert.equal(on, k < stocked ? 6 : 0, `panel ${k + 1} from the top`)
    })
  }
})

test('4-panel recipe: defaults to 3 with 4 optional', () => {
  assert.equal(rackPanels(rack({ fixture_id: 'fx-rack4' }), RACK4), 3)
  assert.equal(rackPanels(rack({ fixture_id: 'fx-rack4', panels: 4 }), RACK4), 4)
  assert.equal(partsFor([rack({ fixture_id: 'fx-rack4' })]).line('Hook – medium').needed, 18)
  assert.equal(partsFor([rack({ fixture_id: 'fx-rack4' })]).line('Pegboard panel – regular').needed, 4)
})

test('short racks unchanged: 3 panels, all stocked, 18 hooks', () => {
  const it = rack({ fixture_id: 'fx-short' })
  assert.equal(rackPanels(it, SHORT), 3)
  assert.equal(rackSummary(it, SHORT, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 18)
  const { line } = partsFor([it])
  assert.equal(line('Pegboard panel – regular').needed, 3)
  assert.equal(line('Hook – medium').needed, 18)
})

test('event stock untouched: the files this change touches never read or write location_stock', () => {
  const files = [
    'lib/layout/rack-hooks.ts', 'lib/layout/rack-panel.ts', 'lib/layout/racks.ts', 'lib/layout/boards.ts',
    'lib/layout/types.ts', 'lib/layout/validate.ts', 'lib/layout/outputs.ts',
    'components/layout/LayoutBuilder.tsx', 'components/fixtures/FixtureLibrary.tsx',
  ]
  for (const f of files) assert.equal(readFileSync(f, 'utf8').includes('location_stock'), false, f)
})

console.log(`\nAll ${passed} stock-panel default tests passed.`)
