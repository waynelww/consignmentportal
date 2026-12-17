// Tests for 5-panel pegboard racks (Regular and Wide, 2 m): 5 panels physically, socks on the top 3 by default,
// the 4th optional (Stock panels 4), the 5th always bare. The Stock panels 3 | 4 switch works on any recipe with
// 4 or more panels (a 4-panel recipe also defaults to 3). Short racks (3 panels) are unchanged.
// Pure: no database, no browser. Run: npx tsx scripts/test-layout-rack-5-panels.ts
import assert from 'node:assert/strict'
import { DEFAULT_HOOK_PAIRS, layoutHooks } from '../lib/layout/hooks'
import { applyAutoRacks, type Rankings } from '../lib/layout/auto-colours'
import { materialiseHooks, offersStockPanels, pegboardPanels, rackHooks, rackPanels, seatsOf, withoutStrayPanels } from '../lib/layout/rack-hooks'
import { rackSummary, setRackPanels, stepRackHooks } from '../lib/layout/rack-panel'
import { hookedPairsFor } from '../lib/layout/outputs'
import { buildPartsList } from '../lib/layout/parts-list'
import type { PartDef } from '../lib/layout/parts'
import { pegboardGeometry, pegboardSpecFor } from '../lib/layout/racks'
import { allocateHooks, boardCountFor, boardOf } from '../lib/layout/boards'
import { STARTER_RECIPES, starterRecipeFor } from '../lib/layout/recipes'
import { diffLayout } from '../lib/layout/diff'
import { LayoutContentSchema } from '../lib/layout/validate'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture } from '../lib/layout/types'

let passed = 0
function test(name: string, fn: () => void) {
  fn()
  passed++
  console.log('ok -', name)
}

const CELL_M = 0.5
const LAYOUT = layoutHooks({})
const CAT: Record<string, string> = { A: 'ankle', B: 'crew', C: 'half', D: 'crew' }
const categoryOf = (pid: string) => CAT[pid] ?? 'other'

const recipe = (panels: number) => [
  { part_id: 'stand', qty: 2, role: 'stand' as const },
  { part_id: 'pb-reg', qty: panels, role: 'pegboard' as const },
]
const BASE: FixtureDef = {
  id: 'fx-rack5', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', height: null, style: 'pegboard',
  recipe: recipe(5), quantity_owned: 2, display_capacity: 0, color: null, photo_url: null, notes: null, active: true, accessories: [],
}
const RACK5: FixtureDef = BASE
const RACK4: FixtureDef = { ...BASE, id: 'fx-rack4', recipe: recipe(4) }
const SHORT: FixtureDef = { ...BASE, id: 'fx-short', name: 'Short regular rack', height: 1, recipe: recipe(3) }
const DEFS = new Map<string, FixtureDef>([[RACK5.id, RACK5], [RACK4.id, RACK4], [SHORT.id, SHORT]])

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
  const list = buildPartsList({ content: layout(items), fixtures: [RACK5, RACK4, SHORT], parts: PARTS, cellMetres: CELL_M })
  return { list, line: (n: string) => list.lines.find((l) => l.name === n)! }
}
const geo = (def: FixtureDef, stock: number | undefined) =>
  pegboardGeometry(pegboardSpecFor({ def, cellMetres: CELL_M, hooksPerBoard: 6, partName: () => '', stockPanels: stock }))

// ── Stock panels ────────────────────────────────────────────────────────────────

test('5-panel recipe: default stock panels 3, 4 when set, never 5; the switch is offered', () => {
  assert.equal(pegboardPanels(RACK5), 5)
  assert.equal(rackPanels(rack(), RACK5), 3)
  assert.equal(rackPanels(rack(), RACK4), 3)
  assert.equal(rackPanels(rack({ panels: 4 }), RACK4), 4)
  assert.equal(rackPanels(rack({ panels: 4 }), RACK5), 4)
  assert.equal(rackPanels(rack({ panels: 3 }), RACK5), 3)
  assert.equal(offersStockPanels(RACK5), true)
  assert.equal(offersStockPanels(RACK4), true)
  assert.equal(offersStockPanels(SHORT), false)
})

test('5-panel recipe: 18 hooks by default; set to 4: 24 hooks at 6 per panel, 28 at 7; pairs as on a 4-panel rack', () => {
  assert.equal(rackSummary(rack(), RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 18)
  assert.equal(rackSummary(rack({ hooks_per_board: 7 }), RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 21)
  const item = rack({ panels: 4, product_ids: ['A', 'B'], hooks: { A: 10, B: 14 } })
  assert.equal(rackSummary(item, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 24)
  assert.equal(rackSummary({ ...item, hooks_per_board: 7 }, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 28)
  const five = hookedPairsFor(item, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  const four = hookedPairsFor({ ...item, fixture_id: 'fx-rack4' }, RACK4, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.deepEqual(five, four)
  assert.deepEqual(five, { A: 80, B: 84 })
})

test('5-panel recipe: hooks never go past 18 by default, or 24 set to 4 (no hooks on the bottom panel)', () => {
  let item = rack({ product_ids: ['A'], hooks: { A: 18 } })
  item = stepRackHooks(item, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf, 'A', 1)
  assert.equal(item.hooks?.A, 18)
  let four = rack({ panels: 4, product_ids: ['A'], hooks: { A: 24 } })
  four = stepRackHooks(four, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf, 'A', 1)
  assert.equal(four.hooks?.A, 24)
  assert.equal(rackHooks(rack({ panels: 4, product_ids: ['A'], hooks: { A: 30 } }), RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks.A, 24)
  assert.equal(rackHooks(rack({ product_ids: ['A'], hooks: { A: 30 } }), RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks.A, 18)
})

test('5-panel recipe, 4 → 3: 18 hooks, Manual trim from the colour with the most', () => {
  const item = rack({ panels: 4, product_ids: ['A', 'B'], hooks: { A: 14, B: 10 } })
  const { item: next, trimmed } = setRackPanels(item, RACK5, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(next.panels, undefined)
  assert.equal(trimmed, 6)
  assert.deepEqual(next.hooks, { A: 9, B: 9 })
  assert.equal(rackSummary(next, RACK5, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).total, 18)
  // Back to 4: panels: 4 is saved and nothing is trimmed.
  const back = setRackPanels(next, RACK5, 4, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(back.item.panels, 4)
  assert.equal(back.trimmed, 0)
  assert.equal(rackPanels(back.item, RACK5), 4)
})

test('Auto fill on a 5-panel rack fills 18 hooks by default (24 set to 4) and stays Auto', () => {
  const colours = Array.from({ length: 40 }, (_, i) => `C${i + 1}`)
  const ranks = colours.map((colour, i) => ({ colour, score: 100 - i, source: 'history' as const, pairs: 100 - i, eventDays: 3 }))
  const rankings: Rankings = new Map([['ankle', ranks], ['crew', ranks]])
  for (const [panels, want] of [[undefined, 18], [3, 18], [4, 24]] as const) {
    const auto = rack({ id: 'a1', colour_mode: 'auto', product_ids: [], hooks: {}, ...(panels ? { panels } : {}) })
    const content = materialiseHooks(layout([auto]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content
    const res = applyAutoRacks(content, { defs: DEFS, rankings, final: false, only: new Set(['a1']) })
    const out = res.content.items[0]
    assert.equal(out.colour_mode, 'auto')
    assert.equal(Object.values(out.hooks ?? {}).reduce((s, n) => s + n, 0), want)
  }
})

// ── Parts list ──────────────────────────────────────────────────────────────────

test('parts: a 5-panel rack with no panels counts 5 pegboard panels and 18 hooks (3 × 6)', () => {
  const { list, line } = partsFor([rack()])
  assert.equal(line('Pegboard panel – regular').needed, 5)
  assert.equal(line('Hook – medium').needed, 18)
  assert.equal(list.hook_notes[0].text, 'Regular rack: 3 stock panels × 6 hooks = 18 Hook – medium')
})

test('parts: Stock panels 4 on a 5-panel rack still counts 5 pegboard panels, and 24 hooks', () => {
  const { list, line } = partsFor([rack({ panels: 4 })])
  assert.equal(line('Pegboard panel – regular').needed, 5)
  assert.equal(line('Hook – medium').needed, 24)
  assert.equal(list.hook_notes[0].text, 'Regular rack: 4 stock panels × 6 hooks = 24 Hook – medium')
})

test('parts: a 4-panel recipe also defaults to 3 (4 panels, 18 hooks; set to 4 → 24)', () => {
  assert.equal(partsFor([rack({ fixture_id: 'fx-rack4' })]).line('Pegboard panel – regular').needed, 4)
  assert.equal(partsFor([rack({ fixture_id: 'fx-rack4' })]).line('Hook – medium').needed, 18)
  assert.equal(partsFor([rack({ fixture_id: 'fx-rack4', panels: 4 })]).line('Hook – medium').needed, 24)
})

test('parts: a short rack is unchanged (3 panels, 18 hooks)', () => {
  const { line } = partsFor([rack({ fixture_id: 'fx-short' })])
  assert.equal(line('Pegboard panel – regular').needed, 3)
  assert.equal(line('Hook – medium').needed, 18)
})

// ── 3D ──────────────────────────────────────────────────────────────────────────

test('3D: a 5-panel rack set to 4 draws 5 panels within the 2 m height; hooks on the top 4, the bottom one bare', () => {
  const g = geo(RACK5, rackPanels(rack({ panels: 4 }), RACK5))
  const boards = g.boxes.filter((b) => b.kind === 'pegboard').sort((a, b) => a.y0 - b.y0)
  assert.equal(boards.length, 5)
  assert.equal(g.panelCount, 4)
  assert.equal(g.hooks.length, 24)
  assert.equal(g.hooks.some((h) => h.y >= boards[0].y0 && h.y <= boards[0].y1), false, 'bottom panel is bare')
  for (const b of boards.slice(1)) assert.equal(g.hooks.filter((h) => h.y >= b.y0 && h.y <= b.y1).length, 6)
  // Same 2 m rack: the logo board is in the same place, the panels share the same space.
  const g4 = geo(RACK4, 4)
  const top = (x: typeof g) => x.boxes.find((b) => b.kind === 'logo_board')!
  assert.deepEqual(top(g), top(g4))
  const span = (x: typeof g) => {
    const p = x.boxes.filter((b) => b.kind === 'pegboard')
    return [Math.min(...p.map((b) => b.y0)), Math.max(...p.map((b) => b.y1))]
  }
  assert.deepEqual(span(g), span(g4))
  assert.ok(Math.max(...g.boxes.map((b) => b.y1)) <= 2 + 1e-9)
})

test('3D: no stock panels given on a 5-panel recipe stocks only the top 3', () => {
  assert.equal(geo(RACK5, undefined).hooks.length, 18)
})

test('3D: a 5-panel rack with no panels saved: 18 hooks on the top 3, the two bottom panels bare', () => {
  const g = geo(RACK5, rackPanels(rack(), RACK5))
  const boards = g.boxes.filter((b) => b.kind === 'pegboard').sort((a, b) => a.y0 - b.y0)
  assert.equal(boards.length, 5)
  assert.equal(g.hooks.length, 18)
  assert.equal(g.panelCount, 3)
  assert.ok(g.hooks.every((h) => h.y > boards[1].y1), 'two bottom panels bare')
})

test('3D: allocation fills from the top board down (Board 1 = top) on the stock panels only', () => {
  const g = geo(RACK5, 4)
  const a = allocateHooks({ panels: g.panelCount, perBoard: 6, colours: [{ id: 'A', hooks: 6, perHook: 8, board: null }] })
  const held = g.hooks.filter((_, k) => a.hooks[k] === 'A')
  const topY = Math.max(...g.hooks.map((h) => h.y))
  assert.equal(held.length, 6)
  assert.ok(held.every((h) => h.y === topY))
})

test('3D: a 4-panel recipe is unchanged; a short rack is unchanged', () => {
  assert.equal(geo(RACK4, 4).boxes.filter((b) => b.kind === 'pegboard').length, 4)
  assert.equal(geo(RACK4, 4).hooks.length, 24)
  assert.equal(geo(RACK4, 3).hooks.length, 18)
  assert.equal(geo(SHORT, rackPanels(rack({ fixture_id: 'fx-short' }), SHORT)).hooks.length, 18)
})

// ── Boards ──────────────────────────────────────────────────────────────────────

test('boards: a 5-panel rack offers 3 boards by default (4 when set); a pin below the stock panels is Any board', () => {
  assert.equal(boardCountFor(RACK5, CELL_M), 3)
  assert.equal(boardCountFor(RACK4, CELL_M), 3)
  assert.equal(boardCountFor(SHORT, CELL_M), 3)
  const plain = rack({ product_ids: ['A'], boards: { A: 4 }, hooks: { A: 2 } })
  assert.equal(boardOf(plain, 'A', rackPanels(plain, RACK5)), null, 'Board 4 reads as Any board at 3 stock panels')
  const item = rack({ panels: 4, product_ids: ['A', 'B'], boards: { A: 4, B: 5 }, hooks: { A: 2, B: 2 } })
  assert.equal(boardOf(item, 'A', rackPanels(item, RACK5)), 4)
  assert.equal(boardOf(item, 'B', rackPanels(item, RACK5)), null)
  assert.deepEqual(seatsOf(item, rackPanels(item, RACK5)).map((s) => s.board), [4, null])
  const { item: three, movedPins } = setRackPanels(item, RACK5, 3, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.deepEqual(movedPins.sort(), ['A', 'B'])
  assert.equal(three.boards, undefined)
})

// ── Save, validation, history, old layouts ──────────────────────────────────────

test('save: panels is kept on a 5-panel rack and a 4-panel rack, dropped on a short rack', () => {
  const content = layout([rack({ panels: 4 }), rack({ id: 'r4', fixture_id: 'fx-rack4', x: 4, panels: 3 }), rack({ id: 'rs', fixture_id: 'fx-short', y: 4, panels: 4 })])
  const out = withoutStrayPanels(content, DEFS)
  const byId = new Map(out.items.map((i) => [i.id, i]))
  assert.equal(byId.get('r1')?.panels, 4)
  assert.equal(byId.get('r4')?.panels, 3)
  assert.equal('panels' in (byId.get('rs') ?? {}), false)
})

test('validation: stored panels is still 3 or 4 only', () => {
  const parse = (panels: unknown) => LayoutContentSchema.safeParse(layout([{ ...rack(), panels } as unknown as PlacedFixture])).success
  assert.equal(parse(3), true)
  assert.equal(parse(4), true)
  assert.equal(parse(5), false)
})

test('old layouts: a rack with no panels reads the same (3 stock panels) whether its recipe is 4 or 5', () => {
  const old = rack({ product_ids: ['A', 'B'], hooks: { A: 12, B: 12 } })
  const before = materialiseHooks(layout([{ ...old, fixture_id: 'fx-rack4' }]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content.items[0]
  const after = materialiseHooks(layout([old]), DEFS, DEFAULT_HOOK_PAIRS, categoryOf).content.items[0]
  assert.deepEqual(after.hooks, before.hooks)
  assert.equal(after.panels, undefined)
  assert.equal(withoutStrayPanels(layout([after]), DEFS).items[0], after)
  // The stock panel count reads 3 on both, so the history shows no panel line for the recipe change.
  const names = { fixtureName: () => 'Regular rack', colourLabel: (p: string) => p, rackPanels: (i: PlacedFixture) => rackPanels(i, DEFS.get(i.fixture_id)) }
  assert.equal(diffLayout(layout([{ ...old, fixture_id: 'fx-rack4' }]), layout([{ ...old, fixture_id: 'fx-rack4' }]), names).length, 0)
  assert.equal(rackPanels(old, RACK4), rackPanels(old, RACK5))
})

test('history: "Regular rack 1: stock panels 3 → 4" on a 5-panel rack', () => {
  const names = { fixtureName: () => 'Regular rack', colourLabel: (p: string) => p, rackPanels: (i: PlacedFixture) => rackPanels(i, DEFS.get(i.fixture_id)) }
  const prev = layout([rack({ product_ids: ['A'], hooks: { A: 2 } })])
  const next = layout([rack({ panels: 4, product_ids: ['A'], hooks: { A: 2 } })])
  assert.ok(diffLayout(prev, next, names).includes('Regular rack 1: stock panels 3 → 4'))
})

test('starter recipes: Regular and Wide racks have 5 pegboard panels; short racks keep 3', () => {
  const pegs = (name: string) => starterRecipeFor(name)!.lines.find((l) => l.role === 'pegboard')!.qty
  assert.equal(pegs('Regular rack'), 5)
  assert.equal(pegs('Wide rack'), 5)
  assert.equal(pegs('Short regular rack'), 3)
  assert.equal(pegs('Short wide rack'), 3)
  assert.equal(STARTER_RECIPES.length, 5)
})

console.log(`\nAll ${passed} 5-panel rack tests passed.`)
