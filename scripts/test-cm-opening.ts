// npx tsx scripts/test-cm-opening.ts — pins the go-live opening count helpers (lib/cm/opening.ts)
// and the blind-count rules in the till code: the PT view never carries an XCMS figure.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  OPENING_GROUPS, alreadyDoneMessage, countedOf, isCount, isLineCounted, openingDetailOf, openingGroupOf,
  openingReview, openingRowsForConfirm, parseCountInput, sortOpeningLines, type OpeningPtLine,
} from '../lib/cm/opening'
import { cmDbError } from '../lib/cm/errors'
import { topicForScreen } from '../lib/cm/guide/content'

const root = join(__dirname, '..')
let passed = 0
const ok = (label: string) => { passed++; console.log(`ok  ${label}`) }

// ── Groups ─────────────────────────────────────────────────────────────────
assert.deepEqual([...OPENING_GROUPS], ['Ankle', 'Half', 'Crew', 'Kids', 'No Show', 'Raya', 'Special Patches', 'Other'])
assert.equal(openingGroupOf('Plain Series - Ankle - Black', 'ankle'), 'Ankle')
assert.equal(openingGroupOf('Plain Series - Half - Black', 'half'), 'Half')
assert.equal(openingGroupOf('Plain Series - Crew - Black', 'crew'), 'Crew')
assert.equal(openingGroupOf('Plain Series - For Kids - Yellow', 'kids'), 'Kids')
assert.equal(openingGroupOf('Plain Series - No Show Socks - Grey', 'no_show'), 'No Show')
assert.equal(openingGroupOf('Plain Series - No Show Socks - Grey', 'No Show'), 'No Show')
assert.equal(openingGroupOf('Raya Series - Crew - Ketupat', 'crew'), 'Raya', 'the Raya series wins over the length')
assert.equal(openingGroupOf('Some Design - Crew - Green', 'design'), 'Raya')
assert.equal(openingGroupOf('Special Patches Series - Crew - Star', 'crew'), 'Special Patches')
assert.equal(openingGroupOf('Mystery', null), 'Other')
ok('groups by length; Raya and Special Patches series win')

assert.equal(openingDetailOf('Plain Series - Ankle - Classic Black'), 'Ankle · Classic Black')
assert.equal(openingDetailOf('Single'), 'Single')
assert.equal(openingDetailOf(''), '')
ok('detail is the colour/length part of the name')

// ── Boxes ──────────────────────────────────────────────────────────────────
assert.equal(parseCountInput(''), null)
assert.equal(parseCountInput('  '), null)
assert.equal(parseCountInput('0'), 0)
assert.equal(parseCountInput('12'), 12)
assert.equal(parseCountInput(' 7 '), 7)
for (const bad of ['-1', '1.5', '1e3', 'abc', '1234567', '+3']) assert.equal(parseCountInput(bad), undefined, bad)
assert.ok(isCount(0) && isCount(999_999))
assert.ok(!isCount(-1) && !isCount(1.5) && !isCount(null) && !isCount('3') && !isCount(1_000_000))
ok('a box is empty, a whole number 0..999999, or refused')

assert.equal(isLineCounted({ display: 0, back: 0 }), true, '0 typed on purpose counts')
assert.equal(isLineCounted({ display: 3, back: null }), false, 'one box is not enough')
assert.equal(isLineCounted({ display: null, back: 2 }), false)
assert.equal(countedOf([{ display: 1, back: 0 }, { display: null, back: null }, { display: 2, back: null }]), 1)
ok('a SKU is counted only when both boxes are filled')

// ── Review and confirm rows ────────────────────────────────────────────────
const line = (sku: string, group: OpeningPtLine['group'], d: number | null, b: number | null): OpeningPtLine => ({
  product_id: `id-${sku}`, sku, name: sku, detail: '', group, typed_display: d, typed_back: b, counted_by_name: null, counted_at: null,
})
const lines = [line('H2', 'Half', 1, 2), line('A1', 'Ankle', 3, 4), line('A2', 'Ankle', 0, 0), line('C1', 'Crew', null, 5), line('K1', 'Kids', null, null)]
const review = openingReview(lines)
assert.deepEqual(review.groups.map((g) => g.group), ['Ankle', 'Half', 'Crew', 'Kids'], 'empty groups are left out, in group order')
assert.deepEqual(review.groups[0], { group: 'Ankle', skus: 2, counted: 2, display: 3, back: 4 })
assert.deepEqual(review.groups[2], { group: 'Crew', skus: 1, counted: 0, display: 0, back: 5 })
assert.deepEqual(review.missing.map((l) => l.sku), ['C1', 'K1'])
ok('review: per-group totals of the PTs\' own numbers, and the SKUs still empty')

const conf = openingRowsForConfirm(['a', 'b', 'c'], [
  { product_id: 'a', display: 1, back: 0 }, { product_id: 'b', display: 2, back: null }, { product_id: 'x', display: 9, back: 9 },
])
assert.deepEqual(conf.rows, [{ product_id: 'a', display: 1, back: 0 }], 'only listed SKUs with both boxes; a stray draft line is not sent')
assert.deepEqual(conf.missing, ['b', 'c'])
ok('confirm rows: one per listed SKU, both boxes; missing listed')

assert.deepEqual(sortOpeningLines([line('C1', 'Crew', 1, 1), line('A2', 'Ankle', 1, 1), line('A10', 'Ankle', 1, 1)]).map((l) => l.sku), ['A10', 'A2', 'C1'])
assert.equal(alreadyDoneMessage('Aina', '9:05 AM'), 'Already done by Aina at 9:05 AM.')
ok('order and the second-confirm message')

// ── Error codes ────────────────────────────────────────────────────────────
assert.equal(cmDbError('CM:BASELINE_DONE:').status, 409)
assert.match(cmDbError('CM:BASELINE_DONE:test').error, /practice/i)
assert.equal(cmDbError('CM:STAFF_INACTIVE:').status, 403)
assert.equal(cmDbError('CM:DUPLICATE_SKU:opening').status, 400)
assert.equal(cmDbError('CM:BAD_ACTOR:').status, 400)
assert.match(cmDbError('CM:COUNT_INCOMPLETE:opening').error, /Every SKU must be counted/)
ok('the new SQL refusals map to plain messages')

// ── Blind count in the code ────────────────────────────────────────────────
const src = (p: string) => readFileSync(join(root, p), 'utf8')
const ptRoute = src('app/api/cm/opening/route.ts')
const ptDb = src('lib/cm/opening-db.ts')
const screen = src('components/cm/pos/Opening.tsx')
for (const [name, s] of [['app/api/cm/opening/route.ts', ptRoute], ['components/cm/pos/Opening.tsx', screen]] as const) {
  assert.doesNotMatch(s, /xcms_qty|location_stock|display_qty|back_qty|par_display|prev_display|prev_total|cost_price|unit_cost/, `${name} must stay blind`)
}
// The PT list loader reads SKU, name and category only; quantities never leave the database here.
const listFn = ptDb.slice(ptDb.indexOf('export async function loadOpeningList'), ptDb.indexOf('export async function loadOpeningDraft'))
assert.ok(listFn.length > 0, 'loadOpeningList found')
assert.doesNotMatch(listFn, /display_qty|back_qty|quantity|location_stock/, 'loadOpeningList selects no quantity')
const viewFn = ptDb.slice(ptDb.indexOf('export async function loadOpeningPtView'))
assert.doesNotMatch(viewFn.slice(0, viewFn.indexOf('\n}\n')), /prev_|display_qty|back_qty|quantity/, 'the PT view carries no XCMS figure')
ok('the till route, loader and screen never touch an XCMS quantity')

// The confirm is built from the server draft, never from numbers the phone sends.
assert.match(ptRoute, /openingRowsForConfirm\(/)
assert.doesNotMatch(ptRoute.slice(ptRoute.indexOf('PostBody')), /rows: z\./, 'the POST body takes no rows')
ok('confirm rows come from the server draft')

// Online only: the screen never queues the count offline.
assert.doesNotMatch(screen, /enqueue|indexedDB|idb|outbox/i)
assert.match(screen, /No connection — your count is saved up to/)
ok('online only: no offline queue, the saved-up-to message is there')

assert.equal(topicForScreen('opening'), 14)
const steps = JSON.parse(src('docs/guides/cm/steps.json'))
const t14 = steps.topics.find((t: { topic: number }) => t.topic === 14)
assert.equal(t14.title_en, 'Opening count (first day)')
assert.equal(t14.title_bm, 'Kiraan pembukaan (hari pertama)')
ok('help topic 14 is wired to the opening count screen')

console.log(`\nALL ${passed} PASSED`)
