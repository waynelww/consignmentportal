// Unit test for stacked Stock boxes (a placed Stock box can be 1–6 boxes on top of each other).
// Covers: saving and loading the stack, the 1–6 limit, stripping it from any other fixture, the used
// count (sum of stacks) and the over-owned warning, the parts list (recipe × stack), the 3D model
// (N boxes at the right heights, name above the top box), the history line, the plan label, and that
// old layouts without `stack` behave exactly as before. Pure: no database, no WebGL.
// Run: npx tsx scripts/test-layout-stacks.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseLayoutContent, LayoutContentSchema } from '../lib/layout/validate'
import { withoutStrayStacks, isStackable, stackOf, stackLevels, stackHeight, stackedName, storedStack, STACK_MAX, STACK_MIN } from '../lib/layout/stacks'
import { buildOutputs, type OutputProduct, type PosHistory } from '../lib/layout/outputs'
import { buildPartsList } from '../lib/layout/parts-list'
import { buildScene3D } from '../lib/layout/scene3d'
import { diffLayout, type DiffNames } from '../lib/layout/diff'
import { DEFAULT_LAYOUT_CONTENT, type FixtureDef, type LayoutContent, type PlacedFixture, type RecipeLine } from '../lib/layout/types'
import type { PartDef } from '../lib/layout/parts'

let failures = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failures++
    console.log(`FAIL  ${name}`)
    console.log(`      ${(err as Error).message}`)
  }
}

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

// ── Fixtures ─────────────────────────────────────────────────────────────────
function fixture(over: Partial<FixtureDef> & { id: string; name: string }): FixtureDef {
  return {
    width: 0.7, depth: 0.75, unit: 'm', height: 0.5, quantity_owned: 4, display_capacity: 0,
    color: '#B08A5A', photo_url: null, notes: null, active: true, accessories: [], style: 'box', no_stock: true,
    ...over,
  }
}

const STOCK_BOX = fixture({ id: 'fx-stock', name: 'Stock box' })
const PLAIN_BOX = fixture({ id: 'fx-table', name: 'Table', width: 1.2, depth: 0.6, height: 0.9, no_stock: false, display_capacity: 20, quantity_owned: 3 })
const WHEEL = fixture({ id: 'fx-wheel', name: 'Spinning wheel', width: 0.6, depth: 0.6, height: 1.8, style: 'wheel' })
const RACK = fixture({ id: 'fx-rack', name: 'Regular rack', width: 0.69, depth: 0.35, height: 2, style: 'pegboard', no_stock: false, quantity_owned: 2 })
const ALL_DEFS = [STOCK_BOX, PLAIN_BOX, WHEEL, RACK]
const defById = new Map(ALL_DEFS.map((f) => [f.id, f]))

const CELL = { size: 0.5, unit: 'm' as const }
function item(id: string, fixtureId: string, x: number, y: number, extra: Partial<PlacedFixture> = {}): PlacedFixture {
  return { id, fixture_id: fixtureId, x, y, rotation: 0, types: [], product_ids: [], patches: false, ...extra }
}
function layout(items: PlacedFixture[]): LayoutContent {
  return { ...DEFAULT_LAYOUT_CONTENT, booth: { width: 7, depth: 7, unit: 'm' }, cell: CELL, items, zones: [] }
}

const products: OutputProduct[] = []
const emptyHistory: PosHistory = { events: [] }
const outputArgs = { eventDays: 2, eventSize: 'medium' as const, products, history: emptyHistory }

// ── Stock rule: which fixtures can be stacked ───────────────────────────────
test('only a box with no_stock (the Stock box) can be stacked', () => {
  assert.equal(isStackable(STOCK_BOX), true)
  assert.equal(isStackable(fixture({ id: 'x', name: 'Box without style', style: undefined })), true, 'missing style = box')
  assert.equal(isStackable(PLAIN_BOX), false, 'a box that holds stock')
  assert.equal(isStackable(WHEEL), false, 'a wheel')
  assert.equal(isStackable(RACK), false, 'a pegboard rack')
  assert.equal(isStackable(undefined), false)
})

// ── Limits and validation ───────────────────────────────────────────────────
test('stack limits: whole numbers 1 to 6 are accepted by the schema', () => {
  assert.equal(STACK_MIN, 1)
  assert.equal(STACK_MAX, 6)
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const parsed = parseLayoutContent(layout([item('s', 'fx-stock', 0, 0, { stack: n })]))
    assert.equal(parsed.ok, true, `stack ${n} should be accepted`)
  }
})

test('stack limits: 0, 7, a fraction and a string are refused by the schema', () => {
  for (const bad of [0, 7, 2.5, -1, '3', null]) {
    const raw = JSON.parse(JSON.stringify(layout([item('s', 'fx-stock', 0, 0)])))
    raw.items[0].stack = bad
    const parsed = parseLayoutContent(raw)
    assert.equal(parsed.ok, false, `stack ${String(bad)} should be refused`)
  }
  const seven = parseLayoutContent(layout([item('s', 'fx-stock', 0, 0, { stack: 7 })]))
  assert.equal(seven.ok, false)
  if (!seven.ok) assert.match(seven.error, /1 to 6/)
})

test('stackOf clamps and defaults: missing = 1, out of range = 1..6', () => {
  assert.equal(stackOf(item('a', 'fx-stock', 0, 0), STOCK_BOX), 1)
  assert.equal(stackOf(item('a', 'fx-stock', 0, 0, { stack: 3 }), STOCK_BOX), 3)
  assert.equal(stackOf(item('a', 'fx-stock', 0, 0, { stack: 9 }), STOCK_BOX), 6)
  assert.equal(stackOf(item('a', 'fx-stock', 0, 0, { stack: 0 }), STOCK_BOX), 1)
  assert.equal(stackOf(item('a', 'fx-stock', 0, 0, { stack: 2.5 }), STOCK_BOX), 1)
})

test('stackOf ignores a stack on any fixture other than the Stock box', () => {
  assert.equal(stackOf(item('t', 'fx-table', 0, 0, { stack: 4 }), PLAIN_BOX), 1)
  assert.equal(stackOf(item('w', 'fx-wheel', 0, 0, { stack: 4 }), WHEEL), 1)
})

test('storedStack: 1 is stored as missing, so an unstacked box saves as before', () => {
  assert.equal(storedStack(1), undefined)
  assert.equal(storedStack(0), undefined)
  assert.equal(storedStack(3), 3)
  assert.equal(storedStack(6), 6)
  assert.equal(storedStack(7), 6)
})

// ── Save and load ───────────────────────────────────────────────────────────
test('stack saves and loads: a stack of 3 survives the save JSON and the schema', () => {
  const saved = JSON.stringify(layout([item('s1', 'fx-stock', 1, 1, { stack: 3 })]))
  const loaded = parseLayoutContent(JSON.parse(saved))
  assert.equal(loaded.ok, true)
  if (!loaded.ok) return
  assert.equal(loaded.content.items[0].stack, 3)
  assert.equal(stackOf(loaded.content.items[0], STOCK_BOX), 3)
})

test('stack is stripped on save from any fixture that is not a Stock box', () => {
  const content = layout([
    item('s1', 'fx-stock', 0, 0, { stack: 3 }),
    item('t1', 'fx-table', 2, 0, { stack: 4 }),
    item('w1', 'fx-wheel', 4, 0, { stack: 2 }),
    item('r1', 'fx-rack', 0, 2, { stack: 5 }),
  ])
  const stripped = withoutStrayStacks(content, defById)
  assert.equal(stripped.items[0].stack, 3, 'Stock box keeps its stack')
  assert.equal('stack' in stripped.items[1], false, 'table: stripped')
  assert.equal('stack' in stripped.items[2], false, 'wheel: stripped')
  assert.equal('stack' in stripped.items[3], false, 'rack: stripped')
  assert.equal(content.items[1].stack, 4, 'the input is not changed')
})

test('withoutStrayStacks returns the same object when there is nothing to strip', () => {
  const content = layout([item('s1', 'fx-stock', 0, 0, { stack: 2 }), item('t1', 'fx-table', 2, 0)])
  assert.equal(withoutStrayStacks(content, defById), content)
})

test('the schema keeps stack as a plain field (stripping is a separate save step)', () => {
  const parsed = LayoutContentSchema.parse(layout([item('t1', 'fx-table', 2, 0, { stack: 2 })]))
  assert.equal(parsed.items[0].stack, 2)
})

// ── Used count, over-owned warning ──────────────────────────────────────────
test('used count = sum of stacks (3 + 2 = 5 Stock boxes used)', () => {
  const content = layout([
    item('s1', 'fx-stock', 0, 0, { stack: 3 }),
    item('s2', 'fx-stock', 2, 0, { stack: 2 }),
  ])
  const out = buildOutputs({ ...outputArgs, content, fixtures: ALL_DEFS })
  const row = out.fixtures.find((f) => f.fixture_id === 'fx-stock')!
  assert.equal(row.used, 5)
  assert.equal(row.owned, 4)
  assert.equal(row.over, true)
})

test('over-owned warning uses the stacked count', () => {
  const content = layout([item('s1', 'fx-stock', 0, 0, { stack: 5 })])
  const out = buildOutputs({ ...outputArgs, content, fixtures: [{ ...STOCK_BOX, quantity_owned: 4 }, PLAIN_BOX, WHEEL, RACK] })
  assert.ok(out.warnings.includes('Stock box: 5 used, only 4 owned'), out.warnings.join(' | '))
})

test('a stacked box within what is owned gives no warning', () => {
  const content = layout([item('s1', 'fx-stock', 0, 0, { stack: 4 })])
  const out = buildOutputs({ ...outputArgs, content, fixtures: ALL_DEFS })
  assert.equal(out.fixtures.find((f) => f.fixture_id === 'fx-stock')!.used, 4)
  assert.deepEqual(out.warnings.filter((w) => / used, only /.test(w)), [], 'no over-owned warning')
})

test('accessories are counted per stacked box', () => {
  const withAcc = fixture({ id: 'fx-stock', name: 'Stock box', accessories: [{ item: 'Cable tie', qty: 2 }] })
  const content = layout([item('s1', 'fx-stock', 0, 0, { stack: 3 })])
  const out = buildOutputs({ ...outputArgs, content, fixtures: [withAcc, PLAIN_BOX, WHEEL, RACK] })
  assert.deepEqual(out.accessories, [{ item: 'Cable tie', qty: 6 }])
})

test('a stray stack on a non-stock fixture still counts as one (defence if it was not stripped)', () => {
  const content = layout([item('t1', 'fx-table', 2, 0, { stack: 4 })])
  const out = buildOutputs({ ...outputArgs, content, fixtures: ALL_DEFS })
  assert.equal(out.fixtures.find((f) => f.fixture_id === 'fx-table')!.used, 1)
})

// ── Parts list: recipe × stack ──────────────────────────────────────────────
const PART_CRATE: PartDef = { id: 'p-crate', name: 'Crate lid', size_variant: 'none', kind: 'equipment', qty_owned: 10, photo_url: null, notes: null, active: true }
const crateRecipe: RecipeLine[] = [{ part_id: 'p-crate', qty: 2, role: 'other' }]
test('parts list: a stack of 3 needs the recipe 3 times over', () => {
  const stockWithRecipe = fixture({ id: 'fx-stock', name: 'Stock box', recipe: crateRecipe })
  const content = layout([item('s1', 'fx-stock', 0, 0, { stack: 3 })])
  const list = buildPartsList({ content, fixtures: [stockWithRecipe], parts: [PART_CRATE], cellMetres: 0.5 })
  assert.equal(list.lines.find((l) => l.part_id === 'p-crate')!.recipe, 6)
})

test('parts list: an unstacked box needs the recipe once (old layouts unchanged)', () => {
  const stockWithRecipe = fixture({ id: 'fx-stock', name: 'Stock box', recipe: crateRecipe })
  const content = layout([item('s1', 'fx-stock', 0, 0)])
  const list = buildPartsList({ content, fixtures: [stockWithRecipe], parts: [PART_CRATE], cellMetres: 0.5 })
  assert.equal(list.lines.find((l) => l.part_id === 'p-crate')!.recipe, 2)
})

// ── 3D: N boxes at the right heights ────────────────────────────────────────
test('stackLevels: 3 boxes of 0.5 m sit at 0–0.5, 0.5–1.0 and 1.0–1.5', () => {
  const levels = stackLevels(0.5, 3)
  assert.equal(levels.length, 3)
  levels.forEach((l, i) => {
    near(l.bottom, i * 0.5)
    near(l.top, (i + 1) * 0.5)
    assert.equal(l.index, i)
  })
  near(stackHeight(0.5, 3), 1.5)
})

test('stackLevels: one box is the plain box; the count is kept to 1..6', () => {
  assert.equal(stackLevels(0.5, 1).length, 1)
  assert.equal(stackLevels(0.5, 0).length, 1)
  assert.equal(stackLevels(0.5, 9).length, 6)
})

test('3D model: the stock box carries its stack; the camera height covers the whole stack', () => {
  const content = layout([item('s1', 'fx-stock', 1, 1, { stack: 3 })])
  const model = buildScene3D(content, ALL_DEFS, [])
  const box = model.boxes.find((b) => b.id === 's1')!
  assert.equal(box.stack, 3)
  near(box.h, 0.5, 1e-9)
  near(model.maxHeight, 1.5, 1e-9)
  // Footprint is the same as one box.
  assert.ok(box.w > 0 && box.d > 0)
})

test('3D model: an unstacked box is one box of its own height (old layouts unchanged)', () => {
  const content = layout([item('s1', 'fx-stock', 1, 1)])
  const model = buildScene3D(content, ALL_DEFS, [])
  assert.equal(model.boxes[0].stack, 1)
  near(model.maxHeight, 0.5, 1e-9)
})

test('3D source: each stacked box is drawn with the shared stack levels and the name sits above the top', () => {
  const src = readFileSync(join(__dirname, '..', 'components', 'layout', 'View3DScene.tsx'), 'utf8')
  assert.match(src, /const levels = stackLevels\(b\.h, b\.stack\)/)
  assert.match(src, /for \(const level of levels\)/)
  assert.match(src, /mesh\.position\.set\(b\.x, \(level\.bottom \+ level\.top\) \/ 2, b\.z\)/)
  assert.match(src, /addNameLabel\(b, false, topY - b\.h\)/)
})

// ── History line ────────────────────────────────────────────────────────────
const names: DiffNames = {
  fixtureName: (id) => (id === 'fx-stock' ? 'Stock box' : id),
  colourLabel: (id) => id,
}

test('history: "Stock box 1: stacked 1 → 3"', () => {
  const before = layout([item('s1', 'fx-stock', 0, 0)])
  const after = layout([item('s1', 'fx-stock', 0, 0, { stack: 3 })])
  assert.deepEqual(diffLayout(before, after, names), ['Stock box 1: stacked 1 → 3'])
})

test('history: the number is the copy in the order placed', () => {
  const before = layout([item('s1', 'fx-stock', 0, 0), item('s2', 'fx-stock', 2, 0)])
  const after = layout([item('s1', 'fx-stock', 0, 0), item('s2', 'fx-stock', 2, 0, { stack: 2 })])
  assert.deepEqual(diffLayout(before, after, names), ['Stock box 2: stacked 1 → 2'])
})

test('history: unstacking back to 1 reads "stacked 3 → 1"', () => {
  const before = layout([item('s1', 'fx-stock', 0, 0, { stack: 3 })])
  const after = layout([item('s1', 'fx-stock', 0, 0)])
  assert.deepEqual(diffLayout(before, after, names), ['Stock box 1: stacked 3 → 1'])
})

test('history: no line when the stack did not change, and a missing stack reads as 1', () => {
  const plain = layout([item('s1', 'fx-stock', 0, 0)])
  const explicitOne = layout([item('s1', 'fx-stock', 0, 0, { stack: 1 })])
  assert.deepEqual(diffLayout(plain, explicitOne, names), [])
  const three = layout([item('s1', 'fx-stock', 0, 0, { stack: 3 })])
  assert.deepEqual(diffLayout(three, three, names), [])
})

// ── Plan label ──────────────────────────────────────────────────────────────
test('plan label: "Stock box ×3" when stacked, the plain name otherwise', () => {
  assert.equal(stackedName('Stock box', 3), 'Stock box ×3')
  assert.equal(stackedName('Stock box', 1), 'Stock box')
})

// ── Old layouts and the inspector ───────────────────────────────────────────
test('old layouts (no stack anywhere) save, count and draw as before', () => {
  const old = JSON.parse(JSON.stringify(layout([item('s1', 'fx-stock', 0, 0), item('t1', 'fx-table', 2, 0)])))
  const parsed = parseLayoutContent(old)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(withoutStrayStacks(parsed.content, defById), parsed.content, 'nothing to strip')
  const out = buildOutputs({ ...outputArgs, content: parsed.content, fixtures: ALL_DEFS })
  assert.equal(out.fixtures.find((f) => f.fixture_id === 'fx-stock')!.used, 1)
  const model = buildScene3D(parsed.content, ALL_DEFS, [])
  assert.ok(model.boxes.every((b) => b.stack === 1))
})

test('inspector source: the Stacked row sits under Rotate / Duplicate / Delete, with 40 px buttons and 1–6 limits', () => {
  const src = readFileSync(join(__dirname, '..', 'components', 'layout', 'LayoutBuilder.tsx'), 'utf8')
  assert.match(src, /Stacked<\/p>/)
  assert.match(src, /isStackable\(def\) && \(\(\) => \{/)
  assert.match(src, /const stepClass = 'flex h-10 w-10/)
  assert.match(src, /disabled=\{stack <= STACK_MIN\}/)
  assert.match(src, /disabled=\{stack >= STACK_MAX\}/)
})

console.log(failures === 0 ? '\nAll stacked Stock box tests passed.' : `\n${failures} test(s) failed.`)
if (failures > 0) process.exit(1)
