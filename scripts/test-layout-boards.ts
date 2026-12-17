// Tests for pegboard boards and the 3D hook placement (lib/layout/boards.ts, pegboard-view.ts):
// no colour repeats on the hooks, board placement and the board limit, old layouts load as Any
// board, boards never change the stock totals when the hooks fit, and the change log line for a
// board change. Hooks are counted per colour (rack-hooks.ts); see test-layout-hooks.ts for the rest.
// Run: npx tsx scripts/test-layout-boards.ts
import assert from 'node:assert/strict'
import {
  allocateHooks,
  boardCountFor,
  boardLabel,
  boardOf,
  pruneBoards,
  setBoard,
  type BoardColour,
} from '../lib/layout/boards'
import { buildPegRacks, type PegFixture, type PegRack } from '../lib/layout/pegboard-view'
import { buildScene3D, type ColourRef } from '../lib/layout/scene3d'
import { buildOutputs, type OutputProduct } from '../lib/layout/outputs'
import { diffLayout } from '../lib/layout/diff'
import { parseLayoutContent } from '../lib/layout/validate'
import type { FixtureDef, LayoutContent, PlacedFixture } from '../lib/layout/types'
import { materialiseHooks } from '../lib/layout/rack-hooks'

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

// ── Fixtures, colours and content ────────────────────────────────────────────
const fixture = (over: Partial<FixtureDef>): FixtureDef => ({
  id: 'f', name: 'Fixture', width: 1, depth: 0.6, unit: 'm', height: null, style: 'box', recipe: undefined,
  quantity_owned: 5, display_capacity: 0, color: '#111111', photo_url: null, notes: null, active: true,
  accessories: [], top_image_url: null, ...over,
})

// A full-height rack with four pegboards (recipe qty 4), 1 m wide, 2 m tall.
const RACK = fixture({ id: 'rack', name: 'Regular rack', height: 2, style: 'pegboard', recipe: [{ part_id: 'pb', qty: 4, role: 'pegboard' }] })

const COLOURS: ColourRef[] = [
  { id: 'a', sku: 'A-BLK', image_url: null, category: 'crew' },
  { id: 'b', sku: 'B-WHT', image_url: null, category: 'crew' },
  { id: 'k', sku: 'K-ANK', image_url: null, category: 'ankle' },
]

const BASE: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: { size: 0.5, unit: 'm' },
  backup_multiplier: 1,
  items: [],
  zones: [],
  hooks_per_board: 6,
  hook_type: 'medium',
  extras: [],
}

// Set to 4 stock panels (24 hooks at 6); with nothing stored a 4-panel recipe runs the default 3.
const rackItem = (over: Partial<PlacedFixture>): PlacedFixture => ({
  id: 'r1', fixture_id: 'rack', x: 0, y: 0, rotation: 0, panels: 4, types: ['crew'], product_ids: [], patches: false, ...over,
})

/** Builds the 3D racks for one content, the way the 3D view does. */
function racksFor(content: LayoutContent, fixtures: FixtureDef[] = [RACK], colours: ColourRef[] = COLOURS): PegRack[] {
  const model = buildScene3D(content, fixtures, colours)
  return buildPegRacks({
    content,
    fixtures: fixtures as PegFixture[],
    boxes: model.boxes,
    front: model.front,
    partNames: {},
    colours,
    hookPairs: { medium_crew_half: 6, medium_ankle: 8, short: 5 },
  })
}

const coloursOn = (skus: (ColourRef | null)[]) => {
  const out: Record<string, number> = {}
  for (const c of skus) if (c) out[c.id] = (out[c.id] ?? 0) + 1
  return out
}

// Hook indices for 4 boards × 6 hooks: board 1 (top) = 18–23, board 2 = 12–17, board 3 = 6–11, board 4 = 0–5.
const BOARD1 = [18, 19, 20, 21, 22, 23]

// ── Allocation: the hooks ─────────────────────────────────────────────────────
test('fewer colours than hooks: each colour only on its own hooks, the rest stay empty', () => {
  const colours: BoardColour[] = [
    { id: 'A', hooks: 1, perHook: 6, board: null },
    { id: 'B', hooks: 2, perHook: 6, board: null },
  ]
  const r = allocateHooks({ panels: 4, perBoard: 6, colours })
  assert.equal(r.hooks.length, 24)
  assert.deepEqual(coloursOn(r.hooks.map((id) => (id ? { id } as ColourRef : null))), { A: 1, B: 2 })
  // Any board starts at the top board, left to right.
  assert.equal(r.hooks[18], 'A')
  assert.equal(r.hooks[19], 'B')
  assert.equal(r.hooks[20], 'B')
  assert.equal(r.hooks.filter((h) => h === null).length, 21)
  assert.deepEqual(r.shown, { A: 6, B: 12 })
})

test('a pinned colour fills its board left to right, in its own hooks only', () => {
  const r = allocateHooks({ panels: 4, perBoard: 6, colours: [{ id: 'A', hooks: 3, perHook: 6, board: 2 }] })
  assert.deepEqual([12, 13, 14].map((i) => r.hooks[i]), ['A', 'A', 'A'])
  assert.equal(r.hooks.filter((h) => h === 'A').length, 3)
  assert.equal(r.shown.A, 18)
})

test('Any-board colours fill the space left after pinned colours, from the top board', () => {
  const r = allocateHooks({
    panels: 4,
    perBoard: 6,
    colours: [
      { id: 'A', hooks: 3, perHook: 6, board: 2 },
      { id: 'B', hooks: 4, perHook: 6, board: null },
    ],
  })
  assert.deepEqual(BOARD1.slice(0, 4).map((i) => r.hooks[i]), ['B', 'B', 'B', 'B'])
  assert.equal(r.hooks[22], null)
  assert.equal(r.hooks[12], 'A')
})

test('board limit: a pinned colour can never get more hooks than its board has (7 asked, 6 on a 6-hook board)', () => {
  const r = allocateHooks({ panels: 4, perBoard: 6, colours: [{ id: 'X', hooks: 7, perHook: 6, board: 1 }] })
  assert.equal(r.hooks.slice(18, 24).filter((h) => h === 'X').length, 6)
  assert.equal(r.shown.X, 36)
  assert.deepEqual(r.boards, [{ board: 1, hooks: 6 }])
  assert.equal(r.anyBoardUnseated, 0)
})

test('ankle on a medium hook holds 8 pairs: 6 hooks give 48 pairs and fill a 6-hook board', () => {
  const r = allocateHooks({ panels: 4, perBoard: 6, colours: [{ id: 'K', hooks: 6, perHook: 8, board: 3 }] })
  assert.equal(r.shown.K, 48)
  assert.equal(r.hooks.slice(6, 12).filter((h) => h === 'K').length, 6)
  assert.deepEqual(r.boards, [{ board: 3, hooks: 6 }])
})

test('a colour shows exactly its hooks × pairs per hook', () => {
  const r = allocateHooks({ panels: 4, perBoard: 6, colours: [{ id: 'C', hooks: 1, perHook: 6, board: null }] })
  assert.equal(r.shown.C, 6)
  assert.equal(r.hooks.filter((h) => h === 'C').length, 1)
})

test('Any-board hooks that find no free hook are counted, not drawn', () => {
  // 30 hooks asked for, 24 on the rack.
  const r = allocateHooks({ panels: 4, perBoard: 6, colours: [{ id: 'Z', hooks: 30, perHook: 6, board: null }] })
  assert.equal(r.shown.Z, 144)
  assert.equal(r.anyBoardUnseated, 6)
  assert.equal(r.hooks.filter((h) => h === 'Z').length, 24)
})

test('a board above the rack\'s panel count acts as Any board', () => {
  const r = allocateHooks({ panels: 4, perBoard: 6, colours: [{ id: 'D', hooks: 1, perHook: 6, board: 9 }] })
  assert.equal(r.hooks[18], 'D')
})

test('boards report lists only pinned boards, top board first', () => {
  const r = allocateHooks({
    panels: 4,
    perBoard: 6,
    colours: [
      { id: 'X', hooks: 1, perHook: 6, board: 3 },
      { id: 'Y', hooks: 1, perHook: 6, board: 1 },
      { id: 'Z', hooks: 1, perHook: 6, board: null },
    ],
  })
  assert.deepEqual(r.boards.map((b) => b.board), [1, 3])
})

// ── Helpers: picking, pruning, labels, counts ────────────────────────────────
test('boardOf: no map, out-of-range or zero means Any board; a valid number is the board', () => {
  const item = { boards: { a: 2, z: 9, n: 0 } }
  assert.equal(boardOf({}, 'a', 4), null)
  assert.equal(boardOf(item, 'a', 4), 2)
  assert.equal(boardOf(item, 'z', 4), null)
  assert.equal(boardOf(item, 'n', 4), null)
  assert.equal(boardOf(item, 'missing', 4), null)
})

test('setBoard and pruneBoards: Any board removes the entry; a removed colour drops its board', () => {
  assert.deepEqual(setBoard(undefined, 'a', 2), { a: 2 })
  assert.deepEqual(setBoard({ a: 2 }, 'a', null), {})
  assert.deepEqual(pruneBoards({ a: 2, b: 1 }, ['a']), { a: 2 })
  assert.equal(pruneBoards({ a: 2 }, []), undefined)
  assert.equal(pruneBoards(undefined, ['a']), undefined)
})

test('labels: Any board and Board n', () => {
  assert.equal(boardLabel(null), 'Any board')
  assert.equal(boardLabel(2), 'Board 2')
})

test('board count: 3 on a recipe of 4 or more panels (4th optional), else the recipe qty; 3 for a short rack', () => {
  assert.equal(boardCountFor(RACK, 0.5), 3)
  assert.equal(boardCountFor(fixture({ name: 'Short regular rack' }), 0.5), 3)
  assert.equal(boardCountFor(fixture({ height: 2, recipe: [{ part_id: 'pb', qty: 2, role: 'pegboard' }] }), 0.5), 2)
})

// ── 3D: each colour on its own hooks, no repeats ──────────────────────────────
test('3D: hooks per colour draw each colour on its own hooks, the rest empty', () => {
  const r = racksFor({ ...BASE, items: [rackItem({ product_ids: ['a', 'b'], hooks: { a: 1, b: 1 } })] })[0]
  assert.equal(r.hooks.length, 24)
  assert.deepEqual(coloursOn(r.hookSkus), { a: 1, b: 1 })
  assert.equal(r.hookSkus.filter((c) => c === null).length, 22)
  assert.deepEqual(r.skus.map((c) => c.id), ['a', 'b'])
})

test('3D: an older automatic split fills each hook once; each colour gets its share of hooks', () => {
  // 24 hooks ÷ 2 colours = 12 hooks each (converted on read from the automatic split).
  const r = racksFor({ ...BASE, items: [rackItem({ product_ids: ['a', 'b'], auto_pairs: true })] })[0]
  assert.deepEqual(coloursOn(r.hookSkus), { a: 12, b: 12 })
})

test('3D: a pinned colour sits on its board; Any-board colours fill the rest from the top', () => {
  const r = racksFor({
    ...BASE,
    items: [rackItem({ product_ids: ['a', 'b'], hooks: { a: 3, b: 1 }, boards: { a: 2 } })],
  })[0]
  assert.deepEqual([12, 13, 14].map((i) => r.hookSkus[i]?.id), ['a', 'a', 'a'])
  assert.equal(r.hookSkus[18]?.id, 'b')
  assert.equal(r.hookSkus[15], null)
})

test('3D: hooks over a board\'s limit are cut to the board (7 hooks per board)', () => {
  const r = racksFor({
    ...BASE,
    hooks_per_board: 7,
    items: [rackItem({ product_ids: ['a'], hooks: { a: 9 }, boards: { a: 1 } })],
  })[0]
  assert.equal(r.hooks.length, 28)
  assert.equal(r.hookSkus.filter((c) => c?.id === 'a').length, 7)
  assert.deepEqual(r.skus.map((c) => c.id), ['a'])
})

test('3D: a colour that is not on the Plan is never drawn', () => {
  const r = racksFor({ ...BASE, items: [rackItem({ product_ids: ['a', 'gone'], hooks: { a: 1, gone: 1 } })] })[0]
  assert.deepEqual(coloursOn(r.hookSkus), { a: 1 })
})

// ── Old layouts ───────────────────────────────────────────────────────────────
test('old layouts with no board choice load as Any board (3D, validation and change log)', () => {
  const old = { ...BASE, items: [rackItem({ product_ids: ['a'], pairs: { a: 18 }, auto_pairs: false })] }
  const r = racksFor(old)[0]
  assert.deepEqual([18, 19, 20].map((i) => r.hookSkus[i]?.id), ['a', 'a', 'a'])
  assert.equal(boardOf(old.items[0], 'a', 4), null)

  const parsed = parseLayoutContent(old)
  assert.equal(parsed.ok, true)

  // Saving a board choice is accepted; an invalid board is refused.
  assert.equal(parseLayoutContent({ ...BASE, items: [rackItem({ product_ids: ['a'], hooks: { a: 3 }, boards: { a: 2 } })] }).ok, true)
  assert.equal(parseLayoutContent({ ...BASE, items: [rackItem({ product_ids: ['a'], hooks: { a: 3 }, boards: { a: 0 } })] }).ok, false)

  // Old to old: no board lines. A colour going from Any board to Board 2 is one line.
  assert.deepEqual(diffLayout(old, old, { fixtureName: () => 'Regular rack', colourLabel: (id) => COLOURS.find((c) => c.id === id)?.sku ?? id }), [])
  const moved = { ...old, items: [rackItem({ product_ids: ['a'], pairs: { a: 18 }, auto_pairs: false, boards: { a: 2 } })] }
  assert.deepEqual(
    diffLayout(old, moved, { fixtureName: () => 'Regular rack', colourLabel: (id) => COLOURS.find((c) => c.id === id)?.sku ?? id }),
    ['Regular rack: A-BLK on Any board → Board 2'],
  )
})

test('boards never change the stock totals when the hooks fit the boards (Outputs add up the same)', () => {
  const products: OutputProduct[] = COLOURS.map((c) => ({ id: c.id, sku: c.sku, name: c.sku, image_url: null, category: c.category ?? 'other' }))
  const history = { events: [] }
  const plain = { ...BASE, items: [rackItem({ product_ids: ['a', 'b'], hooks: { a: 3, b: 3 } })] }
  const boarded = { ...BASE, items: [rackItem({ product_ids: ['a', 'b'], hooks: { a: 3, b: 3 }, boards: { a: 1, b: 3 } })] }
  const o1 = buildOutputs({ content: plain, fixtures: [RACK], products, history, eventDays: 2, eventSize: 'medium' })
  const o2 = buildOutputs({ content: boarded, fixtures: [RACK], products, history, eventDays: 2, eventSize: 'medium' })
  assert.deepEqual(o2.totals, o1.totals)
  assert.deepEqual(o2.stock, o1.stock)
})

// ── Camera: Fit frames the whole booth, inside the zoom limits ───────────────
test('Fit: the framing distance is inside the zoom limits and targets the booth centre', () => {
  const s = buildScene3D(BASE, [RACK], COLOURS)
  const size = Math.max(s.width, s.depth, s.maxHeight, 1)
  assert.ok(s.fit.distance >= size * 0.25, 'not closer than the minimum distance')
  assert.ok(s.fit.distance <= size * 4, 'not further than the maximum distance')
  assert.equal(s.fit.target.length, 3)
  assert.equal(s.fit.target[0], 0)
  assert.equal(s.fit.target[2], 0)
})

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`)
  process.exit(1)
}
console.log('\nAll layout board tests passed.')
