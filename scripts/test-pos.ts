// npx tsx scripts/test-pos.ts — pins the Event POS discount and bonus rules.
import assert from 'node:assert/strict'
import { evaluateDiscount, cartTotals, type DiscountLine, type DiscountType } from '../lib/pos/discounts'
import { eligibleAmounts, tierHit, tiersForDay, nextTier, rmText } from '../lib/pos/bonus'
import { barState, tierFromEligible, firstTierLine } from '../lib/pos/bar'
import { teamGoalAmount, teamGoalStatus, costLines } from '../lib/pos/goal'
import { sellingOpen, sellingOpensText, dayShort } from '../lib/pos/selling'
import { pickMvp, MVP_REWARD, MVP_MIN_DAYS } from '../lib/pos/mvp'
import { buildMeDays, buildLeaderboard, assertNoForbiddenKeys } from '../lib/pos/pt-views'
import { joinForDay, personRows } from '../lib/pos/event-people'
import { readFileSync } from 'node:fs'
import { isAddon, isExcludedFromPos, isPatch, buildPosProducts, remainingFor, chipMatches, POS_CHIPS } from '../lib/pos/catalog'
import { summarisePatches } from '../lib/pos/patches'
import { flagByDay, writeoffChoices, parseFlagThreshold, posWriteoffPhotoPath } from '../lib/pos/writeoffs'
import { posDbError } from '../lib/pos/server'
import { summariseEventLedger } from '../lib/events/stock-ledger'
import { summariseSales, salesDays, eventDayLabel, type SummarySale } from '../lib/pos/sales-summary'
import { summariseProductsSold, summariseDiscounts, typeOfLine, colourOf, type SoldItem, type SoldSale } from '../lib/pos/products-sold'

const plain = (qty: number): DiscountLine => ({ unit_price: 13.99, qty, is_pair: true, is_patch: false, design: false })
const d = (type: DiscountType, params: Record<string, unknown>) => ({ type, params })
const off = (type: DiscountType, params: Record<string, unknown>, lines: DiscountLine[]) => evaluateDiscount(d(type, params), lines).amount

// The brief's check: 5 plain pairs at RM13.99.
const five = [plain(5)]
assert.equal(off('free_cheapest', { min_pairs: 5, free: 1 }, five), 13.99)
assert.equal(off('free_then_percent', { min_pairs: 5, free: 1, pct: 5 }, five), 16.79)
assert.equal(off('free_then_percent', { min_pairs: 5, free: 1, pct: 8 }, five), 18.47)
assert.equal(off('free_then_percent', { min_pairs: 5, free: 1, pct: 10 }, five), 19.59)
assert.equal(off('bundle_price', { pairs: 1, price: 5.99 }, five), 8.0)
assert.equal(off('per_pair_off', { amount: 2, unit_price: 13.99 }, five), 10.0)

// Not qualifying
const three = evaluateDiscount(d('free_cheapest', { min_pairs: 5, free: 1 }), [plain(3)])
assert.equal(three.qualifies, false)
assert.equal(three.note, 'Needs 5 pairs (3 in cart)')

// Cheapest pairs go free; add-ons never count as pairs
const mixed: DiscountLine[] = [
  plain(1),
  { unit_price: 19.99, qty: 1, is_pair: true, is_patch: false, design: true },
  { unit_price: 4, qty: 3, is_pair: false, is_patch: true, design: false },
]
assert.equal(off('free_cheapest', { min_pairs: 2, free: 1 }, mixed), 13.99)
assert.equal(evaluateDiscount(d('free_cheapest', { min_pairs: 3, free: 1 }), mixed).qualifies, false)
assert.equal(off('group_percent', { group: 'design', pct: 50 }, mixed), 10.0) // 19.99 × 50% = 9.995 → 10.00
assert.equal(off('addon_free', { patches: 2 }, mixed), 8)
assert.equal(off('bundle_price', { pairs: 2, price: 24.99 }, mixed), 8.99)
const t = cartTotals(mixed, d('percent', { pct: 10 }))
assert.equal(t.subtotal, 45.98); assert.equal(t.discount_amount, 4.6); assert.equal(t.total, 41.38); assert.equal(t.pairs, 2)

// Catalogue rules
assert.equal(isExcludedFromPos('Special Patches Series - White Kuih'), true)
assert.equal(isExcludedFromPos('Plain Series - Ankle - Black'), false)
assert.equal(isPatch('(RM4) Per Patches'), true)
assert.equal(isPatch('Patches Socks (LOKAL Jehhh) - Tiger'), false)
assert.equal(isPatch('Any Patch Socks'), false)
assert.equal(isAddon('(RM19.90) Xocks Tote Bag'), true)
const raw = (id: string, sku: string, name: string, price: number) => ({ id, sku, name, selling_price: price, image_url: null, barcode: null, category: 'ankle' })
const patchRaw = raw('p1', 'Patches', '(RM4) Per Patches', 4)
const tiles = buildPosProducts([
  { product: raw('p1', 'Patches', '(RM4) Per Patches', 4), qty: 20 }, // a patch stock row is ignored
  { product: raw('p2', 'A1', 'Plain Series - Ankle - Black', 13.99), qty: 3 },
  { product: raw('p3', 'WK', 'Special Patches Series - White Kuih', 19.99), qty: 9 },
  { product: raw('p4', '4FREEPATCHES', 'FREE 6 Patches', 0), qty: 5 },
], patchRaw)
assert.deepEqual(tiles.map((x) => x.id).sort(), ['free10patches', 'free6patches', 'p1', 'p2'])
// Patches: always there, no stock, never run out. Socks keep their event stock.
const free6 = tiles.find((x) => x.id === 'free6patches')!
assert.equal(free6.unlimited, true)
assert.equal(free6.stock_per_unit, 6)
assert.equal(remainingFor(free6, { p1: 300 }, tiles), Infinity)
assert.equal(remainingFor(tiles.find((x) => x.id === 'p1')!, { free10patches: 50 }, tiles), Infinity)
const sock = tiles.find((x) => x.id === 'p2')!
assert.equal(sock.unlimited, false)
assert.equal(remainingFor(sock, { p2: 2 }, tiles), 1)
// No event stock at all: patch tiles are still on the POS.
assert.deepEqual(buildPosProducts([], patchRaw).map((x) => x.id).sort(), ['free10patches', 'free6patches', 'p1'])
// No patch product passed: no patch tiles, even with a patch stock row.
assert.deepEqual(buildPosProducts([{ product: patchRaw, qty: 5 }]).map((x) => x.id), [])
// "Free 1 Set Patch" (2 RM4 patches) still works off the RM4 patch tile.
const patchTile = tiles.find((x) => x.id === 'p1')!
assert.equal(off('addon_free', { patches: 2 }, [{ unit_price: patchTile.price, qty: 2, is_pair: patchTile.is_pair, is_patch: patchTile.is_patch, design: false }]), 8)

// Patches given: RM4 lines = sold, FREE 6 / 10 = free (in patches); voided sales and socks ignored.
const line = (sku: string, qty: number, stock_qty: number, unit_price: number) => ({ sku, qty, stock_qty, unit_price })
assert.deepEqual(summarisePatches([
  { event_day: '2026-12-05', voided_at: null, pos_sale_items: [line('Patches', 3, 3, 4), line('Patches', 1, 10, 0)] },
  { event_day: '2026-12-04', voided_at: null, pos_sale_items: [line('PATCHES', 2, 2, 4), line('Patches', 2, 12, 0), line('A1', 1, 1, 13.99)] },
  { event_day: '2026-12-04', voided_at: '2026-12-04T10:00:00Z', pos_sale_items: [line('Patches', 9, 9, 4)] },
]), {
  days: [{ day: '2026-12-04', sold: 2, free: 12 }, { day: '2026-12-05', sold: 3, free: 10 }],
  sold: 5, free: 22,
})

// Bonus unlock: fixed cost 2,000 + unlock 1,000 → threshold 3,000.
assert.deepEqual(eligibleAmounts([1500, 1400, 300, 50], 2000, 1000), [0, 0, 200, 50])
assert.deepEqual(eligibleAmounts([5000], null, 1000), [0])
const days = [{ position: 0, label: 'Fri', per_person_tier1: 350, per_person_tier2: 500, per_person_tier3: 750 }]
const tiers = tiersForDay('2026-12-04', '2026-12-04', days)
const bonus = { bonus_tier1: 20, bonus_tier2: 50, bonus_tier3: 100 }
assert.deepEqual(tierHit(520, tiers, bonus), { tier: 2, bonus: 50 })
assert.deepEqual(tierHit(100, tiers, bonus), { tier: 0, bonus: 0 })
assert.deepEqual(nextTier(520, tiers), { tier: 3, more: 230 })
assert.equal(tiersForDay('2026-12-04', '2026-12-05', days), null)

// ── Kids (RM11.99) and No Show (RM13.99) ──────────────────────────────────
// Chips: Kids sits right after No Show.
const chipKeys = POS_CHIPS.map((c) => c.key)
assert.equal(chipKeys.indexOf('kids'), chipKeys.indexOf('no_show') + 1)
assert.equal(POS_CHIPS.find((c) => c.key === 'kids')?.label, 'Kids')
const vkTiles = buildPosProducts([
  { product: { id: 'k1', sku: 'K1', name: 'Plain Series - For Kids (4YO to 12 YO) - Aqua Blue', selling_price: 11.99, image_url: null, barcode: null, category: 'kids' }, qty: 4 },
  { product: { id: 'v27', sku: 'V27', name: 'Plain Series - No Show Socks - Classic Black', selling_price: 13.99, image_url: null, barcode: null, category: 'no_show' }, qty: 4 },
  { product: raw('a1', 'A1', 'Plain Series - Ankle - Black', 13.99), qty: 4 },
])
const kidsTile = vkTiles.find((x) => x.id === 'k1')!
const noShowTile = vkTiles.find((x) => x.id === 'v27')!
assert.equal(kidsTile.is_pair, true, 'Kids are pairs')
assert.equal(noShowTile.is_pair, true, 'No Show are pairs')
assert.ok(chipMatches(kidsTile, 'kids') && !chipMatches(kidsTile, 'no_show') && !chipMatches(kidsTile, 'ankle'))
assert.ok(chipMatches(noShowTile, 'no_show') && !chipMatches(noShowTile, 'kids'))
assert.deepEqual(vkTiles.filter((x) => chipMatches(x, 'kids')).map((x) => x.id), ['k1'])
// Discounts: Kids and No Show count as pairs.
const kids = (qty: number): DiscountLine => ({ unit_price: 11.99, qty, is_pair: true, is_patch: false, design: false })
assert.equal(off('free_cheapest', { min_pairs: 5, free: 1 }, [kids(2), plain(3)]), 11.99) // cheapest pair (Kids) free
assert.equal(evaluateDiscount(d('free_cheapest', { min_pairs: 5, free: 1 }), [kids(2), plain(3)]).qualifies, true)
assert.equal(cartTotals([kids(2), plain(1)], null).pairs, 3)
// "RM11.99 per pair" (RM2 off RM13.99 pairs) never touches RM11.99 Kids pairs.
assert.equal(off('per_pair_off', { amount: 2, unit_price: 13.99 }, [kids(3), plain(2)]), 4.0)
assert.equal(evaluateDiscount(d('per_pair_off', { amount: 2, unit_price: 13.99 }), [kids(3)]).qualifies, false)

// Admin Sales section day filter (lib/pos/sales-summary.ts): voided excluded,
// money summed in cents, pairs = is_pair only, patches by the patches rule.
{
  const pr = (qty: number, price = 13.99) => ({ sku: 'A27', qty, stock_qty: qty, unit_price: price, is_pair: true })
  const patch = (qty: number, price = 4) => ({ sku: 'Patches', qty, stock_qty: qty, unit_price: price, is_pair: false })
  const free6 = { sku: 'Patches', qty: 1, stock_qty: 6, unit_price: 0, is_pair: false }
  const sale = (o: Partial<SummarySale>): SummarySale => ({ staff_id: 'a', staff_name: 'Aina', event_day: '2026-11-27', payment_method: 'cash', total: 0, discount_amount: 0, voided_at: null, created_at: '2026-11-27T04:00:00Z', items: [], ...o })
  const sales: SummarySale[] = [
    sale({ total: 0.1, items: [pr(1)], created_at: '2026-11-27T03:00:00Z' }),
    sale({ total: 0.2, payment_method: 'qr', discount_amount: 13.99, items: [pr(2), patch(3), free6], created_at: '2026-11-27T09:15:00Z' }),
    sale({ staff_id: 'b', staff_name: 'Ben', total: 50, payment_method: 'card', items: [pr(4)], created_at: '2026-11-27T05:00:00Z' }),
    sale({ total: 999, items: [pr(9)], voided_at: '2026-11-27T06:00:00Z', created_at: '2026-11-27T10:00:00Z' }), // voided
    sale({ event_day: '2026-11-28', staff_id: 'b', staff_name: 'Ben', total: 27.98, items: [pr(2)], created_at: '2026-11-28T02:00:00Z' }),
    sale({ event_day: '2026-11-29', total: 5, items: [pr(1)], voided_at: '2026-11-29T03:00:00Z' }), // only voided that day
  ]
  assert.deepEqual(salesDays(sales), ['2026-11-27', '2026-11-28'])
  const fri = summariseSales(sales, '2026-11-27')
  assert.equal(fri.total, 50.3) // 0.1 + 0.2 exact (cents)
  assert.equal(fri.sales, 3)
  assert.equal(fri.pairs, 7)
  assert.equal(fri.patches_sold, 3)
  assert.equal(fri.patches_free, 6)
  assert.deepEqual(fri.payments, { cash: 0.1, card: 50, qr: 0.2 })
  assert.equal(fri.discounts, 13.99)
  assert.equal(fri.last_sale_at, '2026-11-27T09:15:00Z') // voided 10:00 sale ignored
  assert.deepEqual(fri.people.map((p) => [p.name, p.sales, p.pairs, p.total]), [['Ben', 1, 4, 50], ['Aina', 2, 3, 0.3]])
  const all = summariseSales(sales)
  assert.equal(all.total, 78.28)
  assert.equal(all.sales, 4)
  assert.deepEqual(all.days, [{ day: '2026-11-27', sales: 3, total: 50.3 }, { day: '2026-11-28', sales: 1, total: 27.98 }])
  assert.equal(all.payments.cash + all.payments.card + all.payments.qr, all.total)
  assert.equal(summariseSales(sales, '2026-11-29').sales, 0)
  assert.equal(eventDayLabel('2026-11-27'), 'Fri 27 Nov')
  assert.equal(eventDayLabel('2026-11-29'), 'Sun 29 Nov')
}

// Products sold by type (admin event page)
{
  const it = (sku: string, name: string, qty: number, unit_price: number, extra: Partial<SoldItem> = {}): SoldItem =>
    ({ sku, name, qty, stock_qty: qty, unit_price, category: null, image_url: null, ...extra })
  // Patch product's category is "ankle": must still be Patches, not Ankle.
  assert.equal(typeOfLine(it('Patches', '(RM4) Per Patches', 2, 4, { category: 'ankle' })), 'patches')
  assert.equal(typeOfLine(it('Patches', 'FREE 6 Patches', 1, 0, { stock_qty: 6 })), 'free6')
  assert.equal(typeOfLine(it('Patches', 'FREE 10 Patches', 2, 0, { stock_qty: 20 })), 'free10')
  assert.equal(typeOfLine(it('A27', 'x', 1, 13.99)), 'ankle')
  assert.equal(typeOfLine(it('V27', 'x', 1, 13.99)), 'no_show')
  assert.equal(typeOfLine(it('K7', 'x', 1, 11.99)), 'kids')
  assert.equal(typeOfLine(it('DSBELANG', 'Design - Belang', 1, 19.99, { category: 'design' })), 'design')
  // Word SKU with category "ankle" is not Ankle (codes only); KHAKIDURIANC31 is not Kids.
  assert.equal(typeOfLine(it('YELLOWCHICKEN', 'Patches Socks - Chicken', 1, 19.99, { category: 'ankle' })), 'other')
  assert.equal(typeOfLine(it('KHAKIDURIANC31', 'x', 1, 19.99)), 'other')
  assert.equal(colourOf('Plain Series - Ankle - Classic Black'), 'Classic Black')
  assert.equal(colourOf('Tote Bag'), 'Tote Bag')

  const sales: SoldSale[] = [
    { event_day: '2026-11-27', voided_at: null, discount_amount: 13.99, items: [
      it('H27', 'Plain Series - Half - Classic Black', 2, 13.99, { image_url: 'h27.jpg' }),
      it('A55', 'Plain Series - Ankle - Grey Green', 1, 13.99),
      it('Patches', '(RM4) Per Patches', 3, 4),
    ] },
    { event_day: '2026-11-28', voided_at: null, discount_amount: 0, items: [
      it('A55', 'We Want Jam x Xocks (Adults) - Grey Green', 1, 13.99, { image_url: 'wwj.jpg' }),
      it('H32', 'Plain Series - Half - Light Yellow', 1, 13.99),
      it('Patches', 'FREE 6 Patches', 1, 0, { stock_qty: 6 }),
    ] },
    { event_day: '2026-11-28', voided_at: '2026-11-28T10:00:00Z', discount_amount: 5, items: [it('C27', 'x', 9, 13.99)] },
  ]
  const all = summariseProductsSold(sales)
  assert.deepEqual(all.types.map((t) => [t.label, t.qty, t.gross]), [
    ['Half', 3, 41.97], ['Patches (RM4)', 3, 12], ['Ankle', 2, 27.98], ['FREE 6 Patches', 1, 0],
  ])
  assert.equal(all.qty, 9); assert.equal(all.gross, 81.95); assert.equal(all.discounts, 13.99)
  const ankle = all.types.find((t) => t.key === 'ankle')!
  assert.deepEqual(ankle.colours.map((c) => [c.sku, c.qty, c.gross]), [['A55', 2, 27.98]]) // same SKU merges
  assert.equal(ankle.image_url, 'wwj.jpg')
  assert.equal(all.types.find((t) => t.key === 'half')!.colours[0].colour, 'Classic Black')
  assert.equal(all.types.find((t) => t.key === 'free6')!.patches, 6)
  assert.equal(Math.round(all.types.reduce((a, t) => a + t.share, 0)), 100)
  // Design socks have word SKUs + category 'design' → Design, not Other.
  assert.equal(typeOfLine(it('RAYAGUCCI', 'Raya Series - Gucci', 1, 19.99, { category: 'design' })), 'design')
  assert.equal(typeOfLine(it('RAYAGUCCI', 'Raya Series - Gucci', 1, 19.99, { category: 'ankle' })), 'other')

  // Combos & discounts used: totals equal the products-sold discount note.
  const ds: SoldSale[] = [
    { event_day: '2026-11-27', voided_at: null, discount_amount: 13.99, discount_label: 'BUY 4 FREE 1', items: [] },
    { event_day: '2026-11-27', voided_at: null, discount_amount: 1.4, discount_label: '10% OFF', items: [] },
    { event_day: '2026-11-28', voided_at: null, discount_amount: 2.8, discount_label: '10% OFF', items: [] },
    { event_day: '2026-11-28', voided_at: null, discount_amount: 0, discount_label: null, items: [] },
    { event_day: '2026-11-28', voided_at: null, discount_amount: 0, discount_label: null, items: [] },
    { event_day: '2026-11-28', voided_at: null, discount_amount: 0, discount_label: null, items: [] },
    { event_day: '2026-11-28', voided_at: '2026-11-28T10:00:00Z', discount_amount: 13.99, discount_label: 'BUY 4 FREE 1', items: [] },
  ]
  const du = summariseDiscounts(ds)
  assert.deepEqual(du.rows.map((r) => [r.label, r.times, r.amount]), [['No discount', 3, 0], ['10% OFF', 2, 4.2], ['BUY 4 FREE 1', 1, 13.99]])
  assert.equal(du.times, 6); assert.equal(du.amount, 18.19)
  assert.equal(du.amount, summariseProductsSold(ds).discounts)
  assert.deepEqual(summariseDiscounts(ds, '2026-11-28').rows.map((r) => [r.label, r.times]), [['No discount', 3], ['10% OFF', 1]])
  assert.equal(summariseDiscounts([{ event_day: 'd', voided_at: null, discount_amount: 2, discount_label: ' ', items: [] }]).rows[0].label, 'Discount (no label)')
  assert.equal(summariseDiscounts(sales).amount, all.discounts)

  const sat = summariseProductsSold(sales, '2026-11-28')
  assert.equal(sat.qty, 3); assert.equal(sat.gross, 27.98); assert.equal(sat.discounts, 0)
}

// ── Event POS damaged-sock write-offs (not sales) ──
{
  const raw = (id: string, sku: string, name: string) => ({ id, sku, name, selling_price: 12.9, image_url: null, barcode: null, category: 'ankle' })
  const patch = raw('p', 'PATCHES', 'Patches')
  const prods = buildPosProducts([
    { product: raw('a', 'A01', 'Plain Series - Ankle - Black'), qty: 4 },
    { product: raw('b', 'A02', 'Plain Series - Ankle - White'), qty: 0 },
    { product: raw('t', 'TOTE', 'Tote Bag'), qty: 5 },
  ], patch)
  const ids = writeoffChoices(prods).map((p) => p.id).sort()
  assert.deepEqual(ids, ['a', 'b'], 'socks only: no patches, no FREE patch tiles, no add-ons')
  assert.equal(posDbError('POS:WRITEOFF_SHORT:').error, 'Not enough stock')
  assert.equal(posDbError('POS:WRITEOFF_SHORT:').status, 409)
  assert.doesNotMatch(posDbError('POS:WRITEOFF_SHORT:').error, /\d/)
  assert.equal(parseFlagThreshold('3'), 3); assert.equal(parseFlagThreshold(null), 2); assert.equal(parseFlagThreshold('x'), 2); assert.equal(parseFlagThreshold(''), 2); assert.equal(parseFlagThreshold('0'), 0)
  assert.equal(posWriteoffPhotoPath('e1', 'c1'), 'writeoffs/e1/c1')
  const w = [
    { event_day: '2026-12-01', staff_id: 'p1', voided_at: null },
    { event_day: '2026-12-01', staff_id: 'p1', voided_at: null },
    { event_day: '2026-12-01', staff_id: 'p1', voided_at: null },
    { event_day: '2026-12-01', staff_id: 'p2', voided_at: null },
    { event_day: '2026-12-02', staff_id: 'p1', voided_at: null },
    { event_day: '2026-12-02', staff_id: 'p1', voided_at: 'x' },
    { event_day: '2026-12-02', staff_id: 'p1', voided_at: 'x' },
  ]
  assert.deepEqual(flagByDay(w, 2), [{ event_day: '2026-12-01', staff_id: 'p1', count: 3 }], 'more than 2 in one day; voids do not count')
  const L = 'loc'
  const led = summariseEventLedger([
    { product_id: 'a', quantity: 10, from_location_id: null, to_location_id: L, reason: 'Event stock added: X' },
    { product_id: 'a', quantity: 2, from_location_id: L, to_location_id: null, reason: 'Event write-off: Damaged / defect' },
    { product_id: 'a', quantity: 1, from_location_id: null, to_location_id: L, reason: 'Event write-off void: wrong sock' },
    { product_id: 'a', quantity: 3, from_location_id: L, to_location_id: null, reason: 'Event POS sale: #1' },
  ], L)
  assert.deepEqual(led.a, { added: 10, soldPos: 3, soldOutside: 0, removed: 0, writtenOff: 1, returned: 0 },
    'write-offs are their own line, never sold or added; a void nets them back')
}


// ── Event POS: part-timer Me/Team, team goal, MVP, selling lock, sign-in log ──

// The Me tab's bar. Fill = total sales of the day; tiers light up from bonus_eligible_amount only.
// Tier lines for KL Bike day 1 (per person): 70 / 150 / 300.
const marks = [70, 150, 300]
assert.equal(rmText(4260), 'RM4,260', 'thousands separator, no decimals for whole ringgit')
assert.equal(rmText(265.5), 'RM265.50', 'cents shown when there are cents')

// Before the team goal: the fill stops at the first tier line, however much is sold.
assert.equal(firstTierLine(marks), 70)
const beforeSmall = barState(40, 0, marks, false)
assert.equal(beforeSmall.fill, 40, 'before the goal, sales under the first line fill normally')
assert.equal(beforeSmall.tier, 0)
const beforeAtLine = barState(70, 0, marks, false)
assert.equal(beforeAtLine.fill, 70, 'before the goal, the fill can sit right up against the first line')
const beforeOver = barState(900, 0, marks, false)
assert.equal(beforeOver.fill, 70, 'before the goal, the fill never passes the first tier line')
assert.equal(beforeOver.tier, 0, 'no bonus-counted sales before the goal: no tier lit')
assert.ok(beforeOver.fillPct < 100, 'the fill stays inside the bar')

// After the team goal: the fill follows total sales, from the first sale.
const afterSome = barState(200, 0, marks, true)
assert.equal(afterSome.fill, 200, 'after the goal the fill follows total sales')
assert.equal(barState(500, 0, marks, true).fill, 500, 'and goes past the first line')
assert.equal(barState(0, 0, marks, true).fill, 0, 'nothing sold: empty bar')

// Goal hit mid-day: total 500, bonus-counted 230 (only the part above the goal line counts).
const midDay = barState(500, 230, marks, true)
assert.equal(midDay.fill, 500, 'total sales drive the fill once the goal is hit')
assert.equal(midDay.tier, 2, 'tier 2 lights from the bonus-counted 230, not from the 500 sold')

// Tiers come only from bonus_eligible_amount, never from total sales.
assert.equal(barState(400, 0, marks, true).tier, 0, 'total 400 with nothing eligible: no tier')
assert.equal(tierFromEligible(70, marks), 1, 'tier 1 at its line')
assert.equal(tierFromEligible(149.99, marks), 1, 'just under tier 2')
assert.equal(tierFromEligible(150, marks), 2)
assert.equal(tierFromEligible(300, marks), 3)
assert.equal(tierFromEligible(9999, marks), 3, 'top tier')
assert.equal(tierFromEligible(0, [0, 0, 0]), 0, 'no tiers set')
// Fill colour follows the tier reached: the same total can show different tiers depending on eligible.
assert.equal(barState(310, 300, marks, true).tier, 3)
assert.equal(barState(310, 100, marks, true).tier, 1)

// Scale: the bar always has room past the last line (for its label).
assert.ok(barState(0, 0, marks, false).top > 300, 'top leaves headroom past tier 3')
assert.ok(barState(900, 900, marks, true).top >= 900, 'after the goal the scale grows to total sales')

// Team goal: fixed_cost + profit_unlock_amount (KL Bike: 3,260 + 1,000).
assert.equal(teamGoalAmount(3260, 1000), 4260, 'team goal = fixed cost + unlock amount')
assert.deepEqual(teamGoalStatus(1000, 4260), { amount: 4260, reached: false, to_go: 3260 }, 'before the goal: RM to go')
assert.deepEqual(teamGoalStatus(4259.99, 4260).reached, false, 'a cent short is not reached')
assert.deepEqual(teamGoalStatus(4260, 4260), { amount: 4260, reached: true, to_go: 0 }, 'at the goal: reached')
assert.deepEqual(teamGoalStatus(9000, 4260), { amount: 4260, reached: true, to_go: 0 }, 'past the goal: reached, nothing to go')
// Team goal agrees with the bonus unlock rule (eligibleAmounts): the first sale that counts is the one that crosses the goal.
assert.deepEqual(eligibleAmounts([4000, 500], 3260, 1000), [0, 240], 'team sales cross the goal inside the second sale')

// Admin cost lines: "Sales needed to cover costs" and "to unlock bonuses" (KL Bike: RM3,260 and RM4,260).
assert.deepEqual(costLines(3260, 1000), { cover: 3260, unlock: 4260 }, 'KL Bike cost lines')
assert.deepEqual(costLines(0, 1000), { cover: 0, unlock: 1000 }, 'no costs: only the unlock amount')

// MVP: one per event, RM100, highest average sales per day, at least 2 days worked.
assert.equal(MVP_REWARD, 100)
assert.equal(MVP_MIN_DAYS, 2)
const mvpPeople = [
  { staff_id: 'a', name: 'Ann', total: 900, days: 1 },      // 900/day but only 1 day: not eligible
  { staff_id: 'b', name: 'Ben', total: 1200, days: 2 },     // 600/day
  { staff_id: 'c', name: 'Cat', total: 1500, days: 3 },     // 500/day
  { staff_id: 'd', name: 'Dan', total: 1000, days: 2 },     // 500/day
]
assert.deepEqual(pickMvp(mvpPeople)?.staff_id, 'b', 'highest average among those with 2+ days; the 1-day person is excluded')
assert.equal(pickMvp(mvpPeople)?.average, 600)
assert.equal(pickMvp([{ staff_id: 'a', name: 'Ann', total: 900, days: 1 }]), null, 'nobody with 2 days: no MVP yet')
assert.equal(pickMvp([]), null, 'no sales: no MVP')
assert.equal(pickMvp([{ staff_id: 'x', name: 'X', total: 800, days: 2 }, { staff_id: 'y', name: 'Y', total: 600, days: 2 }])?.staff_id, 'x', 'higher average wins')
assert.equal(pickMvp([{ staff_id: 'm', name: 'Mia', total: 800, days: 2 }, { staff_id: 'n', name: 'Nur', total: 800, days: 2 }])?.name, 'Mia', 'tie: same average and total, then name')
assert.equal(pickMvp([{ staff_id: 'q', name: 'Q', total: 1000, days: 3 }, { staff_id: 'r', name: 'R', total: 900, days: 3 }])?.staff_id, 'q', 'average is per day worked, not total')

// Selling lock: before the start date, selling is refused (the sale API uses the same rule).
assert.equal(dayShort('2026-12-18'), 'Fri 18 Dec', 'KL Bike start date')
assert.equal(sellingOpen('2026-12-18', '2026-12-17'), false, 'day before start: locked')
assert.equal(sellingOpen('2026-12-18', '2026-12-18'), true, 'start day: open')
assert.equal(sellingOpen('2026-12-18', '2026-12-30'), true, 'later days: open')
assert.equal(sellingOpensText('2026-12-18'), 'Selling opens on Fri 18 Dec', 'banner text')

// Sign-in log: first sign-in of the day wins; with no record, the first sale of the day is used and marked.
const signins = [{ staff_id: 'b', day: '2026-12-18', first_at: '2026-12-18T01:05:00Z' }]
const sales = [
  { staff_id: 'a', staff_name: 'Ann', event_day: '2026-12-18', total: 100, created_at: '2026-12-18T02:30:00Z', voided_at: null },
  { staff_id: 'a', staff_name: 'Ann', event_day: '2026-12-18', total: 50, created_at: '2026-12-18T03:10:00Z', voided_at: null },
  { staff_id: 'b', staff_name: 'Ben', event_day: '2026-12-18', total: 70, created_at: '2026-12-18T04:00:00Z', voided_at: null },
  { staff_id: 'b', staff_name: 'Ben', event_day: '2026-12-18', total: 70, created_at: '2026-12-18T00:30:00Z', voided_at: 'x' },
]
assert.deepEqual(joinForDay('b', '2026-12-18', signins, sales), { at: '2026-12-18T01:05:00Z', source: 'signin' }, 'sign-in record used')
assert.deepEqual(joinForDay('a', '2026-12-18', signins, sales), { at: '2026-12-18T02:30:00Z', source: 'first_sale' }, 'no record: first sale, marked')
assert.equal(joinForDay('a', '2026-12-19', signins, sales), null, 'no sales or sign-in that day: no join')
const nowKL = new Date('2026-12-18T06:05:00Z')  // 14:05 MYT
const rowsAll = personRows({ sales, signins, bonus: [{ staff_id: 'a', day: '2026-12-18', bonus: 20 }], day: 'all', today: '2026-12-18', now: nowKL })
const annAll = rowsAll.find((r) => r.name === 'Ann')!
assert.equal(annAll.total, 150, 'Ann total')
assert.equal(annAll.days, 1, 'Ann worked 1 day')
assert.equal(annAll.average, 150, 'average per day')
assert.equal(annAll.bonus, 20, 'bonus earned summed over the filter')
assert.equal(annAll.hours_on, null, 'hours on only for the single day that is today, not the whole event')
const annToday = personRows({ sales, signins, bonus: [], day: '2026-12-18', today: '2026-12-18', now: nowKL }).find((r) => r.name === 'Ann')!
assert.equal(annToday.hours_on, 3.6, 'today: now (14:05) minus first sale (10:30) is 3.6 h without a sign-in record')
const benToday = personRows({ sales, signins, bonus: [], day: '2026-12-18', today: '2026-12-18', now: nowKL }).find((r) => r.name === 'Ben')!
assert.equal(benToday.hours_on, 5, 'today: now (14:05) minus the sign-in record (09:05 MYT) is 5 h')
assert.equal(benToday.joined_earliest?.source, 'signin', 'Ben joined from the sign-in log')
assert.equal(annToday.joined_earliest?.source, 'first_sale', 'Ann joined from her first sale (no record)')

// Part-timer views: buildMeDays / buildLeaderboard must carry no profit, cost, fixed cost or MVP fields.
const targetDays = [{ position: 0, label: 'Fri 18 Dec', per_person_tier1: 70, per_person_tier2: 150, per_person_tier3: 300 }]
const me = buildMeDays({
  startDate: '2026-12-18', endDate: '2026-12-20', today: '2026-12-18', targetDays,
  bonus: { bonus_tier1: 20, bonus_tier2: 50, bonus_tier3: 100 },
  rows: [{ day: '2026-12-18', total: 300, eligible: 200 }],
})
assert.equal(me.length, 1, 'only days up to today')
assert.equal(me[0].tier, 2, 'RM200 counted: tier 2 (RM150) hit')
assert.equal(me[0].bonus, 50)
assert.equal(me[0].sales, 300)
const meSalesOnly = buildMeDays({
  startDate: '2026-12-18', endDate: '2026-12-20', today: '2026-12-18', targetDays,
  bonus: { bonus_tier1: 20, bonus_tier2: 50, bonus_tier3: 100 },
  rows: [{ day: '2026-12-18', total: 400, eligible: 0 }],
})
assert.equal(meSalesOnly[0].tier, 0, 'RM400 sold but nothing bonus-counted: no tier')
assert.equal(meSalesOnly[0].bonus, 0, 'and no bonus')
assert.equal(meSalesOnly[0].eligible, 0)
assert.equal(meSalesOnly[0].sales, 400)
const board = buildLeaderboard([
  { staff_id: 'a', name: 'Ann', day: '2026-12-18', total: 300 },
  { staff_id: 'b', name: 'Ben', day: '2026-12-18', total: 300 },
  { staff_id: 'b', name: 'Ben', day: '2026-12-19', total: 100 },
  { staff_id: 'c', name: 'Cat', day: '2026-12-18', total: 50 },
], 'all', '2026-12-18')
assert.deepEqual(board.rows.map((r) => [r.rank, r.name, r.sales, r.days, r.average]),
  [[1, 'Ben', 400, 2, 200], [2, 'Ann', 300, 1, 300], [3, 'Cat', 50, 1, 50]], 'whole event: ranked by sales, average = sales ÷ days worked')
assert.equal(board.team_total, 750, 'team total is every sale in scope')
const tied = buildLeaderboard([
  { staff_id: 'a', name: 'Ann', day: '2026-12-18', total: 300 },
  { staff_id: 'b', name: 'Ben', day: '2026-12-18', total: 300 },
  { staff_id: 'c', name: 'Cat', day: '2026-12-18', total: 50 },
], 'today', '2026-12-18')
assert.deepEqual(tied.rows.map((r) => [r.rank, r.name]), [[1, 'Ann'], [1, 'Ben'], [3, 'Cat']], 'equal sales share a rank, next rank skips')
assert.equal(buildLeaderboard([{ staff_id: 'a', name: 'Ann', day: '2026-12-17', total: 999 }], 'today', '2026-12-18').rows.length, 0, 'today scope ignores other days')
const ptResponse = { today: '2026-12-18', selling: { open: true, opens_on: '2026-12-18' }, days: me, team_goal: { amount: 4260, reached: false, to_go: 3260 }, leaderboard: board.rows, team_total: board.team_total }
assert.doesNotThrow(() => assertNoForbiddenKeys(ptResponse), 'PT responses carry no profit, cost, fixed cost or MVP fields')
assert.throws(() => assertNoForbiddenKeys({ event_profit: 1 }), 'the guard catches a profit field')
assert.throws(() => assertNoForbiddenKeys({ days: [{ fixed_cost: 3260 }] }), 'the guard catches a nested fixed cost')
assert.throws(() => assertNoForbiddenKeys({ mvp: { name: 'Ann' } }), 'the guard catches an MVP field')

// The PT API routes must not name the banned fields in code (comments are ignored).
const ptRoutes = ['state', 'me', 'team', 'my-sales', 'catalog', 'sale', 'login', 'writeoff']
for (const r of ptRoutes) {
  const src = readFileSync(`app/api/pos/[eventId]/${r}/route.ts`, 'utf8')
    .split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
  assert.doesNotMatch(src, /profit|fixed_cost|\bmvp\b|unlock|event_costs|\bcosts?\b/i, `app/api/pos/[eventId]/${r} must not name profit, costs, unlock or MVP`)
}

console.log('test-pos: all passed')
