// Unit test for the 3D view's height defaults and scene model (lib/layout/heights.ts,
// lib/layout/scene3d.ts). Run: npx tsx scripts/test-layout-scene3d.ts
import assert from 'node:assert/strict'
import { defaultFor, defaultHeightInUnit, fixtureHeightMetres } from '../lib/layout/heights'
import { buildScene3D, type ColourRef } from '../lib/layout/scene3d'
import type { LayoutContent, PlacedFixture } from '../lib/layout/types'

let failures = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (e) {
    failures++
    console.log(`FAIL  ${name}`)
    console.log(`      ${e instanceof Error ? e.message : String(e)}`)
  }
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

// ── Heights ──────────────────────────────────────────────────────────────────
test('name defaults match the brief', () => {
  assert.equal(defaultFor('Grid wall panel').metres, 1.8)
  assert.equal(defaultFor('Hanging rack').metres, 1.5)
  assert.equal(defaultFor('Table').metres, 0.75)
  assert.equal(defaultFor('Shelf').metres, 1.2)
  assert.equal(defaultFor('Bin').metres, 0.6)
  assert.equal(defaultFor('POS counter').metres, 1.0)
  assert.equal(defaultFor('Banner').metres, 2.0)
  assert.equal(defaultFor('Patch station').metres, 0.9)
})

test('unmatched names fall back to 1.0 m, front', () => {
  const d = defaultFor('Mystery stand')
  assert.equal(d.metres, 1.0)
  assert.equal(d.kind, 'front')
})

test('words match whole words only (cabinet is not a bin)', () => {
  assert.equal(defaultFor('Cabinet').metres, 1.0)
  assert.equal(defaultFor('Bingo table').metres, 0.75)
})

test('sock photos go on top for tables, bins and counters; front for the rest', () => {
  assert.equal(defaultFor('Table').kind, 'top')
  assert.equal(defaultFor('Bin').kind, 'top')
  assert.equal(defaultFor('POS counter').kind, 'top')
  assert.equal(defaultFor('Grid wall panel').kind, 'front')
  assert.equal(defaultFor('Hanging rack').kind, 'front')
})

test('empty height uses the name default and is flagged', () => {
  const h = fixtureHeightMetres({ name: 'Grid wall panel', height: null, unit: 'ft' }, 0.5)
  assert.deepEqual(h, { metres: 1.8, isDefault: true })
})

test('stored height is converted from the fixture unit', () => {
  near(fixtureHeightMetres({ name: 'X', height: 6, unit: 'ft' }, 0.5).metres, 1.8288)
  near(fixtureHeightMetres({ name: 'X', height: 150, unit: 'cm' }, 0.5).metres, 1.5)
  near(fixtureHeightMetres({ name: 'X', height: 2, unit: 'm' }, 0.5).metres, 2)
  near(fixtureHeightMetres({ name: 'X', height: 3, unit: 'cells' }, 0.5).metres, 1.5)
  assert.equal(fixtureHeightMetres({ name: 'X', height: 2, unit: 'm' }, 0.5).isDefault, false)
})

test('default shown on the Fixtures page is in the fixture unit', () => {
  const ft = defaultHeightInUnit('Table', 'ft')
  assert.equal(ft.unit, 'ft')
  near(ft.value, 0.75 / 0.3048, 1e-9)
  assert.deepEqual(defaultHeightInUnit('Table', 'cm'), { value: 75, unit: 'cm' })
  assert.deepEqual(defaultHeightInUnit('Table', 'cells'), { value: 0.75, unit: 'm' })
})

// ── Scene model ──────────────────────────────────────────────────────────────
const FIX = [
  { id: 'panel', name: 'Grid wall panel', width: 1.2, depth: 0.6, unit: 'm' as const, height: null, color: '#112233' },
  { id: 'table', name: 'Table', width: 1.5, depth: 0.75, unit: 'm' as const, height: 0.8, color: null },
]
const COLOURS: ColourRef[] = [{ id: 'c1', sku: 'A6', image_url: 'https://example.com/a6.jpg' }]
const BASE: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: { size: 0.5, unit: 'm' },
  backup_multiplier: 1,
  items: [],
  zones: [],
}
const item = (over: Partial<PlacedFixture>): PlacedFixture => ({
  id: 'i', fixture_id: 'panel', x: 0, y: 0, rotation: 0, types: [], product_ids: [], auto_pairs: true, pairs: {}, patches: false, ...over,
})

test('booth floor is the true size and the grid is 14 × 14 on 0.5 m cells', () => {
  const s = buildScene3D(BASE, FIX, COLOURS)
  assert.equal(s.width, 7)
  assert.equal(s.depth, 7)
  assert.deepEqual(s.grid, { w: 14, h: 14 })
  near(s.cellX, 0.5)
})

test('a fixture sits on its footprint, centred on the floor', () => {
  // 1.2 m × 0.6 m → 3 × 2 cells (rounded up) = 1.5 m × 1.0 m, at the top-left.
  const s = buildScene3D({ ...BASE, items: [item({ id: 'a', x: 0, y: 0 })] }, FIX, COLOURS)
  const b = s.boxes[0]
  near(b.w, 1.5)
  near(b.d, 1.0)
  near(b.x, -2.75)
  near(b.z, -3.0)
  assert.equal(b.color, '#112233')
  assert.equal(b.heightIsDefault, true)
  near(b.h, 1.8)
  assert.equal(b.photoKind, 'front')
})

test('rotation 90° swaps the footprint and keeps the box inside the booth', () => {
  const s = buildScene3D({ ...BASE, items: [item({ id: 'r', x: 12, y: 11, rotation: 90 })] }, FIX, COLOURS)
  const b = s.boxes[0]
  near(b.w, 1.0)
  near(b.d, 1.5)
  assert.ok(b.x + b.w / 2 <= 3.5 + 1e-9 && b.z + b.d / 2 <= 3.5 + 1e-9, 'box must stay inside the booth')
})

test('no fixture leaves the booth floor; SKUs come through with their photo URLs', () => {
  const s = buildScene3D({ ...BASE, items: [item({ id: 'a', x: 0, y: 0, product_ids: ['c1', 'gone'] }), item({ id: 'b', fixture_id: 'table', x: 6, y: 10 })] }, FIX, COLOURS)
  for (const b of s.boxes) {
    assert.ok(Math.abs(b.x) + b.w / 2 <= 3.5 + 1e-9, 'x inside')
    assert.ok(Math.abs(b.z) + b.d / 2 <= 3.5 + 1e-9, 'z inside')
  }
  assert.deepEqual(s.boxes[0].skus.map((c) => c.sku), ['A6'], 'removed colour is dropped')
  assert.equal(s.boxes[1].photoKind, 'top')
  assert.equal(s.boxes[1].heightIsDefault, false)
  near(s.boxes[1].h, 0.8)
})

test('front is the bottom edge of the plan when there is no entrance', () => {
  const s = buildScene3D(BASE, FIX, COLOURS)
  assert.equal(s.front, 'south')
  assert.equal(s.entrance, null)
  assert.ok(s.cameras.front.position[2] > 0, 'front camera sits beyond the south edge')
})

test('a labelled entrance sets the front to its nearest edge', () => {
  // Entrance along the west wall, middle height.
  const west = buildScene3D({ ...BASE, zones: [{ id: 'z', label: 'Entrance', x: 0, y: 6, w: 1, h: 2 }] }, FIX, COLOURS)
  assert.equal(west.front, 'west')
  assert.ok(west.cameras.front.position[0] < 0, 'front camera beyond the west edge')
  assert.ok(west.zones[0].entrance)
  // Entrance along the top (back) wall.
  const north = buildScene3D({ ...BASE, zones: [{ id: 'z', label: 'Main ENTRANCE', x: 4, y: 0, w: 3, h: 1 }] }, FIX, COLOURS)
  assert.equal(north.front, 'north')
  assert.ok(north.zones[0].entrance)
})

test('a non-entrance zone is a zone, not the entrance', () => {
  const s = buildScene3D({ ...BASE, zones: [{ id: 'z', label: 'Sign-up desk', x: 0, y: 0, w: 4, h: 2 }] }, FIX, COLOURS)
  assert.equal(s.entrance, null)
  assert.equal(s.zones[0].entrance, false)
  near(s.zones[0].w, 2)
})

test('top camera looks down from above the booth', () => {
  const s = buildScene3D(BASE, FIX, COLOURS)
  assert.ok(s.cameras.top.position[1] > 3.5, 'above the floor')
  assert.deepEqual(s.cameras.top.target, [0, 0, 0])
})

console.log(failures === 0 ? '\nAll 3D scene tests passed.' : `\n${failures} test(s) failed.`)
if (failures > 0) process.exit(1)
