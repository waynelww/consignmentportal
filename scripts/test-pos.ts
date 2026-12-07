// npx tsx scripts/test-pos.ts — pins the Event POS discount and bonus rules.
import assert from 'node:assert/strict'
import { evaluateDiscount, cartTotals, type DiscountLine, type DiscountType } from '../lib/pos/discounts'
import { eligibleAmounts, tierHit, tiersForDay, nextTier } from '../lib/pos/bonus'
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

console.log('test-pos: all passed')
