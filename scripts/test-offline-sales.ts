// npx tsx scripts/test-offline-sales.ts — offline sales rules. Pure: invented data, no database.
import assert from 'node:assert/strict'
import { allocate, buildFacts, paymentOf, shopifySaleSen, type RawFacts, type ShopifyRow } from '../lib/offline-sales/facts'
import { presetRange, previousPeriod } from '../lib/offline-sales/periods'
import { notLinked, summarise, withShopifyPayments } from '../lib/offline-sales/summary'

let n = 0
const test = (name: string, fn: () => void) => { fn(); n++; console.log(`ok - ${name}`) }

const P = [
  { id: 'p-a1', sku: 'A1', name: 'Plain Series - Ankle - Test Black', category: 'ankle', image_url: null },
  { id: 'p-c2', sku: 'C2', name: 'Plain Series - Crew - Test White', category: 'crew', image_url: 'https://cdn.shopify.com/x.png' },
  { id: 'p-pt', sku: 'Patches', name: '(RM4) Per Patches', category: 'ankle', image_url: null },
  { id: 'p-de', sku: 'TESTDESIGN', name: 'Test Design Sock', category: 'design', image_url: null },
]
const CMLOC = { location_id: 'loc-cm', location_name: 'Central Market (Kiosk)' }
const order = (o: Partial<ShopifyRow> & { id: string; day: string; amount: number; hour?: number }): ShopifyRow => ({
  name: `#${o.id}`, processed_at: `${o.day}T${String((o.hour ?? 12) - 8).padStart(2, '0')}:10:00Z`, processed_date_myt: o.day, ...CMLOC,
  gross_sales: o.amount, discounts: 0, shipping: 0, total_refunded: 0, current_total: o.amount,
  shopify_order_items: [{ sku: 'A1', title: 'Ankle (Offline)', quantity: 1, current_quantity: 1, line_revenue: o.amount }], ...o,
})
const cm = (id: string, day: string, total: number, x: object = {}) => ({
  id, sale_no: 1, business_day: day, created_at: `${day}T04:30:00+00:00`, payment_method: 'cash', total, voided_at: null, void_reason: null,
  staff: { id: 's1', name: 'Test PT One' }, cm_sale_items: [{ product_id: 'p-a1', sku: 'A1', name: P[0].name, qty: 2, unit_price: 13.99, is_pair: true }], ...x,
})
const pos = (id: string, ev: string, day: string, total: number, x: object = {}) => ({
  id, event_id: ev, sale_no: 1, event_day: day, created_at: `${day}T10:00:00+00:00`, payment_method: 'qr', total, voided_at: null, void_reason: null,
  staff: { id: 's9', name: 'Test PT Two' }, pos_sale_items: [{ product_id: 'p-c2', sku: 'C2', name: P[1].name, qty: 1, unit_price: total, is_pair: true }], ...x,
})
const store = (id: string, sid: string, day: string, total: number, group: string | null = null) => ({
  id, store_id: sid, product_id: 'p-c2', quantity: 1, total_amount: total, payment_method: 'cash', sale_date: day, sale_group_id: group, store: { store_code: sid, store_name: `Store ${sid}` },
})
const base = (x: Partial<RawFacts> = {}): RawFacts => ({ products: P, events: [], history: [], cm: [], pos: [], shopify: [], stores: [], testStoreIds: new Set(), exchanges: [], ...x })
const NOW = new Date('2026-12-30T01:00:00Z') // 9:00 am MYT
const total = (raw: RawFacts, from = '2026-12-01', to = '2026-12-31', scope = '') => summarise({ facts: buildFacts(raw), from, to, now: NOW, scope })

test('Central Market: Shopify to 28 Dec, the till from 29 Dec, never both', () => {
  const raw = base({
    shopify: [order({ id: '1', day: '2026-12-28', amount: 100 }), order({ id: '2', day: '2026-12-29', amount: 40 })],
    cm: [cm('a', '2026-12-28', 7), cm('b', '2026-12-29', 50)],
  })
  const s = total(raw)
  assert.equal(s.rm, 150)
  assert.equal(s.places.length, 1)
  assert.equal(s.places[0].label, 'Central Market')
  assert.deepEqual(s.not_counted.map((x) => [x.reason, x.count, x.rm]).sort(), [['shopify_after_till', 1, 40], ['till_before_start', 1, 7]])
})
test('voided till sales leave the total and are listed', () => {
  const s = total(base({ cm: [cm('a', '2026-12-29', 20), cm('b', '2026-12-29', 30, { voided_at: '2026-12-29T05:00:00Z', void_reason: 'wrong size' })] }))
  assert.equal(s.rm, 20); assert.equal(s.sales, 1)
  assert.deepEqual(s.issues.map((i) => [i.kind, i.rm, i.note]), [['void', 30, 'wrong size · Test PT One']])
})
test('test events (not in the events list) and test stores never count', () => {
  const s = total(base({ events: [{ id: 'e1', name: 'Fair', start_date: '2026-12-05', end_date: '2026-12-06', shopify_location_id: null }], pos: [pos('x', 'e1', '2026-12-05', 25), pos('y', 'practice', '2026-12-05', 999)], stores: [store('1', 'S1', '2026-12-05', 10), store('2', 'T1', '2026-12-05', 500)], testStoreIds: new Set(['T1']) }))
  assert.equal(s.rm, 35)
})
test('an event day on the Event POS ignores Shopify at that event; other days still count Shopify', () => {
  const events = [{ id: 'e1', name: 'Fair', start_date: '2026-12-05', end_date: '2026-12-06', shopify_location_id: 'loc-a' }]
  const at = { location_id: 'loc-a', location_name: 'Event A' }
  const s = total(base({ events, pos: [pos('x', 'e1', '2026-12-05', 25)], shopify: [order({ id: '1', day: '2026-12-05', amount: 60, ...at }), order({ id: '2', day: '2026-12-06', amount: 15, ...at }), order({ id: '3', day: '2026-12-20', amount: 8, ...at })] }))
  assert.equal(s.rm, 48)
  assert.deepEqual(s.places.map((p) => [p.label, p.rm]), [['Fair', 40], ['Event A (Shopify, not named)', 8]])
  assert.equal(s.not_counted[0].rm, 60)
})
test('past events get their name from the event history', () => {
  const history = [{ id: 'h1', event_id: null, name: 'Old Bazaar', shopify_location_id: 'loc-b', shopify_from: '2026-12-01', shopify_to: '2026-12-03' }]
  const s = total(base({ history, shopify: [order({ id: '1', day: '2026-12-02', amount: 9, location_id: 'loc-b', location_name: 'Event B' })] }))
  assert.equal(s.places[0].label, 'Old Bazaar')
})
test('Shopify refunds: kept amount is the lower of current total and original less refunds', () => {
  const o = { gross_sales: 50, discounts: 10, shipping: 0, total_refunded: 15, current_total: 40 }
  assert.equal(shopifySaleSen(o), 2500)
  assert.equal(shopifySaleSen({ ...o, current_total: 20 }), 2000)
  const s = total(base({ shopify: [order({ id: '1', day: '2026-12-02', amount: 40, total_refunded: 40, current_total: 0 })] }))
  assert.equal(s.sales, 0); assert.equal(s.issues[0].kind, 'refund'); assert.equal(s.issues[0].rm, 40)
})
test('stores: one sale per checkout, folded into one row, opened by scope', () => {
  const raw = base({ stores: [store('1', 'S1', '2026-12-05', 10, 'g'), store('2', 'S1', '2026-12-05', 12.5, 'g'), store('3', 'S2', '2026-12-06', 5)] })
  const s = total(raw)
  assert.equal(s.sales, 2); assert.deepEqual(s.places.map((p) => [p.key, p.places, p.rm]), [['stores', 2, 27.5]])
  const all = total(raw, undefined, undefined, 'stores')
  assert.deepEqual(all.places.map((p) => [p.label, p.rm]), [['Store S1', 22.5], ['Store S2', 5]])
  assert.equal(total(raw, undefined, undefined, 'store:S2').rm, 5)
  assert.equal(s.untimed_rm, 27.5); assert.equal(s.hours.length, 0)
})
test('discounts are shared over the items, so items add up to the sales exactly', () => {
  const items = [{ product_id: 'p-a1', sku: 'A1', name: P[0].name, qty: 3, unit_price: 13.99, is_pair: true }, { product_id: 'p-c2', sku: 'C2', name: P[1].name, qty: 2, unit_price: 15.99, is_pair: true }, { product_id: 'p-pt', sku: 'Patches', name: 'FREE 6 Patches', qty: 1, unit_price: 0, is_pair: false }]
  const s = total(base({ cm: [cm('a', '2026-12-29', 55.55, { cm_sale_items: items })] }))
  assert.equal(Math.round(s.types.reduce((a, t) => a + t.rm, 0) * 100), 5555)
  assert.equal(s.pairs, 5)
  assert.deepEqual(s.types.map((t) => t.key).sort(), ['ankle', 'crew', 'patches'])
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33])
  assert.deepEqual(allocate(5, [0, 0]), [3, 2])
})
test('every cut of the numbers adds up to the total', () => {
  const raw = base({
    events: [{ id: 'e1', name: 'Fair', start_date: '2026-12-05', end_date: '2026-12-06', shopify_location_id: null }],
    cm: [cm('a', '2026-12-29', 33.33), cm('b', '2026-12-30', 12.01, { payment_method: 'card' })], pos: [pos('x', 'e1', '2026-12-05', 25.5)],
    shopify: [order({ id: '1', day: '2026-12-28', amount: 99.95 })], stores: [store('1', 'S1', '2026-12-05', 10.1)],
  })
  const s = total(raw); const c = (v: number) => Math.round(v * 100)
  const t = c(s.rm)
  assert.equal(t, 18089)
  assert.equal(s.chart.reduce((a, b) => a + c(b.counter) + c(b.event) + c(b.store), 0), t)
  assert.equal(s.places.reduce((a, b) => a + c(b.rm), 0), t)
  assert.equal(s.types.reduce((a, b) => a + c(b.rm), 0), t)
  assert.equal(Object.values(s.payments).reduce((a, b) => a + c(b), 0), t)
  assert.equal(s.hours.reduce((a, b) => a + c(b.rm), 0) + c(s.untimed_rm), t)
  assert.equal(s.staff.reduce((a, b) => a + c(b.rm), 0) + c(s.no_staff_rm), t)
})
test('hours are Malaysia time; staff and days are counted', () => {
  const s = total(base({ cm: [cm('a', '2026-12-29', 10), cm('b', '2026-12-30', 10)] }))
  assert.deepEqual(s.hours.map((h) => [h.hour, h.sales]), [[12, 2]])
  assert.deepEqual(s.staff.map((x) => [x.name, x.sales, x.days, x.pairs]), [['Test PT One', 2, 2, 4]])
})
test('previous period', () => {
  assert.deepEqual(previousPeriod('2026-12-30', '2026-12-30'), { from: '2026-12-23', to: '2026-12-23' })
  assert.deepEqual(previousPeriod('2026-12-24', '2026-12-30'), { from: '2026-12-17', to: '2026-12-23' })
  assert.deepEqual(previousPeriod('2026-12-01', '2026-12-30'), { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual(previousPeriod('2026-12-01', '2026-12-10'), { from: '2026-11-01', to: '2026-11-10' })
  assert.deepEqual(previousPeriod('2026-11-01', '2026-11-30'), { from: '2026-10-01', to: '2026-10-31' })
  assert.deepEqual(previousPeriod('2027-03-01', '2027-03-30'), { from: '2027-02-01', to: '2027-02-28' })
  assert.deepEqual(previousPeriod('2027-01-01', '2027-01-31'), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(presetRange('last_month', '2027-01-01'), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(presetRange('7d', '2026-12-30'), { from: '2026-12-24', to: '2026-12-30' })
})
test('today is compared only up to the same time of day', () => {
  const s = summarise({ facts: buildFacts(base({ shopify: [order({ id: '1', day: '2026-12-23', amount: 10, hour: 8 }), order({ id: '2', day: '2026-12-23', amount: 90, hour: 20 })], cm: [cm('a', '2026-12-30', 5)] })), from: '2026-12-30', to: '2026-12-30', now: NOW })
  assert.equal(s.until, '09:00'); assert.equal(s.prev_rm, 10); assert.equal(s.rm, 5)
})
test('payment names, and Shopify days filled in from Shopify', () => {
  assert.deepEqual(['cash', 'QR Payment', 'Card Payment', '', 'Voucher'].map(paymentOf), ['cash', 'qr', 'card', 'unknown', 'other'])
  const facts = buildFacts(base({ shopify: [order({ id: '1', day: '2026-12-28', amount: 10 }), order({ id: '2', day: '2026-12-28', amount: 4 })] }))
  const s = summarise({ facts: withShopifyPayments(facts, new Map([['1', 'qr' as const]])), from: '2026-12-28', to: '2026-12-28', now: NOW })
  assert.deepEqual([s.payments.qr, s.payments.unknown], [10, 4])
})
test('event target shows only when the period covers the event', () => {
  const events = [{ id: 'e1', name: 'Fair', start_date: '2026-12-05', end_date: '2026-12-06', shopify_location_id: null }]
  const facts = buildFacts(base({ events, pos: [pos('x', 'e1', '2026-12-05', 25)] }))
  const eventTargets = { e1: { rm: 100, from: '2026-12-05', to: '2026-12-06' } }
  assert.equal(summarise({ facts, from: '2026-12-01', to: '2026-12-31', now: NOW, eventTargets }).places[0].target, 100)
  assert.equal(summarise({ facts, from: '2026-12-05', to: '2026-12-05', now: NOW, eventTargets }).places[0].target, undefined)
})
test('Sunway Pyramid on the Event POS shows as a counter; missing places are listed', () => {
  const s = total(base({ events: [{ id: 'e2', name: 'Sunway Pyramid pushcart', start_date: '2026-12-29', end_date: null, shopify_location_id: null }], pos: [pos('x', 'e2', '2026-12-29', 25)] }))
  assert.equal(s.places[0].group, 'counter')
  assert.deepEqual(notLinked(['Sunway Pyramid pushcart']).map((x) => x.label), ['Isetan', 'Outright stores'])
})
test('long periods use weeks, then months', () => {
  assert.equal(total(base(), '2026-10-01', '2026-12-31').bucket, 'week')
  assert.equal(total(base(), '2026-01-01', '2026-12-31').chart.length, 12)
})
console.log(`\n${n} passed`)
