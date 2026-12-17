// Tests for the rack inspector's maths (lib/layout/rack-panel.ts) and what it must leave alone:
// − / + limits, boards, removing a colour, the Auto → Manual switch, Back to auto, and older
// layouts (boards, overrides, patches) that must load and save unchanged.
// Run: npx tsx scripts/test-rack-panel.ts
import assert from 'node:assert/strict'
import { DEFAULT_HOOK_PAIRS, layoutHooks } from '../lib/layout/hooks'
import { colourModeOf, enforceManualSwitch, withManualSwitch } from '../lib/layout/colour-mode'
import { materialiseHooks, rackHooks } from '../lib/layout/rack-hooks'
import { colourName, rackSummary, stepRackHooks, toggleRackColour, withRackHooks } from '../lib/layout/rack-panel'
import type { FixtureDef, LayoutContent, PlacedFixture } from '../lib/layout/types'

let failures = 0
function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (e) {
    failures++
    console.log(`FAIL  ${name}`)
    console.log(`      ${(e as Error).message}`)
  }
}

// A pegboard rack with 4 panels: 4 × 6 hooks = 24 hooks.
const RACK: FixtureDef = {
  id: 'fx-rack', name: 'Regular rack', width: 2, depth: 0.6, unit: 'm', height: null, style: 'pegboard',
  recipe: [{ part_id: 'peg', qty: 4, role: 'pegboard' }],
  quantity_owned: 2, display_capacity: 0, color: null, photo_url: null, notes: null, active: true, accessories: [],
}
const LAYOUT = layoutHooks({})
const CAT: Record<string, string> = { A: 'ankle', B: 'crew', C: 'half', D: 'crew' }
const categoryOf = (pid: string) => CAT[pid] ?? 'other'

// The rack is set to 4 stock panels (24 hooks at 6); with nothing stored it would run the default 3.
function rack(over: Partial<PlacedFixture> = {}): PlacedFixture {
  return {
    id: 'r1', fixture_id: 'fx-rack', x: 0, y: 0, rotation: 0, panels: 4, types: ['ankle', 'crew'], product_ids: ['A', 'B'],
    patches: false, colour_mode: 'auto', hooks: { A: 0, B: 0 }, ...over,
  }
}
const step = (it: PlacedFixture, pid: string, d: 1 | -1) => stepRackHooks(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf, pid, d)
const hooksOf = (it: PlacedFixture) => rackHooks(it, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).hooks
const sum = (h: Record<string, number>) => Object.values(h).reduce((s, n) => s + n, 0)

test('− and + stop at 0 and at the rack total (24 hooks)', () => {
  let it = rack()
  for (let i = 0; i < 40; i++) it = step(it, 'A', 1)
  assert.equal(hooksOf(it).A, 24, 'A takes the whole rack and no more')
  assert.equal(sum(hooksOf(it)), 24)
  for (let i = 0; i < 40; i++) it = step(it, 'A', -1)
  assert.equal(hooksOf(it).A, 0)
  it = step(it, 'A', -1)
  assert.equal(hooksOf(it).A, 0, '− never goes below 0')
})

test('+ on a second colour stops when the rack is full', () => {
  let it = rack({ hooks: { A: 18, B: 0 } })
  for (let i = 0; i < 20; i++) it = step(it, 'B', 1)
  assert.equal(hooksOf(it).B, 6, 'only 6 hooks are left on the rack')
  assert.equal(sum(hooksOf(it)), 24)
  it = step(it, 'B', 1)
  assert.equal(hooksOf(it).B, 6, 'still 6 after another +')
})

test('+ never goes past a colour\'s board (6 hooks per board)', () => {
  let it = rack({ boards: { B: 1 } })
  for (let i = 0; i < 20; i++) it = step(it, 'B', 1)
  assert.equal(hooksOf(it).B, 6, 'board 1 holds 6 hooks')
  assert.equal(hooksOf(it).A ?? 0, 0)
})

test('a colour not on the rack is not changed by − or +', () => {
  const it = rack({ hooks: { A: 3, B: 2 } })
  assert.equal(step(it, 'Z', 1), it)
  assert.equal(step(it, 'Z', -1), it)
})

test('the header line: hooks used / hooks on the rack, and pairs on display', () => {
  // A (ankle) 18 hooks × 8 pairs + B (crew) 6 hooks × 6 pairs = 144 + 36 = 180 pairs.
  const s = rackSummary(rack({ hooks: { A: 18, B: 6 } }), RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.deepEqual(s, { used: 24, total: 24, pairs: 180 })
})

test('removing a colour frees its hooks for the others', () => {
  const full = rack({ hooks: { A: 18, B: 6 }, boards: { B: 2 } })
  const removed = toggleRackColour(full, 'B', RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.deepEqual(removed.product_ids, ['A'])
  assert.equal(removed.hooks?.B, undefined, 'B has no hooks left')
  assert.equal(removed.boards?.B, undefined, 'B\'s board pin is dropped with it')
  assert.equal(rackSummary(removed, RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf).used, 18)
  // The 6 freed hooks can be given to another colour.
  const added = toggleRackColour(removed, 'C', RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(added.hooks?.C, 1, 'a new colour starts with one free hook')
  let it = added
  for (let i = 0; i < 20; i++) it = step(it, 'C', 1)
  assert.equal(hooksOf(it).C, 6, 'C can now use all the freed hooks (6 more after the first)')
})

test('a new colour on a full rack starts with 0 hooks', () => {
  const full = rack({ hooks: { A: 18, B: 6 } })
  const added = toggleRackColour(full, 'D', RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf)
  assert.equal(added.hooks?.D, 0)
  assert.equal(sum(hooksOf(added)), 24)
})

test('a hand change makes an Auto rack Manual (− / + and removing a colour)', () => {
  const auto = rack({ hooks: { A: 18, B: 6 } })
  assert.equal(colourModeOf(auto), 'auto')
  const minus = withManualSwitch(auto, step(auto, 'A', -1))
  assert.equal(minus.colour_mode, 'manual')
  const plus = withManualSwitch(auto, rack({ hooks: { A: 17, B: 6 } }))
  assert.equal(plus.colour_mode, 'manual')
  const removed = withManualSwitch(auto, toggleRackColour(auto, 'B', RACK, LAYOUT, DEFAULT_HOOK_PAIRS, categoryOf))
  assert.equal(removed.colour_mode, 'manual')
})

test('a + that cannot add a hook (rack full) leaves an Auto rack Auto', () => {
  const auto = rack({ hooks: { A: 18, B: 6 } })
  const next = step(auto, 'A', 1)
  assert.equal(withManualSwitch(auto, next).colour_mode, 'auto')
})

test('Back to auto: a refilled Auto rack is kept Auto on save; a hand edit is still turned Manual', () => {
  const prevContent: LayoutContent = {
    booth: { width: 7, depth: 7, unit: 'm' }, cell: { size: 0.5, unit: 'm' }, backup_multiplier: 1, zones: [],
    items: [rack({ colour_mode: 'manual', hooks: { A: 2, B: 1 } })],
  }
  // Back to auto sets the mode; the server refill sends the new fill and marks the rack auto-filled.
  const refilled: LayoutContent = {
    ...prevContent,
    items: [{ ...prevContent.items[0], colour_mode: 'auto', hooks: { A: 12, B: 6 } }],
  }
  const kept = enforceManualSwitch(prevContent, refilled, new Set(['r1']))
  assert.equal(colourModeOf(kept.items[0]), 'auto', 'the auto fill keeps the rack Auto')
  // Without the auto fill, a change of colours on an Auto rack is Manual on save.
  const autoPrev: LayoutContent = { ...prevContent, items: [rack({ colour_mode: 'auto', hooks: { A: 18, B: 6 } })] }
  const handEdit: LayoutContent = { ...autoPrev, items: [{ ...autoPrev.items[0], hooks: { A: 17, B: 6 } }] }
  const guarded = enforceManualSwitch(autoPrev, handEdit, new Set())
  assert.equal(colourModeOf(guarded.items[0]), 'manual')
})

test('older layouts with boards, overrides and patches load unchanged', () => {
  // Saved before hooks: pairs typed by hand, a board pin, per-rack overrides and patches listed.
  const saved: PlacedFixture = {
    id: 'old', fixture_id: 'fx-rack', x: 1, y: 2, rotation: 90, types: ['ankle', 'crew'], product_ids: ['A', 'B'],
    auto_pairs: false, pairs: { A: 12, B: 6 }, boards: { A: 1 }, patches: true,
    hooks_per_board: 7, hook_type: 'short', bring_patch_machines: false,
  } as PlacedFixture
  const content: LayoutContent = {
    booth: { width: 7, depth: 7, unit: 'm' }, cell: { size: 0.5, unit: 'm' }, backup_multiplier: 1, zones: [],
    items: [saved],
  }
  const loaded = materialiseHooks(content, new Map([[RACK.id, RACK]]), DEFAULT_HOOK_PAIRS, categoryOf).content.items[0]
  assert.equal(loaded.patches, true, 'patches kept')
  assert.deepEqual(loaded.boards, { A: 1 }, 'board pin kept')
  assert.equal(loaded.hooks_per_board, 7, 'per-rack hooks per board kept')
  assert.equal(loaded.hook_type, 'short', 'per-rack hook type kept')
  assert.equal(loaded.bring_patch_machines, false, 'other fields kept')
  assert.equal(loaded.pairs, undefined, 'pairs are converted to hooks')
  assert.equal(loaded.hooks !== undefined, true)
  assert.equal(colourModeOf(loaded), 'manual', 'a rack with colours loads as Manual')
})

test('saving after the − / + or × leaves boards, overrides and patches as they were', () => {
  const it = rack({
    hooks: { A: 12, B: 6 }, boards: { A: 1 }, patches: true, hooks_per_board: 7, hook_type: 'short', bring_patch_machines: false,
  } as Partial<PlacedFixture>)
  const after = step(it, 'B', -1)
  assert.deepEqual(after.boards, { A: 1 })
  assert.equal(after.patches, true)
  assert.equal(after.hooks_per_board, 7)
  assert.equal(after.hook_type, 'short')
  assert.equal((after as PlacedFixture & { bring_patch_machines?: boolean }).bring_patch_machines, false)
  assert.deepEqual(after.types, it.types)
  assert.deepEqual(after.product_ids, it.product_ids)
  // The save writes the same JSON shape back (no undefined-only keys, no pairs).
  const roundTrip = JSON.parse(JSON.stringify(after)) as PlacedFixture
  assert.equal('pairs' in roundTrip, false)
  assert.equal('auto_pairs' in roundTrip, false)
})

test('withRackHooks drops the older pairs fields and keeps everything else', () => {
  const old = rack({ pairs: { A: 3 }, auto_pairs: true, hooks: undefined })
  const next = withRackHooks(old, { A: 2, B: 1 })
  assert.equal('pairs' in next, false)
  assert.equal('auto_pairs' in next, false)
  assert.deepEqual(next.hooks, { A: 2, B: 1 })
  assert.equal(next.patches, old.patches)
})

test('colour names drop the SKU prefix', () => {
  assert.equal(colourName({ name: 'Plain Series - Crew - Classic Black' }), 'Classic Black')
  assert.equal(colourName({ name: 'Solo' }), 'Solo')
  assert.equal(colourName(undefined), 'Removed colour')
})

if (failures > 0) {
  console.log(`\n${failures} test(s) failed.`)
  process.exit(1)
}
console.log('\nAll rack panel tests passed.')
