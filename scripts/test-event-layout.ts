// Unit tests for the Event Layout Builder maths (units, grid, outputs,
// Draft/Final status, change log lines, validation).
// Run: npx tsx scripts/test-event-layout.ts
import assert from 'node:assert/strict'
import { measureToCells, gridSize, footprint, overlaps, canPlace, firstFreeSpot, rectOf } from '../lib/layout/geometry'
import { buildOutputs, roundPackTotal, pairsFor, defaultPairsEach, type OutputProduct, type PosHistory } from '../lib/layout/outputs'
import { layoutStatus, finalReminder, finalReminderFrom, changesSinceFinal, eventDays, addDays, mytToday } from '../lib/layout/status'
import { diffLayout } from '../lib/layout/diff'
import { checkLayoutGeometry, parseLayoutContent, isLayoutColour } from '../lib/layout/validate'
import type { FixtureDef, LayoutContent, PlacedFixture } from '../lib/layout/types'

const cell05m = { size: 0.5, unit: 'm' as const }

// ── Units and grid ─────────────────────────────────────────────────────────
// The spec example: 7 × 7 m booth with 0.5 m cells = 14 × 14.
assert.deepEqual(gridSize({ booth: { width: 7, depth: 7, unit: 'm' }, cell: cell05m }), { w: 14, h: 14 })
// Feet and centimetres convert the same way: 10 ft = 3.048 m = 6.096 cells of 0.5 m → 7.
assert.equal(measureToCells(10, 'ft', cell05m), 7)
// Booth in grid squares is taken as is.
assert.equal(measureToCells(12, 'cells', cell05m), 12)
// 100 cm = 1 m = 2 cells.
assert.equal(measureToCells(100, 'cm', cell05m), 2)
// Rounds UP to a whole cell: 1.2 m → 2.4 cells → 3.
assert.equal(measureToCells(1.2, 'm', cell05m), 3)
// Float noise does not add a cell: 10 ft at 1 ft cells is exactly 10.
assert.equal(measureToCells(10, 'ft', { size: 1, unit: 'ft' }), 10)
// A cell in feet: 1 ft cells, a 3 m fixture = 9.84 ft → 10 cells.
assert.equal(measureToCells(3, 'm', { size: 1, unit: 'ft' }), 10)
// Never zero cells.
assert.equal(measureToCells(0.01, 'cm', cell05m), 1)

// Footprint rotates by swapping width and depth.
const table = { width: 6, depth: 2, unit: 'ft' as const }
assert.deepEqual(footprint(table, 0, { size: 1, unit: 'ft' }), { w: 6, h: 2 })
assert.deepEqual(footprint(table, 90, { size: 1, unit: 'ft' }), { w: 2, h: 6 })

// ── Overlap and bounds ─────────────────────────────────────────────────────
const a = { x: 0, y: 0, w: 2, h: 2 }
assert.equal(overlaps(a, { x: 1, y: 1, w: 2, h: 2 }), true)
assert.equal(overlaps(a, { x: 2, y: 0, w: 2, h: 2 }), false, 'touching edges are not overlap')
const grid = { w: 4, h: 4 }
assert.equal(canPlace({ x: 3, y: 0, w: 2, h: 1 }, grid, []), false, 'outside the booth')
assert.deepEqual(firstFreeSpot(2, 2, grid, [{ x: 0, y: 0, w: 2, h: 2 }]), { x: 2, y: 0 })
assert.equal(firstFreeSpot(4, 4, grid, [{ x: 1, y: 1, w: 1, h: 1 }]), null, 'no room for a 4 × 4 block')

// ── Pairs per colour ───────────────────────────────────────────────────────
const item = (over: Partial<PlacedFixture>): PlacedFixture => ({
  id: 'i1', fixture_id: 'f1', x: 0, y: 0, rotation: 0, types: [], product_ids: [],
  auto_pairs: true, pairs: {}, patches: false, ...over,
})
// Capacity 24 over 5 colours = 4 each (rounded down).
assert.deepEqual(pairsFor(item({ product_ids: ['p1', 'p2', 'p3', 'p4', 'p5'] }), { display_capacity: 24 }), { p1: 4, p2: 4, p3: 4, p4: 4, p5: 4 })
assert.equal(defaultPairsEach(24, 5), 4)
// Typed pairs override the split.
assert.deepEqual(pairsFor(item({ product_ids: ['p1', 'p2'], auto_pairs: false, pairs: { p1: 9 } }), { display_capacity: 24 }), { p1: 9, p2: 0 })
// Capacity 0 (POS counter, banner): no pairs.
assert.deepEqual(pairsFor(item({ product_ids: ['p1'] }), { display_capacity: 0 }), { p1: 0 })

// ── Outputs: fixtures used vs owned, accessories, stock with backup ──────
const products: OutputProduct[] = [
  { id: 'p1', sku: 'A27', name: 'Plain Series - Ankle - Classic Black', image_url: null, category: 'ankle' },
  { id: 'p2', sku: 'A18', name: 'Plain Series - Ankle - Grey Black', image_url: null, category: 'ankle' },
  { id: 'p3', sku: 'C5', name: 'Plain Series - Crew - Tan', image_url: null, category: 'crew' },
  { id: 'p4', sku: 'C6', name: 'Plain Series - Crew - Navy', image_url: null, category: 'crew' },
]
const fixtures: FixtureDef[] = [
  { id: 'f1', name: 'Grid wall panel', width: 1, depth: 0.1, unit: 'm', height: null, quantity_owned: 2, display_capacity: 24, color: null, photo_url: null, notes: null, active: true,
    accessories: [{ item: 'Hooks', qty: 20 }, { item: 'Clips', qty: 2 }] },
  { id: 'f2', name: 'POS counter', width: 1, depth: 0.5, unit: 'm', height: null, quantity_owned: 1, display_capacity: 0, color: null, photo_url: null, notes: null, active: true,
    accessories: [] },
]
const content: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: cell05m,
  backup_multiplier: 1,
  items: [
    item({ id: 'i1', fixture_id: 'f1', x: 0, y: 0, product_ids: ['p1', 'p3', 'p4'] }), // 24 ÷ 3 = 8 each
    item({ id: 'i2', fixture_id: 'f1', x: 3, y: 0, product_ids: ['p1'], patches: true }), // 24
    item({ id: 'i3', fixture_id: 'f2', x: 6, y: 0, product_ids: [] }),
    item({ id: 'i4', fixture_id: 'f2', x: 0, y: 4, product_ids: [] }),
  ],
  zones: [],
}
// History: A27 sold 60 pairs and A18 none, over 10 event days in past events.
// Crew (C5) sold 30 pairs; C6 none, so it falls back to the crew average.
// One past Medium event of 10 days. Below the default minimum (2 same-size events),
// so the fallback runs; at Medium the multiplier is 1.0, so the numbers are unchanged.
const history: PosHistory = {
  events: [
    { event_id: 'e1', size: 'medium', days: 10, pairs: { p1: 60, p3: 30 } },
  ],
}
const out = buildOutputs({ content, fixtures, products, history, eventDays: 3, eventSize: 'medium' })
// Used vs owned: f1 used twice of 2 owned (ok), f2 used twice of 1 owned (over).
const panel = out.fixtures.find((f) => f.name === 'Grid wall panel')!
assert.equal(panel.used, 2)
assert.equal(panel.over, false)
assert.equal(out.fixtures.find((f) => f.name === 'POS counter')!.over, true)
assert.ok(out.warnings.some((w) => w.startsWith('POS counter')))
// Accessories: 20 hooks + 2 clips per panel × 2 panels.
assert.deepEqual(out.accessories, [{ item: 'Clips', qty: 4 }, { item: 'Hooks', qty: 40 }])
assert.equal(out.patches.fixtures, 1)
// Display: A27 = 8 (i1) + 24 (i2) = 32; C5 = 8; C6 = 8.
const ankle = out.stock.find((g) => g.type === 'ankle')!
const a27 = ankle.rows.find((r) => r.sku === 'A27')!
assert.equal(a27.display, 32)
// Backup: 60 pairs ÷ 10 days = 6 per day × 3 event days × 1.0 = 18.
assert.equal(a27.backup_estimate, 18)
assert.equal(a27.total, 50)
assert.equal(a27.basis, 'history')
// C6 has no history: it uses the crew average (C5: 30 ÷ 10 = 3/day) × 3 days = 9.
const crew = out.stock.find((g) => g.type === 'crew')!
const c6 = crew.rows.find((r) => r.sku === 'C6')!
assert.equal(c6.basis, 'type_average')
assert.equal(c6.backup_estimate, 9)
assert.equal(c6.display, 8)
// A18 is not in the layout, so it is not in the stock list.
assert.equal(ankle.rows.some((r) => r.sku === 'A18'), false)
// Group subtotals and grand total: display 32 + 8 + 8.
assert.equal(out.totals.display, 48)
assert.equal(out.totals.total, out.totals.display + out.totals.backup)
// Backup multiplier 1.5 scales backup only: 6 × 3 × 1.5 = 27.
const boosted = buildOutputs({ content: { ...content, backup_multiplier: 1.5 }, fixtures, products, history, eventDays: 3, eventSize: 'medium' })
assert.equal(boosted.stock.find((g) => g.type === 'ankle')!.rows[0].backup_estimate, 27)
assert.equal(boosted.stock.find((g) => g.type === "ankle")!.rows[0].display, 32)
// No history at all: backup 0 with a warning.
const none = buildOutputs({ content, fixtures, products, history: { events: [] }, eventDays: 3, eventSize: 'medium' })
assert.ok(none.stock.flatMap((g) => g.rows).every((r) => r.backup_estimate === 0))
assert.ok(none.warnings.some((w) => w.startsWith('No past event')))

// Packing round-up: every colour's total is a whole ten, display never changes, round-up goes on backup.
assert.equal(roundPackTotal(0), 0)
assert.equal(roundPackTotal(37), 40)
assert.equal(roundPackTotal(40), 40)
assert.equal(roundPackTotal(41), 50)
for (const r of out.stock.flatMap((g) => g.rows)) {
  assert.equal(r.total % 10, 0)
  assert.equal(r.total, r.display + r.backup)
  assert.equal(r.backup, r.backup_estimate + r.round_up)
  assert.ok(r.round_up >= 0 && r.round_up < 10)
}

// ── Status: Draft until someone marks it final; no switch by date ─────────
assert.equal(layoutStatus(null), 'draft')
assert.equal(layoutStatus(undefined), 'draft')
assert.equal(layoutStatus('2027-01-08T10:00:00+00:00'), 'final')
// The reminder starts one day before the start (MYT) and never locks.
assert.equal(finalReminderFrom('2027-01-10'), '2027-01-09')
assert.equal(finalReminder('2027-01-10', '2027-01-12', '2027-01-08', null), null)
assert.equal(finalReminder('2027-01-10', '2027-01-12', '2027-01-09', null), 'tomorrow')
assert.equal(finalReminder('2027-01-10', '2027-01-12', '2027-01-10', null), 'started')
assert.equal(finalReminder('2027-01-10', '2027-01-12', '2027-01-12', null), 'started')
assert.equal(finalReminder('2027-01-10', '2027-01-12', '2027-01-13', null), null)
// One-day event (no end date): reminder on the day before and the day itself.
assert.equal(finalReminder('2027-01-10', null, '2027-01-10', null), 'started')
assert.equal(finalReminder('2027-01-10', null, '2027-01-11', null), null)
// Already final: no reminder.
assert.equal(finalReminder('2027-01-10', '2027-01-12', '2027-01-09', '2027-01-08T10:00:00+00:00'), null)
// "Changed after final": last-minute lines since the CURRENT final mark only.
const finalLines = [
  { after_final: true, changed_at: '2027-01-05T10:00:00+00:00', description: 'before an unmark' },
  { after_final: false, changed_at: '2027-01-08T09:00:00+00:00', description: 'draft edit' },
  { after_final: true, changed_at: '2027-01-08T11:00:00+00:00', description: 'after the mark' },
]
assert.deepEqual(changesSinceFinal(finalLines, null), [])
assert.deepEqual(changesSinceFinal(finalLines, '2027-01-08T10:00:00+00:00').map((c) => c.description), ['after the mark'])
// Postgres may return a different offset format; times are compared, not strings.
assert.deepEqual(changesSinceFinal(finalLines, '2027-01-08T18:00:00+08:00').map((c) => c.description), ['after the mark'])
assert.equal(addDays('2027-02-28', 1), '2027-03-01')
assert.equal(eventDays('2027-01-10', '2027-01-12'), 3)
assert.equal(eventDays('2027-01-10', null), 1)
// MYT: 23:30 UTC on 9 Jan is already 7:30 on 10 Jan in Malaysia.
assert.equal(mytToday(new Date('2027-01-09T23:30:00Z')), '2027-01-10')

// ── Change log lines ──────────────────────────────────────────────────────
const names = {
  fixtureName: (id: string) => fixtures.find((f) => f.id === id)?.name ?? id,
  colourLabel: (id: string) => products.find((p) => p.id === id)?.sku ?? id,
}
assert.deepEqual(diffLayout(content, content, names), [], 'no change = no lines')
const moved: LayoutContent = {
  ...content,
  items: content.items.map((i) => (i.id === 'i1' ? { ...i, x: 2, product_ids: ['p1', 'p4'] } : i)),
}
const lines = diffLayout(content, moved, names)
assert.ok(lines.includes('Grid wall panel: moved from (0, 0) to (2, 0)'))
assert.ok(lines.includes('Grid wall panel: colours removed C5'))
const bigger: LayoutContent = { ...content, booth: { width: 8, depth: 7, unit: 'm' } }
assert.ok(diffLayout(content, bigger, names).includes('Booth size 7 × 7 m → 8 × 7 m'))
assert.ok(diffLayout(content, { ...content, items: [] }, names).includes('Removed Grid wall panel'))

// ── Validation ────────────────────────────────────────────────────────────
const fixtureRows = fixtures.map((f) => ({ id: f.id, name: f.name, width: f.width, depth: f.depth, unit: f.unit }))
assert.deepEqual(checkLayoutGeometry(content, fixtureRows), [])
const clash: LayoutContent = {
  ...content,
  items: [item({ id: 'x1', fixture_id: 'f1', x: 0, y: 0 }), item({ id: 'x2', fixture_id: 'f1', x: 1, y: 0 })],
}
assert.ok(checkLayoutGeometry(clash, fixtureRows).some((e) => e.includes('overlaps')))
const outside: LayoutContent = { ...content, items: [item({ id: 'x3', fixture_id: 'f1', x: 13, y: 13 })] }
assert.ok(checkLayoutGeometry(outside, fixtureRows).some((e) => e.includes('outside the booth')))
const huge: LayoutContent = { ...content, booth: { width: 100, depth: 100, unit: 'm' }, cell: { size: 0.5, unit: 'm' } }
assert.ok(checkLayoutGeometry(huge, fixtureRows)[0].includes('limit is 120'))
assert.equal(parseLayoutContent({ ...content, backup_multiplier: -1 }).ok, false)
assert.equal(parseLayoutContent(content).ok, true)

// Colours: only active sock types, never patches, collabs or Special Patches.
const colour = (over: Partial<{ sku: string; name: string; category: string | null; is_active: boolean }>) => ({
  sku: 'A1', name: 'Plain Series - Ankle - Black', category: 'ankle', is_active: true, ...over,
})
assert.equal(isLayoutColour(colour({})), true)
assert.equal(isLayoutColour(colour({ name: 'Xocks x Luwis — Socks - Ankle' })), false)
assert.equal(isLayoutColour(colour({ name: 'We Want Jam x Xocks (Adults) - Ankle' })), false)
assert.equal(isLayoutColour(colour({ name: 'Special Patches Series - Ankle' })), false)
assert.equal(isLayoutColour(colour({ category: 'kids' })), true)
assert.equal(isLayoutColour(colour({ category: 'muslimah' })), true)
assert.equal(isLayoutColour(colour({ sku: 'PATCHES', name: '(RM4) Per Patches', category: 'ankle' })), false)
assert.equal(isLayoutColour(colour({ is_active: false })), false)
// Retired from events (15 Dec 2026): AOS x Xocks socks and the AOS patch.
assert.equal(isLayoutColour(colour({ sku: 'AOSWHITE', name: 'AOS x Xocks' })), false)
assert.equal(isLayoutColour(colour({ sku: 'AOSBLACK', name: 'AOS x Xocks' })), false)
assert.equal(isLayoutColour(colour({ sku: 'RM5-AOS-PATCH', name: '(RM5) AOS Patch' })), false)
// Names that merely contain the letters stay (e.g. "Chaos", "Paos").
assert.equal(isLayoutColour(colour({ sku: 'H12', name: 'Plain Series - Half - Chaos Grey', category: 'half' })), true)

// Sanity: rectOf matches footprint.
assert.deepEqual(rectOf(item({ x: 1, y: 2, rotation: 90 }), fixtures[0], cell05m), { x: 1, y: 2, w: 1, h: 2 })

console.log('✓ all event layout tests passed')
