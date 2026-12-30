// npx tsx scripts/test-cm-cash.ts — pins the Central Market cash count and barcode scanning:
// the WhatsApp cash message (exact layout), sen formatting, breakdown total = cash counted,
// the mismatch refusal (mirrors cm_handover_cash), a barcode match adding exactly one pair,
// and scan refusal messages that carry no stock figure.
import assert from 'node:assert/strict'
import {
  CASH_KEYS, DENOMINATIONS, breakdownMatchesCash, breakdownSen, buildCashMessage, emptyBreakdown,
  formatAmount, formatBusinessDay,
} from '../lib/cm/cash-count'
import { addOne, EMPTY_CART } from '../lib/cm/cart'
import { isUnavailable, matchScanTile, resolveScan, scanFeedback, type ScanTile } from '../lib/cm/scan'

// ── Cash message ──────────────────────────────────────────────────────────

// The example from the brief: 1 x RM100, 12 x RM50, 1 x RM20, 5 x RM10, 3 x RM5, 10 x RM1.
const example = { '100': 1, '50': 12, '20': 1, '10': 5, '5': 3, '1': 10, '0.5': 0, '0.2': 0, '0.1': 0, '0.05': 0 }

const expectedClosing = [
  '*Cash*',
  'Closing Central Market',
  '_9/12/2026_',
  '',
  'RM 1 - 10 (RM10)',
  'RM 5 - 3 (RM15)',
  'RM 10 - 5 (RM50)',
  'RM 20 - 1 (RM20)',
  'RM 50 - 12 (RM600)',
  'RM 100 - 1 (RM100)',
  '',
  '50 sen - 0 (RM0)',
  '20 sen - 0 (RM0)',
  '10 sen - 0 (RM0)',
  '5 sen - 0 (RM0)',
  '',
  'Total = RM 795',
].join('\n')

assert.equal(
  buildCashMessage({ kind: 'closing', businessDay: '2026-12-09', breakdown: example, kioskName: 'Central Market' }),
  expectedClosing,
  'cash message matches the brief exactly',
)

// Handover wording, and a total with sen.
const withSen = { ...example, '0.5': 3, '0.05': 1 } // + RM1.50 + RM0.05 = 795 + 1.55 = 796.55
const handover = buildCashMessage({ kind: 'handover', businessDay: '2026-12-09', breakdown: withSen, kioskName: 'Central Market' })
assert.ok(handover.split('\n')[1] === 'Handover Central Market', 'handover wording')
// Another kiosk: its own name on the second line.
assert.equal(buildCashMessage({ kind: 'closing', businessDay: '2027-01-01', breakdown: example, kioskName: 'Sunway Pyramid' }).split('\n')[1], 'Closing Sunway Pyramid')
assert.equal(buildCashMessage({ kind: 'handover', businessDay: '2027-01-01', breakdown: example, kioskName: 'Sunway Pyramid' }).split('\n')[1], 'Handover Sunway Pyramid')
assert.ok(handover.includes('50 sen - 3 (RM1.50)'), 'coin line shows sen properly (3 x 50 sen = RM1.50)')
assert.ok(handover.includes('5 sen - 1 (RM0.05)'), 'a single 5 sen shows RM0.05')
assert.ok(handover.endsWith('Total = RM 796.55'), 'total with sen: "RM 796.55"')

// Plain ASCII only: no hidden direction marks, no full-width characters.
for (const msg of [expectedClosing, handover]) {
  assert.ok(/^[\x20-\x7E\n]*$/.test(msg), 'message is plain printable ASCII')
}

// Dates: day and month without leading zeros; the year as is.
assert.equal(formatBusinessDay('2026-12-09'), '9/12/2026')
assert.equal(formatBusinessDay('2026-01-05'), '5/1/2026')
assert.equal(formatBusinessDay('2026-10-31'), '31/10/2026')
assert.throws(() => formatBusinessDay('9/12/2026'))

// An all-zero count still reads correctly.
const zero = buildCashMessage({ kind: 'closing', businessDay: '2026-12-10', breakdown: emptyBreakdown(), kioskName: 'Central Market' })
assert.ok(zero.endsWith('Total = RM 0'), 'an empty count totals RM 0')
assert.ok(zero.includes('RM 100 - 0 (RM0)'), 'a zero note line reads RM0')

// ── Sen formatting ─────────────────────────────────────────────────────────

assert.equal(formatAmount(0), 'RM0')
assert.equal(formatAmount(5), 'RM0.05')
assert.equal(formatAmount(150), 'RM1.50')
assert.equal(formatAmount(60000), 'RM600')
assert.equal(formatAmount(79550), 'RM795.50')
assert.equal(formatAmount(79500, true), 'RM 795', 'total: space and no decimals when whole')
assert.equal(formatAmount(79550, true), 'RM 795.50', 'total: sen shown')
assert.equal(formatAmount(301), 'RM3.01', 'no float noise on odd sen')

// ── Denominations and breakdown ───────────────────────────────────────────

assert.deepEqual([...CASH_KEYS], ['1', '5', '10', '20', '50', '100', '0.5', '0.2', '0.1', '0.05'], 'ten keys in screen order')
assert.deepEqual(Object.keys(example).sort(), [...CASH_KEYS].sort(), 'breakdown keys match the stored shape')
assert.deepEqual(DENOMINATIONS.filter((d) => d.kind === 'note').map((d) => d.label),
  ['RM 1', 'RM 5', 'RM 10', 'RM 20', 'RM 50', 'RM 100'], 'notes in order')
assert.deepEqual(DENOMINATIONS.filter((d) => d.kind === 'coin').map((d) => d.label),
  ['50 sen', '20 sen', '10 sen', '5 sen'], 'coins in order')

// Breakdown total equals cash counted (sen, exact).
assert.equal(breakdownSen(example), 79500)
assert.ok(breakdownMatchesCash(example, 795), 'breakdown = cash counted')
assert.ok(!breakdownMatchesCash(example, 795.01), 'one sen over is a mismatch')
assert.ok(!breakdownMatchesCash(example, 794.99), 'one sen under is a mismatch')
assert.ok(breakdownMatchesCash(emptyBreakdown(), 0), 'all zero matches zero')

// The mismatch refusal: the SQL wrapper raises CM:CASH_MISMATCH when these disagree.
assert.ok(!breakdownMatchesCash({ ...example, '100': 2 }, 795), 'a note added to the count is refused')

// ── Barcode scanning ──────────────────────────────────────────────────────

const tile = (over: Partial<ScanTile> & { id: string; name: string }): ScanTile => ({
  barcode: null, is_pair: true, is_patch: false, price: 12, image_url: null, in_stock: true, ...over,
})

const tiles: ScanTile[] = [
  tile({ id: 't-ankle-black', name: 'Plain Series - Ankle - Black', barcode: '726529949100' }),
  tile({ id: 't-crew-white', name: 'Plain Series - Crew - White', barcode: '726529950397', in_stock: false }),
  tile({ id: 't-no-code', name: 'Plain Series - Calf - Grey' }),
  // A patch with the same code must never match a scan.
  tile({ id: 't-patch', name: 'Patch RM4', barcode: '999000111222', is_pair: false, is_patch: true }),
  // An add-on (not a pair) sharing a code with a pair must not win the match.
  tile({ id: 't-addon', name: 'Add-on sock', barcode: '555000111222', is_pair: false }),
  tile({ id: 't-pair-same-code', name: 'Plain Series - Ankle - Navy', barcode: '555000111222' }),
]
const titleOf = (name: string) => name.split(' - ').slice(1).join(' - ') || name

// A 13-digit EAN with a leading 0 is the same pair as the 12-digit UPC-A (the event POS rule).
const found = resolveScan(tiles, '0726529949100', true)
assert.equal(found.state, 'added')
assert.equal(found.state === 'added' && found.tile.id, 't-ankle-black')

// A scan adds EXACTLY one pair, through the same add as the tile tap.
let cart = EMPTY_CART
if (found.state === 'added') cart = addOne(cart, found.tile.id)
assert.equal(cart.counts['t-ankle-black'], 1, 'a barcode match adds exactly one')
assert.deepEqual(cart.order, ['t-ankle-black'])

// Scanning the same tag again adds another pair.
if (found.state === 'added') cart = addOne(cart, found.tile.id)
assert.equal(cart.counts['t-ankle-black'], 2, 'a second scan adds another pair')
assert.deepEqual(cart.order, ['t-ankle-black'], 'the line stays in one place')

// Found, but the tile would be greyed out (online, not in stock): refused, nothing added.
const blocked = resolveScan(tiles, '726529950397', true)
assert.equal(blocked.state, 'unavailable')
assert.ok(isUnavailable({ in_stock: false }, true))
assert.ok(!isUnavailable({ in_stock: false }, false), 'offline the tile is not blocked (the server checks on sync)')
assert.equal(resolveScan(tiles, '726529950397', false).state, 'added', 'offline a scan adds, as a tile tap does')

// Not at Central Market.
const missing = resolveScan(tiles, '0000000000001', true)
assert.equal(missing.state, 'not_found')

// Patches and add-ons never match by scan, even with a code.
assert.equal(matchScanTile(tiles, '999000111222'), undefined, 'patch codes do not match')
assert.equal(matchScanTile(tiles, '555000111222')?.id, 't-pair-same-code', 'a pair wins over an add-on with the same code')

// Items without a barcode never match.
assert.equal(matchScanTile(tiles, ''), undefined)

// Feedback. Refusals carry no stock figure: no digits in the text the PT reads.
const fbOk = scanFeedback(found, titleOf)
assert.equal(fbOk.tone, 'ok')
assert.equal(fbOk.title, 'Ankle - Black')
assert.equal(fbOk.detail, 'RM12.00 · added')

const fbWarn = scanFeedback(blocked, titleOf)
assert.equal(fbWarn.tone, 'warn')
assert.equal(fbWarn.detail, 'Not available to sell right now')
assert.ok(!/\d/.test(fbWarn.detail), 'warn detail has no digits (no stock figure)')

const fbError = scanFeedback(missing, titleOf)
assert.equal(fbError.tone, 'error')
assert.equal(fbError.title, 'Not at Central Market')
assert.equal(fbError.detail, '0000000000001', 'not found shows the scanned code only')

console.log('test-cm-cash: all checks passed')
