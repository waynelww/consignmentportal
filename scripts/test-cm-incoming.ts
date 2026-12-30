// npx tsx scripts/test-cm-incoming.ts — pins the Central Market Restock count rules:
// the WhatsApp message (exact layout), source labels, merging, the Confirm checks, and the
// scan rule (only SKUs on CM's list; anything else is "not sold at Central Market").
import assert from 'node:assert/strict'
import {
  NOT_SOLD_AT_CM, buildRestockMessage, incomingPhotoPath, incomingProblem, lineName, mergeLines, resolveIncomingScan,
  sourceLabel, totalPairs,
} from '../lib/cm/incoming'

// ── Message ───────────────────────────────────────────────────────────────
const lines = [
  { product_id: 'a', name: 'Ankle - Pinkish', qty: 12 },
  { product_id: 'b', name: 'Half - Classic Black', qty: 6 },
]
assert.equal(buildRestockMessage({ businessDay: '2026-12-16', source: 'event', eventName: 'KL Bike', note: null, lines, ptName: 'Aina', kioskName: 'Central Market' }), [
  '*Restock count*',
  'Central Market',
  '_16/12/2026_',
  'From: KL Bike (event)',
  'Ankle Pinkish - 12',
  'Half Classic Black - 6',
  'Total = 18 pairs',
  'Received by Aina',
].join('\n'))

// Another kiosk: its name on the second line.
assert.equal(buildRestockMessage({ businessDay: '2027-01-02', source: 'office', eventName: null, note: null, lines, ptName: 'Aina', kioskName: 'Sunway Pyramid' }).split('\n')[1], 'Sunway Pyramid')
assert.equal(sourceLabel('office', null, null), 'Office')
assert.equal(sourceLabel('other', null, '  courier from supplier '), 'Other: courier from supplier')
assert.equal(sourceLabel('event', null, null), 'Past event, not sure which')
assert.match(buildRestockMessage({ businessDay: '2026-01-05', source: 'office', eventName: null, note: null, lines: [lines[0]], ptName: 'A', kioskName: 'Central Market' }), /_5\/1\/2026_\nFrom: Office\n/)
assert.match(buildRestockMessage({ businessDay: '2026-01-05', source: 'office', eventName: null, note: null, lines: [{ product_id: 'x', name: 'Crew - Red', qty: 1 }], ptName: 'A', kioskName: 'Central Market' }), /Total = 1 pair\n/)
// Test mode says so first.
assert.ok(buildRestockMessage({ businessDay: '2026-12-16', source: 'office', eventName: null, note: null, lines, ptName: 'A', kioskName: 'Central Market', test: true }).startsWith('TEST — nothing is real\n*Restock count*'))
// Plain text only in the real message apart from the dash in the not-listed notice.
assert.equal(lineName('Kids - Blue - Small'), 'Kids Blue Small')

// ── Merging and totals ────────────────────────────────────────────────────
const merged = mergeLines([...lines, { product_id: 'a', name: 'Ankle - Pinkish', qty: 3 }, { product_id: 'c', name: 'X', qty: 0 }])
assert.deepEqual(merged.map((l) => [l.product_id, l.qty]), [['a', 15], ['b', 6]])
assert.equal(totalPairs(merged), 21)

// ── Confirm checks ────────────────────────────────────────────────────────
assert.equal(incomingProblem({ source: null, note: '', lines }), 'Pick where the socks came from')
assert.equal(incomingProblem({ source: 'other', note: ' ', lines }), 'Write a short note for Other')
assert.equal(incomingProblem({ source: 'office', note: '', lines: [] }), 'Add the socks that arrived')
assert.equal(incomingProblem({ source: 'office', note: '', lines: [{ qty: 0 }] }), 'Type how many pairs for every sock')
assert.equal(incomingProblem({ source: 'event', note: '', lines }), null)

// ── Scan ──────────────────────────────────────────────────────────────────
const listed = [
  { product_id: 'a', sku: 'ANK-PNK', name: 'Ankle - Pinkish', barcode: '9555000000017', image_url: null, category: 'ankle' },
  { product_id: 'b', sku: 'HLF-BLK', name: 'Half - Classic Black', barcode: null, image_url: null, category: 'half' },
]
const hit = resolveIncomingScan(listed, '9555000000017')
assert.equal(hit.state, 'added')
assert.equal(hit.state === 'added' && hit.item.product_id, 'a')
const miss = resolveIncomingScan(listed, '1234567890128')
assert.deepEqual(miss, { state: 'not_listed', code: '1234567890128' })
assert.equal(NOT_SOLD_AT_CM, 'Not sold at Central Market — put it aside and tell the admin')

// ── Photo path ────────────────────────────────────────────────────────────
assert.equal(incomingPhotoPath('abc', false), 'incoming/abc')
assert.equal(incomingPhotoPath('abc', true), 'test/incoming/abc')

console.log('CM INCOMING TESTS PASSED')
