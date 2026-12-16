// npx tsx scripts/test-cm.ts — pins the Central Market pure rules: likely rung wrong,
// tally summary, server-side pricing (patches, free patches, discount), cash maths,
// error mapping, collab eligibility, CSV escaping and the WhatsApp text.
import assert from 'node:assert/strict'
import { classifyVariances, tallySummary } from '../lib/cm/variance'
import { priceCart } from '../lib/cm/pricing'
import { buildPosProducts, type RawProduct } from '../lib/pos/catalog'
import { cmDbError, isNotOnShiftRefusal, parkableRefusal, STILL_SENDABLE_MESSAGE } from '../lib/cm/errors'
import { canApplyParked, deviceLabel, discardNoteOk, parkedProductIds } from '../lib/cm/parked'
import { parkItem, parkingMessage, refusalKind, sendItem } from '../lib/cm/sync'
import type { QueueItem, RefillPayload } from '../lib/cm/client-types'
import { shiftRole, queuedStaffId, notOnShiftNotice } from '../lib/cm/shift-role'
import { isCmEligible } from '../lib/cm/eligibility'
import { toCsv } from '../lib/cm/csv'
import { buildShareText, whatsappUrl } from '../lib/cm/share'
import { sumRm, toSen, fromSen, formatRm } from '../lib/cm/money'
import { ptTiles, ptZones, ptBelowPar, ptHandover } from '../lib/cm/pt-view'
import type { CmZone } from '../lib/cm/catalog'
import { exchangeProblem, flagByShift, isCmSock, totalsBy, cmPhotoPath, writeoffReasonLabel } from '../lib/cm/writeoffs'
import { colourName, isSinglePairSock, pickReturnable, returnGroup } from '../lib/cm/returnable'
import { handoverInfo, handoverLines, incomingView, outgoingStatus } from '../lib/cm/handover-view'

let passed = 0
const ok = (label: string) => { passed++; console.log(`ok  ${label}`) }

// ── Likely rung wrong ───────────────────────────────────────────────────────
{
  // A18 −1 and A19 +1 in the same type (ankle) => both likely rung wrong.
  const r = classifyVariances([
    { product_id: 'p1', sku: 'A18', category: 'ankle', variance: -1 },
    { product_id: 'p2', sku: 'A19', category: 'ankle', variance: 1 },
    { product_id: 'p3', sku: 'C10', category: 'crew', variance: -2 },
    { product_id: 'p4', sku: 'A20', category: 'ankle', variance: 0 },
  ])
  const by = Object.fromEntries(r.map((x) => [x.sku, x]))
  assert.equal(by.A18.classification, 'likely_rung_wrong')
  assert.equal(by.A19.classification, 'likely_rung_wrong')
  assert.equal(by.A18.paired_with, 'A19')
  assert.equal(by.C10.classification, 'missing', 'a shortage with no same-type partner is missing stock')
  assert.equal(by.A20.classification, 'ok')
  ok('−N and +N of the same type in one shift = likely rung wrong, shown apart from missing')
}
{
  // Different types never pair; unequal amounts never pair.
  const r = classifyVariances([
    { product_id: 'p1', sku: 'A18', category: 'ankle', variance: -1 },
    { product_id: 'p2', sku: 'C10', category: 'crew', variance: 1 },
    { product_id: 'p3', sku: 'A19', category: 'ankle', variance: 2 },
  ])
  const by = Object.fromEntries(r.map((x) => [x.sku, x]))
  assert.equal(by.A18.classification, 'missing')
  assert.equal(by.C10.classification, 'over')
  assert.equal(by.A19.classification, 'over')
  ok('no pairing across types, and no pairing when the amounts differ')
}

// ── Tally summary ───────────────────────────────────────────────────────────
{
  assert.deepEqual(tallySummary([{ sku: 'A18', variance: 0 }]), { allTally: true, off: [] })
  assert.deepEqual(tallySummary([{ sku: 'A18', variance: -1 }, { sku: 'A19', variance: 2 }]),
    { allTally: false, off: ['A18 −1', 'A19 +2'] })
  ok('"All tally" only when every SKU is 0; otherwise the SKUs that are off')
}

// ── Pricing: server recomputes, patches never stock-checked ─────────────────
const raw = (id: string, sku: string, name: string, price: number, category = 'ankle'): RawProduct =>
  ({ id, sku, name, selling_price: price, image_url: null, barcode: null, category })
const patch = raw('patch-id', 'PATCHES', '(RM4) Per Patches', 4, 'ankle')
const tiles = buildPosProducts([
  { product: raw('a', 'A18', 'Plain Series - Grey', 12.9), qty: 5 },
  { product: raw('b', 'A19', 'Plain Series - Red', 12.9), qty: 0 },
], patch)
{
  const cart = priceCart(tiles, [{ key: 'a', qty: 2 }, { key: 'patch-id', qty: 1 }, { key: 'free6patches', qty: 1 }], [], null)
  assert.ok(cart.ok)
  if (!cart.ok) throw new Error('unreachable')
  assert.equal(cart.total, 25.8 + 4)
  const stock = cart.items.find((i) => i.sku === 'A18')!
  assert.equal(stock.kind, 'stock'); assert.equal(stock.stock_qty, 2)
  const patchLine = cart.items.find((i) => i.kind === 'patch')!
  assert.equal(patchLine.stock_qty, 0, 'patches never take stock')
  const free = cart.items.find((i) => i.kind === 'free_patch')!
  assert.equal(free.unit_price, 0); assert.equal(free.stock_qty, 0)
  ok('prices come from the server; patches and FREE 6 never take stock')
}
{
  const cart = priceCart(tiles, [{ key: 'a', qty: 1 }], [], null)
  assert.ok(cart.ok)
  const bad = priceCart(tiles, [{ key: 'nope', qty: 1 }], [], null)
  assert.equal(bad.ok, false)
  const zero = priceCart(tiles, [], [], null)
  assert.equal(zero.ok, false)
  const tooMany = priceCart(tiles, [{ key: 'a', qty: 1000 }], [], null)
  assert.equal(tooMany.ok, false)
  ok('unknown keys, empty carts and absurd quantities are refused')
}
{
  // Discount is applied only when it qualifies; the server drops it otherwise.
  const disc = [{ id: 'd1', label: 'Buy 2 get 1 free', type: 'free_cheapest' as const, params: { min_pairs: 2, free: 1 }, sort: 0 }]
  const yes = priceCart(tiles, [{ key: 'a', qty: 3 }], disc, 'd1')
  assert.ok(yes.ok && yes.discount_amount > 0)
  const no = priceCart(tiles, [{ key: 'a', qty: 1 }], disc, 'd1')
  assert.ok(no.ok && no.discount_amount === 0 && no.discount_id === null)
  ok('one discount per sale, recalculated and dropped when it does not qualify')
}

// ── Money: exact sen, no rounding of cash ───────────────────────────────────
{
  assert.equal(toSen(0.1 + 0.2), 30)
  assert.equal(sumRm([12.9, 12.9, 4]), 29.8)
  assert.equal(fromSen(toSen(30) - toSen(24.5)), 5.5)
  assert.equal(formatRm(-6), 'RM−6.00')
  ok('cash sums in sen; change is exact (no 5-sen rounding)')
}

// ── Error mapping ───────────────────────────────────────────────────────────
{
  assert.deepEqual(cmDbError('CM:SHORT_DISPLAY:A18:2'), { status: 409, error: 'Not enough on display. Refill first.' })
  assert.equal(cmDbError('CM:NOT_LIVE:').status, 409)
  assert.equal(cmDbError('CM:REASON_REQUIRED:').status, 400)
  assert.equal(cmDbError('some other failure').status, 500)
  ok('CM SQL errors map to readable messages and statuses')
}

// ── Eligibility mirrors the SQL rule ────────────────────────────────────────
{
  assert.equal(isCmEligible('Plain Series - Grey', 'A18'), true)
  assert.equal(isCmEligible('Xocks x Luwis — Socks (Ankle)', 'C10'), false)
  assert.equal(isCmEligible('We Want Jam x Xocks (Adults)', 'W1'), false)
  assert.equal(isCmEligible('Special Patches Series - Foo', 'SP1'), false)
  assert.equal(isCmEligible('(RM4) Per Patches', 'PATCHES'), false)
  ok('collab, Special Patches Series and the Patches SKU are never CM stock')
}

// ── CSV + WhatsApp text ─────────────────────────────────────────────────────
{
  const csv = toCsv(['sku', 'note'], [['A18', 'says "hi", ok'], ['A19', 'line\nbreak']])
  assert.equal(csv, 'sku,note\r\nA18,"says ""hi"", ok"\r\nA19,"line\nbreak"\r\n')
  ok('CSV quotes commas, quotes and newlines')
}
{
  const text = buildShareText({
    ptName: 'Aina', whenLabel: '7 Dec 2:05pm', kind: 'stock',
    rows: [{ sku: 'A18', variance: 0 }],
  })
  assert.equal(text, 'CM stock check — Aina — 7 Dec 2:05pm\nAll tally ✅')
  const cash = buildShareText({ ptName: 'Ben', whenLabel: '7 Dec 9:00pm', kind: 'cash', cash: { expected: 140, counted: 130 } })
  assert.ok(cash.includes('cash short RM10.00'))
  assert.ok(whatsappUrl('hi there').startsWith('https://wa.me/?text=hi%20there'), 'no phone number in the link')
  ok('WhatsApp text has no phone number and shows the cash result')
}


// ── Blind count: nothing a PT can receive carries a quantity ───────────────
{
  // Keys that would reveal DISPLAY/BACK/expected stock. `par` is the fixed hanger target
  // (the Display count pre-fills with it), so it is allowed.
  const FORBIDDEN = new Set(['display', 'back', 'left', 'display_qty', 'back_qty', 'par_display', 'expected', 'counted', 'variance', 'stock'])
  const leaks = (v: unknown, path = '$'): string[] => {
    if (Array.isArray(v)) return v.flatMap((x, i) => leaks(x, `${path}[${i}]`))
    if (v && typeof v === 'object') {
      return Object.entries(v).flatMap(([k, x]) => [
        ...(FORBIDDEN.has(k) ? [`${path}.${k}`] : []),
        ...leaks(x, `${path}.${k}`),
      ])
    }
    return []
  }
  const z = (sku: string, name: string, display: number, back: number, par: number): CmZone => ({
    product_id: `id-${sku}`, sku, name, category: 'ankle', price: 12.9, image_url: null, barcode: null,
    active: true, display, back, par,
  })
  const zones: CmZone[] = [z('A18', 'Plain Series - Grey', 3, 7, 6), z('A19', 'Plain Series - Red', 6, 0, 6)]
  const tilesPt = ptTiles(tiles)
  const zonesPt = ptZones(zones)
  assert.deepEqual(leaks({ tiles: tilesPt, zones: zonesPt, handover: ptHandover({ shift_id: 's', ended_at: 'x' }) }), [],
    'PT catalog and handover contain no quantity fields')
  assert.equal(tilesPt.find((t) => t.sku === 'A18')!.in_stock, true)
  assert.equal(tilesPt.find((t) => t.sku === 'PATCHES' || t.is_patch)!.in_stock, true, 'patches are always in stock')
  assert.equal(tilesPt.find((t) => t.sku === 'A19')!.in_stock, false, 'A19 has no DISPLAY stock in this fixture')
  assert.equal(ptTiles(buildPosProducts([{ product: raw('a', 'A18', 'Plain Series - Grey', 12.9), qty: 0 }], patch))
    .find((t) => t.sku === 'A18')!.in_stock, false, 'no DISPLAY stock = sold out, shown without a number')
  assert.deepEqual(ptBelowPar(zones), [{ product_id: 'id-A18', sku: 'A18', name: 'Plain Series - Grey', image_url: null, par: 6 }],
    'below par lists the SKU and its top-up target, not the stock on hand')
  assert.equal(leaks(ptBelowPar(zones).map(({ par: _p, ...r }) => r)).length, 0)
  assert.deepEqual(ptHandover({ shift_id: 's1', ended_at: 'e' }), { shift_id: 's1', ended_at: 'e' })
  // QR + spot-check handover responses: every PT-facing shape, with a full sample, must be free of quantities.
  const hLines = handoverLines(
    [
      { product_id: 'id-A19', sku: 'A19', name: 'Plain Series - Red', category: 'ankle', image_url: null },
      { product_id: 'id-A18', sku: 'A18', name: 'Plain Series - Grey', category: 'ankle', image_url: 'https://x/a.jpg' },
    ],
    ['id-A19', 'id-A18'],
  )
  const hInfo = handoverInfo({ state: 'waiting', is_test: false, outgoing_name: 'Aina', expires_at: 'e' })
  const hIncoming = incomingView({
    handover_id: 'h1', state: 'checking', is_test: false, outgoing_name: 'Aina', expires_at: 'e', round: 1, kind: 'spot',
    cash_mode: 'denominations', cash_required: true, lines: hLines, you_submitted: false,
  })
  const hOutgoing = outgoingStatus({
    handover_id: 'h1', state: 'recount', is_test: false, expires_at: 'e', round: 2, kind: 'recount', incoming_name: 'Ben',
    recount: { lines: hLines, cash_required: false, you_submitted: true, they_submitted: false },
    handed_over_to: null, result: null,
  })
  const hShapes = { info: hInfo, incoming: hIncoming, outgoing: hOutgoing }
  assert.deepEqual(leaks(hShapes), [], 'handover info, incoming and outgoing responses carry no quantity fields')
  assert.deepEqual(hIncoming.lines.map((l) => l.sku), ['A18', 'A19'], 'picked lines are sorted by SKU for the PT')
  assert.equal(Object.keys(hIncoming.lines[0]).some((k) => FORBIDDEN.has(k)), false, 'a line carries SKU, name and photo only')
  assert.equal(JSON.stringify(hShapes).includes('"expected"'), false, 'no expected count anywhere in a handover response')
  ok('PT catalog, below-par list and handover carry no DISPLAY/BACK/expected quantities')
  ok('handover info, incoming and outgoing responses carry no quantity fields')
}

// ── Damaged-sock write-offs and online exchanges (not sales) ──
{
  assert.equal(isCmSock('Plain Series - Ankle - Black', 'A01'), true)
  assert.equal(isCmSock('Patches', 'PATCHES'), false, 'patches are never written off or exchanged')
  assert.equal(isCmSock('Tote Bag', 'TOTE'), false, 'add-ons are not socks')
  assert.equal(exchangeProblem([], [{ product_id: 'b', qty: 1 }]), 'Add the pair(s) the customer returned.')
  assert.equal(exchangeProblem([{ product_id: 'a', qty: 1 }], []), 'Add the pair(s) you are giving.')
  assert.match(exchangeProblem([{ product_id: 'a', qty: 2 }], [{ product_id: 'b', qty: 1 }])!, /must equal/)
  assert.match(exchangeProblem([{ product_id: 'a', qty: 1 }], [{ product_id: 'a', qty: 1 }])!, /different colour or length/)
  assert.equal(exchangeProblem([{ product_id: 'a', qty: 1 }, { product_id: 'c', qty: 1 }], [{ product_id: 'b', qty: 2, zone: 'back' }]), null)
  const rows = [
    { shift_id: 's1', staff_id: 'p1', voided_at: null, qty: 1, r: 'damaged' },
    { shift_id: 's1', staff_id: 'p1', voided_at: null, qty: 2, r: 'damaged' },
    { shift_id: 's1', staff_id: 'p1', voided_at: null, qty: 1, r: 'other' },
    { shift_id: 's1', staff_id: 'p1', voided_at: 'x', qty: 5, r: 'other' },
    { shift_id: 's2', staff_id: 'p1', voided_at: null, qty: 1, r: 'damaged' },
  ]
  assert.deepEqual(flagByShift(rows, 2), [{ shift_id: 's1', staff_id: 'p1', count: 3 }], 'more than 2 in one shift; voids do not count')
  assert.deepEqual(flagByShift(rows, 3), [])
  assert.deepEqual(totalsBy(rows, (r) => r.r, (r) => r.qty), [{ key: 'damaged', records: 3, pairs: 4 }, { key: 'other', records: 1, pairs: 1 }])
  assert.equal(cmPhotoPath('writeoffs', 'c1', true), 'test/writeoffs/c1', 'test photos sit under test/ so Reset test data removes them')
  assert.equal(cmPhotoPath('exchanges', 'c1', false), 'exchanges/c1')
  assert.equal(writeoffReasonLabel('failed_patch'), 'Failed patch')
  const short = cmDbError('CM:SHORT_ZONE:display')
  assert.deepEqual(short, { status: 409, error: 'Not enough on display' })
  assert.equal(cmDbError('CM:SHORT_ZONE:back').error, 'Not enough on back')
  assert.doesNotMatch(short.error, /\d/, 'the PT never sees a stock number')
  ok('write-offs and exchanges: sock-only, 1-to-1 pairs, flags, totals, no numbers in refusals')
}

// ── Online exchange "Returned" list (whitelist) ─────────────────────────────
{
  // Bundles, packs, sets and multi-pair SKUs are not single pairs.
  for (const [name, sku] of [
    ['Color Bundle', 'ABLUE'], ['Color Bundle', 'ABLUE9P'], ['Black & White Bundle - Clean White', 'A26X10'],
    ['Hustler Pack - Classic Black', 'A27X3'], ['The Plain Series - Trial Bundle - Aqua Blue', 'TB6'],
    ['Essential Socks Bundle', 'BUNDLE-ES-12'], ['Muslimah Socks Bundle', 'MB-NF1'],
  ] as const) assert.equal(isSinglePairSock(name, sku), false, `${name} ${sku} is not a single pair`)
  for (const [name, sku] of [
    ['Plain Series - Ankle - Black', 'A27'], ['Plain Series - Ankle - Sunset Red', 'A5'],
    ['Run Socks', 'Run-Black-Grey-1P'], ['Two-Tone Series - MX1 Shadow Flame', 'MX1'],
  ] as const) assert.equal(isSinglePairSock(name, sku), true, `${name} ${sku} is a single pair`)

  // Whitelisted groups, in the picker's order.
  const grp: [string, string, string, string | null][] = [
    ['Plain Series - Ankle - Grey Black', 'A18', 'ankle', 'Ankle'],
    ['Plain Series - Half - Black', 'H27', 'half', 'Half'],
    ['Plain Series - Crew - Black', 'C27', 'crew', 'Crew'],
    ['Plain Series - No Show Socks - Classic Black', 'V27', 'no_show', 'No Show'],
    ['Plain Series - For Kids (4YO to 12 YO) - Aqua Blue', 'K1', 'kids', 'Kids'],
    ['Ankle (Offline) - Blueple', 'A52', 'ankle', 'Ankle'],
    ['Half (Offline) - Blueple', 'H52', 'half', 'Half'],
    ['Crew (Offline) - Blueple', 'C52', 'crew', 'Crew'],
    ['Kids (Offline) - Blueple', 'K52', 'kids', 'Kids'],
    ['Xocks Muslimah Socks [100% Non See Through] - Classy Black', 'M6', 'muslimah', 'Muslimah'],
    ['Two-Tone Series - MX1 Shadow Flame', 'MX1', 'ankle', 'Two-Tone'],
    ['Two-Tone Series - MX25 Gray Clay', 'MX25', 'ankle', 'Two-Tone'],
    ['Raya Series - Corak Green', 'RAYACORALG', 'design', 'Design'],
    ['Merdeka Ke-68 Design Series - Belang', 'DSBELANG', 'design', 'Design'],
  ]
  for (const [name, sku, cat, want] of grp) assert.equal(returnGroup(name, sku, cat), want, `${name} is ${want}`)

  // Everything else is out.
  const out: [string, string, string][] = [
    ['[FREE 2 Pairs] - Ankle Black & White', 'AY', 'ankle'],
    ['A17 (FREE)', 'HA17', 'ankle'],
    ['A18 (FREE)', 'FA18', 'ankle'],
    ['A26 (FREE)', 'FA26', 'ankle'],
    ['A27 (FREE)', 'FA27', 'ankle'],
    ['Plain Series - Ankle - Black (FREE)', 'A99', 'ankle'],
    ['(FREE) Xocks Tote Bag', 'TOTE-FREE', 'ankle'],
    ['Patches Socks (LOKAL Jehhh)', 'LOKAL-JEHHH', 'ankle'],
    ['Xocks x Boom+ 2026', 'XOCKS-X-BOOM-2026-LEMON-WHITE-HEXA', 'ankle'],
    ['Local Lagi Boom', 'LOCAL-LAGI-BOOM-BLACK', 'ankle'],
    ['Xocks X Susano', 'XOCKS-X-SUSANO-CLASSIC-GREEN', 'ankle'],
    ['Digi Camo Series', 'DIGI-CAMO-SERIES-BLACK-CAMO', 'ankle'],
    ['Performance Running Socks', 'Run-Black-Grey-1P', 'ankle'],
    ['Ching Chong Series', 'CNY25CAT', 'ankle'],
    ['The Merdeka Ke-67', 'MDK-67-ALL', 'ankle'],
    ['Raya Socks 2026 - Hijau Lebaran', 'RAYA26G', 'ankle'],
    ['The Plain Series - Trial Bundle - Aqua Blue', 'TB6', 'ankle'],
    ['Ankle (Offline) - Blueple Bundle', 'A52X3', 'ankle'],
  ]
  for (const [name, sku, cat] of out) assert.equal(returnGroup(name, sku, cat), null, `${name} is not on the Returned list`)

  assert.equal(colourName('Plain Series - Ankle - Grey Black'), 'Grey Black')
  assert.equal(colourName('Ankle (Offline) - Blueple'), 'Blueple')
  assert.equal(colourName('Two-Tone Series - MX1 Shadow Flame'), 'Shadow Flame')
  assert.equal(colourName('Local Lagi Boom'), 'Local Lagi Boom')

  // One tile per SKU code: the CM-listed product wins, else Plain Series. Out-of-list
  // items never appear; order is group order, then code.
  const prods = [
    { id: 'off', sku: 'A51', name: 'Ankle (Offline) - Bright Purple', image_url: null, category: 'ankle' },
    { id: 'plain', sku: 'A51', name: 'Plain Series - Ankle - Bright Purple', image_url: null, category: 'ankle' },
    { id: 'off2', sku: 'A52', name: 'Ankle (Offline) - Blueple', image_url: null, category: 'ankle' },
    { id: 'plain2', sku: 'A52', name: 'Plain Series - Ankle - Blueple', image_url: null, category: 'ankle' },
    { id: 'b1', sku: 'A27X10', name: 'Black & White Bundle - Classic Black', image_url: null, category: 'ankle' },
    { id: 'c1', sku: 'C27', name: 'Plain Series - Crew - Classic Black', image_url: null, category: 'crew' },
    { id: 'col', sku: 'AX1', name: 'Xocks x Luwis - Socks', image_url: null, category: 'ankle' },
    { id: 'pt', sku: 'PATCHES', name: '(RM4) Per Patches', image_url: null, category: 'ankle' },
    { id: 'free', sku: 'AX', name: '[1 Pair FREE] Ankle Classy Black', image_url: null, category: 'ankle' },
    { id: 'mx', sku: 'MX1', name: 'Two-Tone Series - MX1 Shadow Flame', image_url: null, category: 'ankle' },
    { id: 'ds', sku: 'DSHEY', name: 'Merdeka Ke-68 Design Series - Hey', image_url: null, category: 'design' },
    { id: 'm1', sku: 'M1', name: 'Xocks Muslimah Socks [100% Non See Through] - Light Beige', image_url: null, category: 'muslimah' },
    { id: 'ch', sku: 'CNY25CAT', name: 'Ching Chong Series', image_url: null, category: 'ankle' },
  ]
  const picked = pickReturnable(prods, new Set(['off2']))
  assert.deepEqual(picked.map((p) => p.id), ['plain', 'off2', 'c1', 'm1', 'mx', 'ds'], 'group order (Ankle, Crew, Muslimah, Two-Tone, Design), then code')
  assert.equal(picked.find((p) => p.sku === 'A52')?.id, 'off2', 'the product CM sells wins')
  assert.equal(picked.find((p) => p.sku === 'A51')?.id, 'plain', 'Plain Series wins when CM does not sell the other')
  ok('online exchange: whitelist of single-pair socks, one tile per colour code, grouped by type')
}

// ── Not on the shift (e.g. back after a handover) ─────────────────────────────
{
  const shift = { id: 's', staff_id: 'owner', staff_name: 'Test 2', opening_float: 200, started_at: '', mine: true, helpers: [{ staff_id: 'help', staff_name: 'Helper' }] }
  assert.equal(shiftRole(null, 'x'), 'no_shift')
  assert.equal(shiftRole(shift, 'owner'), 'owner')
  assert.equal(shiftRole(shift, 'help'), 'helper')
  assert.equal(shiftRole(shift, 'left'), 'not_on_shift', 'the outgoing PT signing back in is not on the shift')
  assert.equal(shiftRole(shift, null), 'not_on_shift')
  const refused = cmDbError('CM:NOT_ON_SHIFT:')
  assert.equal(refused.status, 409)
  assert.ok(isNotOnShiftRefusal(refused.error), 'the server message is recognised in the Sync list')
  assert.ok(!isNotOnShiftRefusal(cmDbError('CM:HANDOVER_PENDING:').error))
  assert.ok(!isNotOnShiftRefusal(undefined))
  assert.equal(queuedStaffId({ kind: 'sale', payload: { staff_id: 'left' } as never }), 'left')
  assert.equal(queuedStaffId({ kind: 'end_shift', payload: { outgoing_staff_id: 'owner' } as never }), 'owner')
  assert.equal(notOnShiftNotice('Test PT'), 'Rung up by Test PT after they left the shift. It is sent to the admin to sort out. Nothing is lost.')
  assert.ok(!/remove/i.test(notOnShiftNotice('X')), 'a PT is never told to remove an item')
  ok('not on shift: role, Sync list recognition and notice')
}

// ── Parked sync items (dead queue items go to the admin; a PT never deletes one) ──
{
  const noShift = cmDbError('CM:NO_OPEN_SHIFT:')
  const notOn = cmDbError('CM:NOT_ON_SHIFT:')
  const mode = cmDbError('CM:MODE_MISMATCH:')
  assert.equal(parkableRefusal(noShift.status, noShift.error), 'NO_OPEN_SHIFT')
  assert.equal(parkableRefusal(notOn.status, notOn.error), 'NOT_ON_SHIFT')
  assert.equal(parkableRefusal(mode.status, mode.error), 'MODE_MISMATCH')
  for (const code of ['HANDOVER_PENDING', 'SHORT_BACK', 'ALREADY_VOIDED', 'NOT_LIVE', 'RECOUNT_MISMATCH']) {
    const m = cmDbError(`CM:${code}:`)
    assert.equal(parkableRefusal(m.status, m.error), null, `${code} is not parked`)
  }
  assert.equal(parkableRefusal(400, noShift.error), null, 'only a 409 is parked')
  assert.equal(parkableRefusal(409, undefined), null)
  assert.equal(refusalKind(noShift.status, noShift.error), 'park')
  assert.equal(refusalKind(401, noShift.error), 'signin', 'sign-in still comes first')
  assert.equal(refusalKind(503, noShift.error), 'retry')
  assert.equal(cmDbError('CM:STILL_SENDABLE:').error, STILL_SENDABLE_MESSAGE)
  for (const c of ['NO_OPEN_SHIFT', 'NOT_ON_SHIFT', 'MODE_MISMATCH'] as const) {
    assert.ok(!/\d/.test(parkingMessage(c)), 'the PT message carries no figures')
  }

  assert.deepEqual(['refill', 'writeoff', 'exchange', 'void', 'incoming'].map(canApplyParked), [true, true, true, true, true])
  assert.equal(canApplyParked('sale'), false, 'a sale is never applied: its money belongs to the closed shift')
  assert.equal(canApplyParked('end_shift'), false)
  assert.equal(discardNoteOk('ok'), false)
  assert.equal(discardNoteOk('1 2 3 4 !!'), false, 'digits and marks are not letters')
  assert.equal(discardNoteOk(' dup '), true)
  assert.equal(discardNoteOk('cash already in drawer, recorded in shift note'), true)
  assert.deepEqual(parkedProductIds({ items: [{ product_id: 'a', qty: 1 }, { product_id: 'b', qty: 2 }] }).sort(), ['a', 'b'])
  assert.deepEqual(parkedProductIds({ product_id: 'w', qty: 1 }), ['w'])
  assert.deepEqual(parkedProductIds({ returned: [{ product_id: 'r' }], given: [{ product_id: 'g' }, { product_id: 'r' }] }).sort(), ['g', 'r'])
  assert.deepEqual(parkedProductIds(null), [])
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1', ['Aina']), 'iPhone · Safari (signed in: Aina)')
  assert.equal(deviceLabel(null, []), 'Device')
  ok('parked sync: which refusals park, PT messages, apply rules, discard note, product lines, device label')
}

const parkChecks = async () => {
  const realFetch = globalThis.fetch
  let lastBody: Record<string, unknown> | null = null
  const answer = (status: number, body: unknown) => {
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      lastBody = init?.body ? JSON.parse(init.body) : null
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch
  }
  const payload: RefillPayload = { client_id: 'c-refill', shift_id: 'closed-shift', staff_id: 'pt-1', items: [{ product_id: 'p', qty: 3 }] }
  const item: QueueItem = { id: 'c-refill', kind: 'refill', payload, shiftId: 'closed-shift', createdAt: 1765867740000, attempts: 0, status: 'pending', summary: 'Refill 3 units (1 SKU)' }
  const park = { code: 'NO_OPEN_SHIFT' as const, message: cmDbError('CM:NO_OPEN_SHIFT:').error }
  try {
    answer(409, { error: park.message })
    const sent = await sendItem('refill', payload)
    assert.equal(sent.ok ? '' : sent.reason, 'park', 'a refill refused NO_OPEN_SHIFT is parked, not left on Retry')

    answer(200, { id: 'parked-1', duplicate: false })
    assert.deepEqual(await parkItem(item, park), { ok: true })
    const body = lastBody as Record<string, unknown> | null
    assert.equal(body?.client_id, 'c-refill')
    assert.equal(body?.staff_id, 'pt-1')
    assert.equal(body?.shift_id, 'closed-shift')
    assert.equal(body?.refusal_code, 'NO_OPEN_SHIFT')
    assert.equal(body?.made_at, 1765867740000, 'the time the PT made it travels with it')
    assert.deepEqual(body?.payload, payload, 'exactly what the phone tried to send')

    answer(200, { duplicate: false })
    const unconfirmed = await parkItem(item, park)
    assert.equal(unconfirmed.ok ? '' : unconfirmed.reason, 'retry', 'no id back = not confirmed: the phone keeps it')

    answer(409, { error: STILL_SENDABLE_MESSAGE })
    const sendable = await parkItem(item, park)
    assert.equal(sendable.ok ? '' : sendable.reason, 'sendable')

    answer(401, { error: 'Sign in with your PIN.' })
    const signin = await parkItem(item, park)
    assert.equal(signin.ok ? '' : signin.reason, 'signin')

    answer(500, { error: 'boom' })
    const retry = await parkItem(item, park)
    assert.equal(retry.ok ? '' : retry.reason, 'retry')
    ok('parked sync: a dead refill is handed over, and only a confirmed park lets the phone let go')
  } finally {
    globalThis.fetch = realFetch
  }
}

parkChecks()
  .then(() => console.log(`\n${passed} CM checks passed`))
  .catch((err) => { console.error(err); process.exit(1) })
