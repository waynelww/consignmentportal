// Tests for hooks per colour on pegboard racks (lib/layout/rack-hooks.ts, hooks.ts, outputs.ts, diff.ts):
// pairs per hook by type, the rack and board limits, the even split with leftovers, old-layout
// conversion, Outputs totals, and the change log lines.
// Run: npx tsx scripts/test-layout-hooks.ts
import assert from 'node:assert/strict'
import { DEFAULT_HOOK_PAIRS, layoutHooks, pairsPerHook, type HookPairs } from '../lib/layout/hooks'
import {
  autoSplitHooks,
  fitHooks,
  hookUsage,
  materialiseHooks,
  maxHooksFor,
  pegboardPanels,
  rackHooks,
  seatsOf,
  startingHooks,
  type HookSeat,
  type RackLimits,
} from '../lib/layout/rack-hooks'
import { buildOutputs, hookedPairsFor, planPairsFor, type OutputProduct } from '../lib/layout/outputs'
import { diffLayout } from '../lib/layout/diff'
import { parseLayoutContent } from '../lib/layout/validate'
import type { FixtureDef, LayoutContent, PlacedFixture } from '../lib/layout/types'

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

// Full-height rack: four pegboards, six hooks each = 24 hooks.
const RACK = fixture({ id: 'rack', name: 'Regular rack', height: 2, style: 'pegboard', recipe: [{ part_id: 'pb', qty: 4, role: 'pegboard' }] })
// Short rack: three pegboards.
const SHORT = fixture({ id: 'short', name: 'Short regular rack', height: 1, style: 'pegboard', recipe: [{ part_id: 'pb', qty: 3, role: 'pegboard' }] })
// A table: no pegboard, typed pairs as before.
const TABLE = fixture({ id: 'table', name: 'Table', display_capacity: 24, style: 'counter', recipe: [] })

const CATEGORY: Record<string, string> = { a: 'crew', b: 'ankle', k: 'kids', h: 'half', n: 'no_show', m: 'muslimah', d: 'design' }
const categoryOf = (pid: string) => CATEGORY[pid] ?? 'other'
const LABEL: Record<string, string> = { a: 'A-BLK Crew Black', b: 'B-AQ Ankle Aqua', k: 'K-AB Kids Aqua Blue', h: 'H-GR Half Grey', n: 'N-BK No Show Black', m: 'M-RD Muslimah Red', d: 'D-GD Design Gold' }
const PRODUCTS: OutputProduct[] = Object.keys(CATEGORY).map((id) => ({ id, sku: id.toUpperCase(), name: LABEL[id] ?? id, image_url: null, category: categoryOf(id) }))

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
const item = (over: Partial<PlacedFixture>): PlacedFixture => ({
  id: 'r1', fixture_id: 'rack', x: 0, y: 0, rotation: 0, panels: 4, types: [], product_ids: [], patches: false, ...over,
})

const layoutMedium = { perBoard: 6 as const, type: 'medium' as const }
const layoutShort = { perBoard: 6 as const, type: 'short' as const }
const PAIRS: HookPairs = DEFAULT_HOOK_PAIRS

const seats = (ids: string[], boards: Record<string, number> = {}): HookSeat[] => ids.map((id) => ({ id, board: boards[id] ?? null, hooks: 0 }))
const LIMITS: RackLimits = { panels: 4, perBoard: 6 }

// ── Pairs per hook, by type and hook ─────────────────────────────────────────
test('pairs per hook: medium ankle 8, crew and half 6, other types on a medium hook use 6', () => {
  assert.equal(pairsPerHook('medium', 'ankle', PAIRS), 8)
  assert.equal(pairsPerHook('medium', 'crew', PAIRS), 6)
  assert.equal(pairsPerHook('medium', 'half', PAIRS), 6)
  assert.equal(pairsPerHook('medium', 'kids', PAIRS), 6)
  assert.equal(pairsPerHook('medium', 'no_show', PAIRS), 6)
  assert.equal(pairsPerHook('medium', 'muslimah', PAIRS), 6)
  assert.equal(pairsPerHook('medium', 'design', PAIRS), 6)
})

test('pairs per hook: a short hook holds 5 for every type', () => {
  for (const t of ['ankle', 'crew', 'half', 'kids', 'no_show', 'muslimah', 'design']) assert.equal(pairsPerHook('short', t, PAIRS), 5, t)
})

test('pairs per hook follow the saved settings', () => {
  const custom: HookPairs = { medium_crew_half: 7, medium_ankle: 9, short: 4 }
  assert.equal(pairsPerHook('medium', 'ankle', custom), 9)
  assert.equal(pairsPerHook('medium', 'crew', custom), 7)
  assert.equal(pairsPerHook('short', 'crew', custom), 4)
})

test('pairs = hooks × pairs per hook, by colour type (medium and short)', () => {
  const r = item({ product_ids: ['b', 'a'], hooks: { b: 5, a: 2 } })
  assert.deepEqual(hookedPairsFor(r, RACK, layoutMedium, PAIRS, categoryOf), { b: 40, a: 12 })
  assert.deepEqual(hookedPairsFor(r, RACK, layoutShort, PAIRS, categoryOf), { b: 25, a: 10 })
})

test('a per-rack hook type override changes the pairs of that rack only', () => {
  const r = item({ product_ids: ['b'], hooks: { b: 5 }, hook_type: 'short' })
  assert.deepEqual(hookedPairsFor(r, RACK, layoutMedium, PAIRS, categoryOf), { b: 25 })
})

// ── Rack limit and board limit ───────────────────────────────────────────────
test('rack limit: hooks given out never exceed the rack (20 + 10 asked on 24 → 20 + 4)', () => {
  assert.deepEqual(fitHooks([{ id: 'a', board: null, hooks: 20 }, { id: 'b', board: null, hooks: 10 }], LIMITS), { a: 20, b: 4 })
})

test('board limit: a colour pinned to a board gets no more than the board holds', () => {
  const out = fitHooks([{ id: 'a', board: 2, hooks: 7 }, { id: 'b', board: 2, hooks: 3 }], LIMITS)
  assert.deepEqual(out, { a: 6, b: 0 })
})

test('board limit: pinned colours are served before Any-board colours, so Any-board colours get the rest', () => {
  const out = fitHooks([{ id: 'x', board: null, hooks: 20 }, { id: 'a', board: 1, hooks: 6 }], LIMITS)
  assert.deepEqual(out, { x: 18, a: 6 })
})

test('max hooks for a colour: rack full gives the reason, with the colour\'s own hooks counted as free', () => {
  const sv = seats(['a', 'b', 'c', 'd'])
  const held = { a: 5, b: 5, c: 7, d: 7 } // 24 of 24
  assert.deepEqual(maxHooksFor(sv, 'a', held, LIMITS), { max: 5, reason: 'No free hooks: 24 / 24 used on this rack' })
})

test('max hooks for a colour: a free hook on the rack is allowed, no reason', () => {
  const sv = seats(['a', 'b'])
  assert.deepEqual(maxHooksFor(sv, 'a', { a: 3, b: 5 }, LIMITS), { max: 19, reason: null })
})

test('max hooks for a pinned colour: its board is full, with the reason', () => {
  const sv = seats(['a', 'b', 'c'], { a: 2, b: 2 })
  const held = { a: 3, b: 3, c: 0 }
  const r = maxHooksFor(sv, 'a', held, LIMITS)
  assert.equal(r.max, 3)
  assert.equal(r.reason, 'Board 2 is full: 6 / 6 hooks')
})

test('hook usage: total on the rack and on each pinned board', () => {
  const sv = seats(['a', 'b', 'c'], { a: 2, b: 2 })
  const u = hookUsage(sv, { a: 3, b: 2, c: 4 }, LIMITS)
  assert.equal(u.used, 9)
  assert.equal(u.total, 24)
  assert.equal(u.byBoard.get(2), 5)
})

test('adding a colour takes one free hook, or none with the rack full', () => {
  assert.equal(startingHooks(seats(['a']), { a: 23 }, LIMITS), 1)
  assert.equal(startingHooks(seats(['a']), { a: 24 }, LIMITS), 0)
})

// ── Automatic split ─────────────────────────────────────────────────────────
test('automatic split: 24 hooks over 5 colours → 5, 5, 5, 5, 4 (leftover to the first colours)', () => {
  const out = autoSplitHooks(seats(['a', 'b', 'c', 'd', 'e']), LIMITS)
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((id) => out[id]), [5, 5, 5, 5, 4])
})

test('automatic split: 3 colours on a 7-hook rack → 10, 9, 9, whole hooks only', () => {
  const out = autoSplitHooks(seats(['a', 'b', 'c']), { panels: 4, perBoard: 7 })
  assert.deepEqual(['a', 'b', 'c'].map((id) => out[id]), [10, 9, 9])
  assert.equal(Object.values(out).reduce((s, n) => s + n, 0), 28)
})

test('automatic split with a board limit: the pinned colour is capped and the Any-board colour takes the rest', () => {
  const out = autoSplitHooks(seats(['a', 'b'], { a: 1 }), LIMITS)
  assert.deepEqual(out, { a: 6, b: 18 })
})

test('automatic split with no colours is empty', () => {
  assert.deepEqual(autoSplitHooks([], LIMITS), {})
})

// ── Old layouts: pairs converted to hooks on read ────────────────────────────
test('typed pairs convert to hooks = ceil(pairs ÷ pairs per hook): 20 ankle pairs → 3 hooks, 13 crew pairs → 3 hooks', () => {
  const r = rackHooks(item({ product_ids: ['b', 'a'], pairs: { b: 20, a: 13 }, auto_pairs: false }), RACK, layoutMedium, PAIRS, categoryOf)
  assert.deepEqual(r.hooks, { b: 3, a: 3 })
  assert.equal(r.legacy, true)
  assert.equal(r.typed, true)
})

test('typed pairs on a short hook use 5 per hook', () => {
  const r = rackHooks(item({ product_ids: ['a'], pairs: { a: 20 }, auto_pairs: false, hook_type: 'short' }), RACK, layoutMedium, PAIRS, categoryOf)
  assert.deepEqual(r.hooks, { a: 4 })
})

test('typed pairs too many for the rack are capped to what fits (100 + 100 crew pairs on 24 hooks → 17 + 7)', () => {
  const r = rackHooks(item({ product_ids: ['a', 'h'], pairs: { a: 100, h: 100 }, auto_pairs: false }), RACK, layoutMedium, PAIRS, categoryOf)
  assert.deepEqual(r.hooks, { a: 17, h: 7 })
})

test('typed pairs pinned to a board are capped by that board', () => {
  const r = rackHooks(item({ product_ids: ['a'], pairs: { a: 100 }, auto_pairs: false, boards: { a: 1 } }), RACK, layoutMedium, PAIRS, categoryOf)
  assert.deepEqual(r.hooks, { a: 6 })
})

test('an older automatic split converts to the same hooks it showed (24 hooks, 2 colours → 12 each), not flagged as typed', () => {
  const r = rackHooks(item({ product_ids: ['a', 'b'], auto_pairs: true }), RACK, layoutMedium, PAIRS, categoryOf)
  assert.deepEqual(r.hooks, { a: 12, b: 12 })
  assert.equal(r.legacy, true)
  assert.equal(r.typed, false)
})

test('a layout already saved with hooks is read as it is (no conversion)', () => {
  const r = rackHooks(item({ product_ids: ['a', 'b'], hooks: { a: 2, b: 9 } }), RACK, layoutMedium, PAIRS, categoryOf)
  assert.deepEqual(r.hooks, { a: 2, b: 9 })
  assert.equal(r.legacy, false)
})

test('materialise: only pegboard racks without hooks change; typed ones are listed for the note; tables keep their pairs', () => {
  const defs = new Map([RACK, TABLE].map((d) => [d.id, d]))
  const content: LayoutContent = {
    ...BASE,
    items: [
      item({ id: 'typed', product_ids: ['b'], pairs: { b: 16 }, auto_pairs: false }),
      item({ id: 'auto', product_ids: ['a'], auto_pairs: true, pairs: {} }),
      item({ id: 'done', product_ids: ['a'], hooks: { a: 4 } }),
      item({ id: 'tbl', fixture_id: 'table', product_ids: ['a'], pairs: { a: 9 }, auto_pairs: false }),
    ],
  }
  const out = materialiseHooks(content, defs, PAIRS, categoryOf)
  assert.deepEqual(out.typed, ['typed'])
  const byId = new Map(out.content.items.map((i) => [i.id, i]))
  assert.deepEqual(byId.get('typed')?.hooks, { b: 2 }) // ceil(16 ÷ 8)
  assert.equal(byId.get('typed')?.pairs, undefined)
  assert.equal(byId.get('typed')?.auto_pairs, undefined)
  assert.deepEqual(byId.get('auto')?.hooks, { a: 24 })
  assert.deepEqual(byId.get('done')?.hooks, { a: 4 })
  assert.deepEqual(byId.get('tbl')?.pairs, { a: 9 }) // untouched
  assert.equal(byId.get('tbl')?.hooks, undefined)
})

test('converted layouts still pass the save check', () => {
  const r = parseLayoutContent({ ...BASE, items: [item({ product_ids: ['b'], hooks: { b: 3 } })] })
  assert.equal(r.ok, true)
})

// ── Outputs follow the hooks ─────────────────────────────────────────────────
test('Outputs: display pairs = hooks × pairs per hook, summed over racks; backup is added on top, not here', () => {
  const content: LayoutContent = {
    ...BASE,
    items: [
      item({ id: 'r1', product_ids: ['b', 'a'], hooks: { b: 5, a: 2 } }),
      item({ id: 'r2', product_ids: ['b'], hooks: { b: 1 } }),
    ],
  }
  const out = buildOutputs({ content, fixtures: [RACK], products: PRODUCTS, history: { events: [] }, eventDays: 2, eventSize: 'medium' })
  const row = (pid: string) => out.stock.flatMap((g) => g.rows).find((r) => r.product_id === pid)!
  assert.equal(row('b').display, 48) // 5 + 1 hooks × 8
  assert.equal(row('a').display, 12) // 2 hooks × 6
  assert.equal(out.totals.display, 60)
  // No history: no estimated backup; totals are rounded up to whole tens for packing.
  assert.ok(out.stock.flatMap((g) => g.rows).every((r) => r.backup_estimate === 0))
  assert.equal(row('b').total, 50) // 48 → 50
  assert.equal(row('a').total, 20) // 12 → 20
  assert.equal(out.totals.total, 70)
})

test('Outputs: the rack line says hooks given out and the pairs they hold', () => {
  const content: LayoutContent = { ...BASE, items: [item({ product_ids: ['b', 'a'], hooks: { b: 5, a: 2 } })] }
  const out = buildOutputs({ content, fixtures: [RACK], products: PRODUCTS, history: { events: [] }, eventDays: 2, eventSize: 'medium' })
  const row = out.fixtures.find((f) => f.fixture_id === 'rack')!
  assert.equal(row.hooks, 24)
  assert.equal(row.hooks_used, 7)
  assert.equal(row.capacity, 52)
  assert.equal(row.maths, 'Regular rack: 4 panels × 6 hooks = 24 hooks, 7 given out → 52 pairs')
})

test('Outputs: an older typed layout gives the same stock as its saved hooks', () => {
  const older: LayoutContent = { ...BASE, items: [item({ product_ids: ['b', 'a'], pairs: { b: 40, a: 12 }, auto_pairs: false })] }
  const newer: LayoutContent = { ...BASE, items: [item({ product_ids: ['b', 'a'], hooks: { b: 5, a: 2 } })] }
  const o1 = buildOutputs({ content: older, fixtures: [RACK], products: PRODUCTS, history: { events: [] }, eventDays: 2, eventSize: 'medium' })
  const o2 = buildOutputs({ content: newer, fixtures: [RACK], products: PRODUCTS, history: { events: [] }, eventDays: 2, eventSize: 'medium' })
  assert.deepEqual(o1.stock, o2.stock)
  assert.deepEqual(o1.totals, o2.totals)
})

test('Outputs: a box keeps its typed pairs and a rack without a pegboard recipe keeps its display capacity', () => {
  const noRecipe = fixture({ id: 'plain', name: 'Plain stand', style: 'pegboard', display_capacity: 48 })
  const box = fixture({ id: 'box', name: 'Box', style: 'box', display_capacity: 24 })
  const content: LayoutContent = {
    ...BASE,
    items: [
      item({ id: 't', fixture_id: 'box', product_ids: ['a'], pairs: { a: 9 }, auto_pairs: false }),
      item({ id: 'p', fixture_id: 'plain', product_ids: ['b', 'h'], auto_pairs: true }),
    ],
  }
  const out = buildOutputs({ content, fixtures: [box, noRecipe], products: PRODUCTS, history: { events: [] }, eventDays: 1, eventSize: 'medium' })
  const row = (pid: string) => out.stock.flatMap((g) => g.rows).find((r) => r.product_id === pid)!
  assert.equal(row('a').display, 9)
  assert.equal(row('b').display, 24)
  assert.equal(row('h').display, 24)
})

test('planPairsFor: a rack with a recipe is counted in hooks even with no saved flag', () => {
  const r = item({ product_ids: ['b'], hooks: { b: 2 } })
  assert.deepEqual(planPairsFor(r, RACK, layoutMedium, PAIRS, categoryOf), { b: 16 })
  assert.equal(pegboardPanels(RACK), 4)
  assert.equal(pegboardPanels(TABLE), 0)
})

test('seats: colours in order, with a board only when it exists on the rack', () => {
  const sv = seatsOf(item({ product_ids: ['a', 'b'], boards: { a: 2, b: 9 } }), 4)
  assert.deepEqual(sv.map((s) => [s.id, s.board]), [['a', 2], ['b', null]])
})

// ── Change log ───────────────────────────────────────────────────────────────
const names = {
  fixtureName: (id: string) => (id === 'rack' ? 'Regular rack' : id),
  colourLabel: (id: string) => LABEL[id] ?? id,
  pairsPerHook: (pid: string) => pairsPerHook(layoutHooks(BASE).type, categoryOf(pid), PAIRS),
}

test('change log: a hook change says hooks and pairs, with the copy number', () => {
  const before: LayoutContent = { ...BASE, items: [item({ id: 'r1', product_ids: ['k'], hooks: { k: 3 } })] }
  const after: LayoutContent = { ...BASE, items: [item({ id: 'r1', product_ids: ['k'], hooks: { k: 5 } })] }
  assert.deepEqual(diffLayout(before, after, names), ['Regular rack 1: K-AB Kids Aqua Blue 3 → 5 hooks (30 pairs)'])
})

test('change log: the second copy of a rack is "Regular rack 2"', () => {
  const before: LayoutContent = { ...BASE, items: [item({ id: 'r1', x: 0, product_ids: ['a'], hooks: { a: 1 } }), item({ id: 'r2', x: 4, product_ids: ['a'], hooks: { a: 1 } })] }
  const after: LayoutContent = { ...BASE, items: [item({ id: 'r1', x: 0, product_ids: ['a'], hooks: { a: 1 } }), item({ id: 'r2', x: 4, product_ids: ['a'], hooks: { a: 2 } })] }
  assert.deepEqual(diffLayout(before, after, names), ['Regular rack 2: A-BLK Crew Black 1 → 2 hooks (12 pairs)'])
})

test('converting an older layout is not a change: both sides converted, no line', () => {
  const defs = new Map([[RACK.id, RACK]])
  const older: LayoutContent = { ...BASE, items: [item({ product_ids: ['k'], pairs: { k: 18 }, auto_pairs: false })] }
  const saved = materialiseHooks(older, defs, PAIRS, categoryOf).content
  const draft = materialiseHooks(older, defs, PAIRS, categoryOf).content
  assert.deepEqual(diffLayout(saved, draft, names), [])
})

test('change log: converting and then changing a number says only the change', () => {
  const defs = new Map([[RACK.id, RACK]])
  const older: LayoutContent = { ...BASE, items: [item({ product_ids: ['k'], pairs: { k: 18 }, auto_pairs: false })] }
  const prev = materialiseHooks(older, defs, PAIRS, categoryOf).content
  const next: LayoutContent = { ...BASE, items: [item({ product_ids: ['k'], hooks: { k: 5 } })] }
  assert.deepEqual(diffLayout(prev, next, names), ['Regular rack 1: K-AB Kids Aqua Blue 3 → 5 hooks (30 pairs)'])
})

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`)
  process.exit(1)
}
console.log('\nAll layout hook tests passed.')
