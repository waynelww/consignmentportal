// npx tsx scripts/test-cm-gift-set.ts — pins the gift set (Sunway) pricing and its report text:
// 1/2/3/4/6 sets with the 3-for price, sets + loose socks with every discount type (the discount
// applies to loose items only; set pairs and set patches never count), the patch is added
// automatically (the PATCHES product, RM0, no design), never priced or counted for addon_free, a
// client price or patch is ignored, a kiosk with gift sets off refuses them, the cash message gift
// line and the admin item text.
import assert from 'node:assert/strict'
import { buildPosProducts, type RawProduct } from '../lib/pos/catalog'
import type { PosDiscount } from '../lib/pos/discounts'
import {
  GIFT_PATCH_NAME, GIFT_SET_MAX, GIFT_SET_OFF_MESSAGE, giftSetTotals, isGiftPairTile, priceCart, priceSale,
  type GiftSetConfig, type GiftSetInput,
} from '../lib/cm/pricing'
import { buildCashMessage } from '../lib/cm/cash-count'
import { describeSaleItems, giftSetsOf } from '../lib/cm/sale-items'
import { cmDbError } from '../lib/cm/errors'

let passed = 0
function check(name: string, fn: () => void) {
  fn(); passed++; console.log(`ok  ${name}`)
}

const raw = (id: string, sku: string, name: string, price: number, category = 'ankle'): RawProduct =>
  ({ id, sku, name, selling_price: price, image_url: null, barcode: null, category })
const patch = raw('patch-id', 'PATCHES', '(RM4) Per Patches', 4)
const tiles = buildPosProducts([
  { product: raw('a', 'A18', 'Plain Series - Grey', 12.9), qty: 50 },
  { product: raw('h', 'H26', 'Plain Series - Half Black', 14.9, 'half'), qty: 50 },
  { product: raw('d', 'D01', 'Design Series - Tapir', 19, 'design'), qty: 50 },
  { product: raw('k', 'K02', 'Kids Series - Blue', 9.9, 'kids'), qty: 0 },
  { product: raw('t', 'TOTE', 'Tote Bag', 15), qty: 50 },
], patch)
const ON: GiftSetConfig = { enabled: true, price: 29, bundle_price: 69 }
const OFF: GiftSetConfig = { ...ON, enabled: false }
const sets = (n: number, pair = 'h'): GiftSetInput[] => Array.from({ length: n }, () => ({ pair_key: pair }))
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`)
  return r as Extract<T, { ok: true }>
}
const d = (id: string, type: PosDiscount['type'], params: Record<string, number>): PosDiscount => ({ id, label: id, type, params, sort: 0 })

check('3 for RM69: 1, 2, 3, 4, 5, 6, 7 sets', () => {
  const want: [number, number, number][] = [[1, 29, 0], [2, 58, 0], [3, 69, 18], [4, 98, 18], [5, 127, 18], [6, 138, 36], [7, 167, 36]]
  for (const [n, total, saving] of want) {
    assert.deepEqual(giftSetTotals(n, ON), { list: n * 29, total, saving }, `${n} sets`)
    const s = ok(priceSale(tiles, [], sets(n), [], null, ON))
    assert.equal(s.total, total); assert.equal(s.gift_set_total, total); assert.equal(s.gift_set_saving, saving)
    assert.equal(s.subtotal, n * 29); assert.equal(s.gift_sets, n); assert.equal(s.pairs, n)
    assert.equal(s.discount_amount, 0)
    assert.equal(s.items.length, n * 2)
  }
})

check('each set is a gift_pair (set price, takes the pair off display) + an automatic gift_patch (PATCHES, RM0, no stock)', () => {
  const s = ok(priceSale(tiles, [], sets(2), [], null, ON))
  const pairs = s.items.filter((i) => i.kind === 'gift_pair')
  const patches = s.items.filter((i) => i.kind === 'gift_patch')
  assert.deepEqual(pairs.map((p) => [p.sku, p.unit_price, p.qty, p.stock_qty, p.is_pair, p.gift_set_no]), [['H26', 29, 1, 1, true, 1], ['H26', 29, 1, 1, true, 2]])
  assert.equal(GIFT_PATCH_NAME, 'Patch (gift set)')
  assert.deepEqual(patches.map((p) => [p.product_id, p.sku, p.name, p.qty, p.unit_price, p.stock_qty, p.is_pair, p.gift_set_no]),
    [['patch-id', 'PATCHES', 'Patch (gift set)', 1, 0, 0, false, 1], ['patch-id', 'PATCHES', 'Patch (gift set)', 1, 0, 0, false, 2]])
})

check('any on-list pair can be a set pair (Ankle, Half, Design, Kids); add-ons and patches cannot', () => {
  assert.ok(isGiftPairTile(tiles.find((t) => t.id === 'a')!))
  assert.ok(isGiftPairTile(tiles.find((t) => t.id === 'd')!))
  assert.ok(isGiftPairTile(tiles.find((t) => t.id === 'k')!), 'stock is checked by the sale, not here')
  assert.equal(isGiftPairTile(tiles.find((t) => t.id === 't')!), false)
  assert.equal(isGiftPairTile(tiles.find((t) => t.id === 'patch-id')!), false)
  for (const bad of ['t', 'patch-id', 'free6patches', 'nope']) {
    const r = priceSale(tiles, [], [{ pair_key: bad }], [], null, ON)
    assert.equal(r.ok, false, bad)
  }
})

check('the patch is never chosen: a patch sent by the phone (old queued sale) is ignored; at most 30 sets', () => {
  const old = [{ pair_key: 'a', patch: 'Tapir' }, { pair_key: 'a', patch: '' }] as unknown as GiftSetInput[]
  const s = ok(priceSale(tiles, [], old, [], null, ON))
  assert.ok(s.items.filter((i) => i.kind === 'gift_patch').every((i) => i.name === GIFT_PATCH_NAME && i.sku === 'PATCHES'))
  assert.ok(priceSale(tiles, [], sets(GIFT_SET_MAX), [], null, ON).ok)
  assert.equal(priceSale(tiles, [], sets(GIFT_SET_MAX + 1), [], null, ON).ok, false)
})

check('no PATCHES product on the till: a gift set is refused', () => {
  const noPatch = buildPosProducts([{ product: raw('a', 'A18', 'Plain Series - Grey', 12.9), qty: 50 }], null)
  const r = priceSale(noPatch, [], [{ pair_key: 'a' }], [], null, ON)
  assert.equal(r.ok, false)
})

check('gift sets off (Central Market): refused with GIFT_SET_OFF; loose sales unchanged', () => {
  const r = priceSale(tiles, [{ key: 'a', qty: 1 }], sets(1), [], null, OFF)
  assert.equal(r.ok, false)
  if (r.ok) return
  assert.equal(r.code, 'GIFT_SET_OFF'); assert.equal(r.error, GIFT_SET_OFF_MESSAGE)
  assert.equal(priceSale(tiles, [], sets(1), [], null, null).ok, false)
  const loose = ok(priceSale(tiles, [{ key: 'a', qty: 2 }], [], [], null, OFF))
  const old = ok(priceCart(tiles, [{ key: 'a', qty: 2 }], [], null))
  assert.equal(loose.total, old.total); assert.equal(loose.gift_sets, 0); assert.equal(loose.gift_set_saving, 0)
  assert.equal(priceSale(tiles, [], [], [], null, ON).ok, false, 'empty cart')
})

check('the server ignores any price the phone sends', () => {
  const tampered = [{ pair_key: 'h', patch: 'Tapir', price: 1, unit_price: 0, total: 1, patch_price: 4 }] as unknown as GiftSetInput[]
  const s = ok(priceSale(tiles, [], tampered, [], null, ON))
  assert.equal(s.total, 29); assert.equal(s.items[0].unit_price, 29); assert.equal(s.items[1].unit_price, 0)
})

// Every discount type: 2 loose A18 (12.90) + 3 sets. The discount is what it would be on the
// 2 loose pairs alone; the 3 set pairs never count and never get it.
const LOOSE = [{ key: 'a', qty: 2 }]
const DISCOUNTS: [PosDiscount, number | null][] = [
  [d('free2', 'free_cheapest', { min_pairs: 2, free: 1 }), 12.9],
  [d('free3', 'free_cheapest', { min_pairs: 3, free: 1 }), null], // 2 loose pairs: set pairs don't make it 3
  [d('pct', 'percent', { pct: 10 }), 2.58],
  [d('ftp', 'free_then_percent', { min_pairs: 2, free: 1, pct: 10 }), 14.19],
  [d('bundle2', 'bundle_price', { pairs: 2, price: 20 }), 5.8],
  [d('bundle3', 'bundle_price', { pairs: 3, price: 30 }), null],
  [d('group', 'group_percent', { pct: 10 }), null], // set pair D01 is Design: still not discounted
  [d('perpair', 'per_pair_off', { amount: 2, unit_price: 12.9 }), 4],
]
check('sets + loose socks with each discount type: loose only discounted, set pairs never counted', () => {
  for (const [disc, amount] of DISCOUNTS) {
    const setPairs: GiftSetInput[] = [{ pair_key: 'a' }, { pair_key: 'd' }, { pair_key: 'h' }]
    const s = ok(priceSale(tiles, LOOSE, setPairs, [disc], disc.id, ON))
    const alone = ok(priceCart(tiles, LOOSE, [disc], disc.id))
    assert.equal(s.discount_amount, alone.discount_amount, disc.id)
    assert.equal(s.discount_amount, amount ?? 0, disc.id)
    assert.equal(s.discount_id, amount == null ? null : disc.id, disc.id)
    assert.equal(s.loose_subtotal, 25.8)
    assert.equal(s.subtotal, 25.8 + 87)
    assert.equal(s.gift_set_total, 69); assert.equal(s.gift_set_saving, 18)
    assert.equal(s.total, Math.round((25.8 - (amount ?? 0) + 69) * 100) / 100, disc.id)
    assert.equal(s.pairs, 5)
  }
})

check('group_percent on loose Design socks still works next to sets', () => {
  const disc = d('group', 'group_percent', { pct: 10 })
  const s = ok(priceSale(tiles, [{ key: 'd', qty: 1 }], sets(1, 'd'), [disc], 'group', ON))
  assert.equal(s.discount_amount, 1.9); assert.equal(s.total, 19 - 1.9 + 29)
})

check('the automatic set patch is never priced and never counts for addon_free', () => {
  const addon = d('addon', 'addon_free', { patches: 2 })
  // 1 loose patch + 3 set patches: still only 1 paid patch, so addon_free does not qualify.
  const one = ok(priceSale(tiles, [{ key: 'a', qty: 1 }, { key: 'patch-id', qty: 1 }], sets(3), [addon], 'addon', ON))
  assert.equal(one.discount_amount, 0); assert.equal(one.discount_id, null)
  assert.equal(one.total, 12.9 + 4 + 69)
  // 2 loose patches qualify (RM8 off), the set patches add nothing.
  const two = ok(priceSale(tiles, [{ key: 'patch-id', qty: 2 }], sets(2), [addon], 'addon', ON))
  assert.equal(two.discount_amount, 8); assert.equal(two.total, 58)
  assert.ok(two.items.filter((i) => i.kind === 'gift_patch').every((i) => i.unit_price === 0))
})

check('a discount on a sale with only gift sets gives nothing', () => {
  for (const [disc] of DISCOUNTS) {
    const s = ok(priceSale(tiles, [], sets(3), [disc], disc.id, ON))
    assert.equal(s.discount_amount, 0, disc.id); assert.equal(s.total, 69)
  }
})

check('the kiosk price settings drive the totals (admin can change them)', () => {
  const cfg = { ...ON, price: 35, bundle_price: 90 }
  assert.deepEqual(giftSetTotals(4, cfg), { list: 140, total: 125, saving: 15 })
  const s = ok(priceSale(tiles, [], sets(4), [], null, cfg))
  assert.equal(s.items[0].unit_price, 35); assert.equal(s.total, 125)
})

check('cash message: "Gift sets: N" only when given; Central Market text unchanged', () => {
  const base = { kind: 'closing' as const, businessDay: '2027-01-01', breakdown: { n50: 1 }, kioskName: 'Sunway Pyramid' }
  const without = buildCashMessage(base)
  assert.ok(!without.includes('Gift sets'))
  const withSets = buildCashMessage({ ...base, giftSets: 4 })
  assert.equal(withSets, `${without}\nGift sets: 4`)
  assert.ok(buildCashMessage({ ...base, giftSets: 0 }).endsWith('Gift sets: 0'))
})

check('admin item text: one line per set, then the loose items', () => {
  const items = [
    { sku: 'A18', name: 'Plain', kind: 'stock', qty: 2 },
    { sku: 'H26', name: 'Half', kind: 'gift_pair', qty: 1, gift_set_no: 2 },
    { sku: 'PATCHES', name: 'Patch (gift set)', kind: 'gift_patch', qty: 1, gift_set_no: 2 },
    { sku: 'D01', name: 'Design', kind: 'gift_pair', qty: 1, gift_set_no: 1 },
    { sku: 'PATCHES', name: 'Patch (gift set)', kind: 'gift_patch', qty: 1, gift_set_no: 1 },
  ]
  assert.deepEqual(giftSetsOf(items), [{ no: 1, pair: 'D01' }, { no: 2, pair: 'H26' }])
  assert.equal(describeSaleItems(items), 'Gift set 1 · D01 + 1 patch, Gift set 2 · H26 + 1 patch, A18×2')
  assert.equal(describeSaleItems(items, { sep: '; ', withKind: true }),
    'Gift set 1 · D01 + 1 patch; Gift set 2 · H26 + 1 patch; A18 x2 (stock)')
})

check('SQL refusals map to BM/EN messages', () => {
  const off = cmDbError('CM:GIFT_SET_OFF: sunway', 'Central Market')
  assert.equal(off.status, 403); assert.match(off.error, /tak dijual/); assert.match(off.error, /not sold/)
  const bad = cmDbError('CM:GIFT_SET_INVALID: price', 'Sunway Pyramid')
  assert.equal(bad.status, 400)
})

console.log(`\n${passed} gift set checks passed`)
