// Per-rack hook type. Run: npx tsx scripts/test-layout-hook-type.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { itemHooks, layoutHooks, pairsPerHook, DEFAULT_HOOK_PAIRS } from '../lib/layout/hooks'
import { setRackHookType } from '../lib/layout/rack-panel'
import type { PlacedFixture } from '../lib/layout/types'

const P = DEFAULT_HOOK_PAIRS
// Medium: 8 for ankle, 6 for crew, half and others. Short: 5 for every type.
assert.equal(pairsPerHook('medium', 'ankle', P), 8)
assert.equal(pairsPerHook('medium', 'crew', P), 6)
assert.equal(pairsPerHook('medium', 'half', P), 6)
assert.equal(pairsPerHook('medium', 'kids', P), 6)
for (const t of ['ankle', 'crew', 'half', 'kids']) assert.equal(pairsPerHook('short', t, P), 5)

// A rack with nothing saved uses the layout's stored type; a saved rack type wins.
const layout = layoutHooks({ hooks_per_board: 6, hook_type: 'medium' })
assert.equal(layout.type, 'medium')
assert.equal(itemHooks({ hooks_per_board: null, hook_type: null }, layout).type, 'medium')
assert.equal(itemHooks({ hooks_per_board: null, hook_type: 'short' }, layout).type, 'short')
const shortLayout = layoutHooks({ hooks_per_board: 6, hook_type: 'short' })
assert.equal(itemHooks({ hooks_per_board: null, hook_type: null }, shortLayout).type, 'short')
assert.equal(itemHooks({ hooks_per_board: null, hook_type: 'medium' }, shortLayout).type, 'medium')

// The setter changes only the rack's own hook type; hooks and panels are kept.
const rack = { id: 'r1', fixture_id: 'f', x: 0, y: 0, rotation: 0, types: [], product_ids: ['a'], auto_pairs: false, pairs: {}, patches: false, hooks_per_board: 7, hook_type: null, colour_mode: 'manual', hooks: { a: 3 } } as unknown as PlacedFixture
const short = setRackHookType(rack, 'short')
assert.equal(short.hook_type, 'short')
assert.deepEqual(short.hooks, { a: 3 })
assert.equal(short.hooks_per_board, 7)
assert.equal(setRackHookType(short, 'medium').hook_type, 'medium')

// Pairs for a rack: its hooks × pairs per hook for its own type (a: 3 hooks, ankle).
assert.equal(3 * pairsPerHook(itemHooks(rack, layout).type, 'ankle', P), 24)
assert.equal(3 * pairsPerHook(itemHooks(short, layout).type, 'ankle', P), 15)

// The layout-wide Hook type select is gone from the builder.
const src = readFileSync(new URL('../components/layout/LayoutBuilder.tsx', import.meta.url), 'utf8')
assert.ok(!src.includes('<SelectField label="Hook type"'), 'layout-wide Hook type select removed')
assert.ok(src.includes('aria-label="Hook type"'), 'per-rack Hook type control present')

console.log('✓ per-rack hook type tests passed')
