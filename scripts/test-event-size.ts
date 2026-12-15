// Unit tests for event size and the size-aware backup estimate.
// Covers: same-size history vs fallback, the multipliers, rounding up, the
// settings parsing, the history line, and that size changes backup only.
// Run: npx tsx scripts/test-event-size.ts
import assert from 'node:assert/strict'
import { estimateSizeRates, sizeChangeLine, sizeSettingsFromRows, DEFAULT_SIZE_SETTINGS, SIZE_SETTING_KEYS, type PastEvent, type SizeSettings } from '../lib/layout/event-size'
import { buildOutputs, type OutputProduct, type PosHistory } from '../lib/layout/outputs'
import type { FixtureDef, LayoutContent, PlacedFixture } from '../lib/layout/types'

const S = DEFAULT_SIZE_SETTINGS // small 0.4, medium 1, big 2.8, min same-size 2
const ev = (event_id: string, size: PastEvent['size'], days: number, pairs: Record<string, number>): PastEvent => ({ event_id, size, days, pairs })
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`)

// ── Defaults and the history line ──────────────────────────────────────────
assert.deepEqual(S.multipliers, { small: 0.4, medium: 1, big: 2.8 })
assert.equal(S.min_history_events, 2)
assert.equal(sizeChangeLine('medium', 'big'), 'Event size changed Medium → Big (backup recalculated)')
assert.equal(sizeChangeLine('big', 'small'), 'Event size changed Big → Small (backup recalculated)')

// ── Settings parsing: stored values win, bad values keep the default ───────
assert.deepEqual(sizeSettingsFromRows({}), S, 'no rows = code defaults')
const parsed = sizeSettingsFromRows({
  [SIZE_SETTING_KEYS.multipliers.small]: '0.5',
  [SIZE_SETTING_KEYS.multipliers.medium]: 1,
  [SIZE_SETTING_KEYS.multipliers.big]: '3.2',
  [SIZE_SETTING_KEYS.min_history_events]: '3',
})
assert.deepEqual(parsed, { multipliers: { small: 0.5, medium: 1, big: 3.2 }, min_history_events: 3 })
const bad = sizeSettingsFromRows({
  [SIZE_SETTING_KEYS.multipliers.small]: '0',
  [SIZE_SETTING_KEYS.multipliers.big]: 'abc',
  [SIZE_SETTING_KEYS.min_history_events]: '0',
})
assert.deepEqual(bad, S, 'zero, text and a minimum of 0 are not usable')

// ── Same-size history vs fallback ──────────────────────────────────────────
// Three Big events: 10 + 10 + 4 pairs over 2 + 2 + 1 days = 24 ÷ 5 = 4.8 per day.
// A Medium event with a lot of sales must be ignored for a Big target.
const bigThree: PastEvent[] = [
  ev('b1', 'big', 2, { a: 10 }),
  ev('b2', 'big', 2, { a: 10 }),
  ev('b3', 'big', 1, { a: 4 }),
  ev('m1', 'medium', 1, { a: 100 }),
]
const sameSize = estimateSizeRates(bigThree, 'big', S)
assert.equal(sameSize.method.kind, 'same_size')
assert.equal(sameSize.method.text, 'Based on 3 past Big events')
close(sameSize.rates.get('a')!, 4.8)

// Fallback: one Medium event (6 pairs, 2 days = 3 per day). Medium equivalent 3 ÷ 1.0,
// times Big 2.8 = 8.4 per day. Only one same-size event is below the minimum of 2.
const oneMedium: PastEvent[] = [ev('m1', 'medium', 2, { a: 6 })]
const fallback = estimateSizeRates(oneMedium, 'big', S)
assert.equal(fallback.method.kind, 'scaled')
assert.equal(fallback.method.text, 'Estimated from 1 Medium event × Big multiplier (2.8)')
close(fallback.rates.get('a')!, 8.4)

// The minimum is a boundary: two same-size events meet it, one does not.
const twoBig: PastEvent[] = [ev('b1', 'big', 1, { a: 5 }), ev('b2', 'big', 1, { a: 7 })]
assert.equal(estimateSizeRates(twoBig, 'big', S).method.kind, 'same_size')
assert.equal(estimateSizeRates(twoBig.slice(0, 1), 'big', S).method.kind, 'scaled')

// The fallback averages every past event, not just the first: Small 4 pairs over 1 day
// = 4 ÷ 0.4 = 10 medium-equivalent; Big 14 over 2 days = 7 ÷ 2.8 = 2.5. Mean 6.25.
const mixed: PastEvent[] = [ev('s1', 'small', 1, { a: 4 }), ev('b1', 'big', 2, { a: 14 })]
close(estimateSizeRates(mixed, 'medium', S).rates.get('a')!, 6.25)
close(estimateSizeRates(mixed, 'small', S).rates.get('a')!, 2.5) // 6.25 × 0.4
close(estimateSizeRates(mixed, 'big', S).rates.get('a')!, 17.5) // 6.25 × 2.8
assert.equal(estimateSizeRates(mixed, 'big', S).method.text, 'Estimated from 2 past events (1 Small, 1 Big) × Big multiplier (2.8)')

// A custom multiplier and minimum are used as stored.
const custom: SizeSettings = { multipliers: { small: 0.5, medium: 1, big: 3 }, min_history_events: 1 }
const oneBigCustom = estimateSizeRates([ev('b1', 'big', 1, { a: 6 })], 'big', custom)
assert.equal(oneBigCustom.method.kind, 'same_size', 'minimum of 1 lets one same-size event decide')
close(oneBigCustom.rates.get('a')!, 6)

// No past sales at all: no method and no rates.
const none = estimateSizeRates([ev('x', 'medium', 1, {})], 'big', S)
assert.equal(none.method.kind, 'none')
assert.equal(none.rates.size, 0)

// ── Outputs: backup uses the size, display never does, rounding up ──────────
const products: OutputProduct[] = [{ id: 'a', sku: 'A27', name: 'Plain Series - Ankle - Classic Black', image_url: null, category: 'ankle' }]
const fixtures: FixtureDef[] = [{
  id: 'f1', name: 'Wall', width: 1, depth: 0.1, unit: 'm', height: null, quantity_owned: 1, display_capacity: 0, color: null,
  photo_url: null, notes: null, active: true, accessories: [],
}]
const item = (over: Partial<PlacedFixture>): PlacedFixture => ({
  id: 'i1', fixture_id: 'f1', x: 0, y: 0, rotation: 0, types: [], product_ids: ['a'],
  auto_pairs: true, pairs: {}, patches: false, ...over,
})
const content: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: { size: 0.5, unit: 'm' },
  backup_multiplier: 1,
  items: [item({})],
  zones: [],
}
const run = (history: PosHistory, eventDays: number, eventSize: PastEvent['size'], multiplier = 1) =>
  buildOutputs({ content: { ...content, backup_multiplier: multiplier }, fixtures, products, history, eventDays, eventSize })

// One Medium event: 1 pair over 3 days (1/3 per day). Big target 2.8: rate 0.9333…
// × 1 event day = 0.9333 → rounded up to 1. Over 2 event days = 1.8667 → 2.
const oneMediumHistory: PosHistory = { events: [ev('m1', 'medium', 3, { a: 1 })] }
assert.equal(run(oneMediumHistory, 1, 'big').stock[0].rows[0].backup_estimate, 1)
assert.equal(run(oneMediumHistory, 2, 'big').stock[0].rows[0].backup_estimate, 2)

// Rounding up, not to nearest: 7 pairs over 2 days = 3.5 per day × 1 day = 3.5 → 4.
const sevenAt2 = run({ events: [ev('m1', 'medium', 2, { a: 7 })] }, 1, 'medium')
assert.equal(sevenAt2.stock[0].rows[0].backup_estimate, 4)

// Exact whole number is not pushed up: 4 pairs over 2 days × 2 event days = 4.
const exact = run({ events: [ev('m1', 'medium', 2, { a: 4 })] }, 2, 'medium')
assert.equal(exact.stock[0].rows[0].backup_estimate, 4)

// Size changes backup, never display. Same layout, Medium history only, target Small vs Big.
const small = run(oneMediumHistory, 3, 'small')
const big = run(oneMediumHistory, 3, 'big')
assert.equal(small.stock[0].rows[0].display, big.stock[0].rows[0].display)
assert.equal(small.stock[0].rows[0].backup_estimate, 1) // 1/3 × 0.4 × 3 = 0.4 → 1
assert.equal(big.stock[0].rows[0].backup_estimate, 3) // 1/3 × 2.8 × 3 = 2.8 → 3
assert.equal(big.formula.event_size, 'big')
assert.equal(big.formula.size_multiplier, 2.8)
assert.equal(big.formula.size_method.kind, 'scaled')

// Same-size history is used when it meets the minimum: two Big events, target Big.
const twoBigHistory: PosHistory = { events: [ev('b1', 'big', 1, { a: 2 }), ev('b2', 'big', 1, { a: 4 })] }
const sameOut = run(twoBigHistory, 1, 'big')
assert.equal(sameOut.stock[0].rows[0].backup_estimate, 3) // 6 pairs ÷ 2 days = 3 per day × 1 day
assert.equal(sameOut.formula.size_method.text, 'Based on 2 past Big events')

// Multiplier stays as before: backup multiplier 1.5 on top of the size.
assert.equal(run(oneMediumHistory, 3, 'big', 1.5).stock[0].rows[0].backup_estimate, 5) // 1/3 × 2.8 × 3 × 1.5 = 4.2 → 5

// A colour with no history uses the type average, scaled by the size too.
const twoColours: OutputProduct[] = [
  ...products,
  { id: 'b', sku: 'A18', name: 'Plain Series - Ankle - Grey Black', image_url: null, category: 'ankle' },
]
const withTwo = buildOutputs({
  content: { ...content, items: [item({ product_ids: ['a', 'b'] })] },
  fixtures, products: twoColours, history: oneMediumHistory, eventDays: 3, eventSize: 'big',
})
const b = withTwo.stock[0].rows.find((r) => r.sku === 'A18')!
assert.equal(b.basis, 'type_average')
assert.equal(b.backup_estimate, 3) // (1/3 × 2.8) × 3 = 2.8 → 3, the same as the one colour with history

// No history at all: no backup, and the method says so.
const empty = run({ events: [] }, 3, 'big')
assert.ok(empty.stock.flatMap((g) => g.rows).every((r) => r.backup_estimate === 0))
assert.equal(empty.formula.size_method.kind, 'none')

console.log('event size tests passed')
