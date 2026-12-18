// Tests for the order tracker's pure rules (no database, no network).
// Run: npx tsx scripts/test-order-tracker.ts
// The database half (re-runs, one open case per type, RLS, parse failures) is
// scripts/test-order-tracker-db.ts, which needs the local test stack.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  mapScanLabel, parseErrorLog, parseLoginPage, parseOrderList, parseOrderSearchForm, parseTracking, signInResult,
} from '../lib/flexship/parse'
import { redactSecrets } from '../lib/flexship/config'
import { computeStage, deliveryDue, expectedCases, labelDue, pickupDue, regionForState, type StageFacts } from '../lib/orders/stages'
import { addHoursSkippingSundays, nextBatch, parseBatches } from '../lib/orders/time'
import { CUSTOMER_FORBIDDEN, customerLine, teamLine, type LineFacts } from '../lib/orders/lines'
import { DEFAULT_TARGETS, validateTargetEdit, parseEmails } from '../lib/orders/targets'
import { decideShopifyOrder, type ShopifyOrderNode } from '../lib/orders/shopify'
import { applyFlexshipRow, applyScans } from '../lib/orders/sync'
import { buildOrderStatus, normaliseOrderName } from '../lib/orders/status'
import { STAGES, type OrderRow, type Stage } from '../lib/orders/types'

let passed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++ } catch (e) { console.error(`FAIL ${name}`); throw e }
}
const fx = (f: string) => readFileSync(join(__dirname, '../lib/flexship/fixtures', f), 'utf8')
const t = DEFAULT_TARGETS

// A made-up order row. Times are UTC ISO; MYT = UTC+8.
function order(over: Partial<OrderRow> = {}): OrderRow {
  return {
    id: 'o1', shopify_order_id: 'gid://shopify/Order/1', order_name: '#27801', channel: 'web',
    placed_at: '2026-12-14T02:00:00Z', paid_at: '2026-12-14T02:00:00Z', // Mon 14 Dec 10:00 MYT
    customer_name: 'Test Buyer', email: 'buyer@example.test', phone: '60120000001', ship_state: 'Selangor', region: 'peninsula',
    shopify_fulfilled_at: null, shopify_tracking_no: null, shopify_cancelled: false,
    flexship_status: null, flexship_refused_reason: null, flexship_stock_issue: false, flexship_read_at: '2026-12-14T03:00:00Z',
    label_at: null, tracking_no: null, courier: null, picked_up_at: null, last_scan_at: null, last_scan_place: null,
    out_for_delivery_at: null, delivered_at: null, problem_scan_at: null, checked_in_at: null,
    stage: 'placed_paid', due_at: null, is_test: false, created_at: '2026-12-14T02:00:00Z', updated_at: '2026-12-14T02:00:00Z',
    ...over,
  }
}
const types = (o: StageFacts, now: string) => expectedCases(o, new Date(now), t).map((c) => c.type).sort()

// ── Scan labels ─────────────────────────────────────────────────────────────────────────────
test('scan labels', () => {
  assert.equal(mapScanLabel('快件揽收'), 'picked_up')
  assert.equal(mapScanLabel('发件扫描'), 'departed')
  assert.equal(mapScanLabel('到件扫描'), 'arrived')
  assert.equal(mapScanLabel('出仓扫描'), 'out_for_delivery')
  assert.equal(mapScanLabel('快件签收'), 'delivered')
  assert.equal(mapScanLabel('问题件扫描'), 'problem')
  assert.equal(mapScanLabel('【Ipoh DC】快件签收'), 'delivered', 'label inside longer text')
  assert.equal(mapScanLabel('something else'), null)
})

// ── Flexship fixtures ───────────────────────────────────────────────────────────────────────
test('login page and sign-in states', () => {
  const lp = parseLoginPage(fx('login.html'))
  assert.ok(lp.ok)
  if (lp.ok) {
    assert.ok(lp.data.usernameField && lp.data.passwordField)
    assert.ok(!JSON.stringify(lp.data).match(/local-test|password123/i))
  }
  const cap = parseLoginPage(fx('login-captcha.html'))
  assert.equal(cap.ok, false)
  if (!cap.ok) assert.match(cap.reason, /captcha/i)
  assert.equal(signInResult(fx('home.html')), 'signed_in')
  assert.equal(signInResult(fx('login-bad.html')), 'bad_login')
  assert.equal(signInResult(fx('second-step.html')), 'second_step')
  assert.equal(signInResult(fx('login-captcha.html')), 'captcha')
})

test('order list', () => {
  const r = parseOrderList(fx('order-list.html'))
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(r.data.rows.length, 4)
  const by = Object.fromEntries(r.data.rows.map((x) => [x.referenceNo, x]))
  assert.equal(by['27801'].status, 'Pending')
  assert.equal(by['27802'].status, 'Picking Completed')
  assert.equal(by['27803'].status, 'Stock Out')
  assert.equal(by['27803'].trackingNo, '630000000003')
  assert.equal(by['27803'].stockOutDate, '2026-12-13T10:05:00.000Z', '18:05 MYT')
  assert.equal(by['27804'].status, 'Insufficient Stock')
  const empty = parseOrderList(fx('order-list-empty.html'))
  assert.ok(empty.ok && empty.data.empty && empty.data.rows.length === 0)
  const changed = parseOrderList(fx('order-list-changed.html'))
  assert.equal(changed.ok, false, 'renamed columns: do not guess')
  const form = parseOrderSearchForm(fx('order-list.html'), 'http://flex.test/index.php?route=sale/order')
  assert.ok(form.ok)
})

test('error log', () => {
  const r = parseErrorLog(fx('error-log.html'))
  assert.ok(r.ok)
  if (!r.ok) return
  assert.deepEqual(r.data.rows.map((x) => x.referenceNo).sort(), ['27805', '27806'])
  assert.match(r.data.rows.find((x) => x.referenceNo === '27805')!.reason, /Product not found/)
})

test('tracking pages', () => {
  const r = parseTracking(fx('tracking.html'))
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(r.data.scans.length, 5)
  const kinds = r.data.scans.map((s) => s.kind)
  assert.ok(kinds.includes('picked_up') && kinds.includes('delivered'))
  const pick = r.data.scans.find((s) => s.kind === 'picked_up')!
  assert.equal(pick.at, '2026-12-13T11:10:00.000Z')
  assert.equal(pick.place, 'Shah Alam Gateway')
  const list = parseTracking(fx('tracking-list.html'))
  assert.ok(list.ok && list.data.scans.some((s) => s.kind === 'problem') && list.data.scans.some((s) => s.place === 'Kuching Hub'))
  const none = parseTracking(fx('tracking-none.html'))
  assert.ok(none.ok && none.data.scans.length === 0, 'no record yet is not an error')
  assert.equal(parseTracking(fx('tracking-changed.html')).ok, false)
})

// ── Due times ───────────────────────────────────────────────────────────────────────────────
test('label due skips Sundays only', () => {
  // Fri 18 Dec 15:00 MYT + 24 h → Sat 19 Dec 15:00 (Saturday counts).
  assert.equal(addHoursSkippingSundays('2026-12-18T07:00:00Z', 24).toISOString(), '2026-12-19T07:00:00.000Z')
  // Sat 19 Dec 15:00 MYT + 24 h → Sunday skipped → Mon 21 Dec 15:00.
  assert.equal(addHoursSkippingSundays('2026-12-19T07:00:00Z', 24).toISOString(), '2026-12-21T07:00:00.000Z')
  // Paid on Sunday 20 Dec 11:00 MYT → clock starts Monday 00:00 → Tue 22 Dec 00:00 MYT.
  assert.equal(addHoursSkippingSundays('2026-12-20T03:00:00Z', 24).toISOString(), '2026-12-21T16:00:00.000Z')
  assert.equal(labelDue(order({ paid_at: '2026-12-19T07:00:00Z' }), t)!.toISOString(), '2026-12-21T07:00:00.000Z')
  assert.equal(pickupDue(order({ label_at: '2026-12-14T10:00:00Z' }), t)!.toISOString(), '2026-12-15T10:00:00.000Z')
})

test('delivery due: Peninsula 4 days, East 10 days', () => {
  // Paid Mon 14 Dec 10:00 MYT → end of Fri 18 Dec MYT (Peninsula), end of Thu 24 Dec (East).
  assert.equal(deliveryDue(order(), t)!.toISOString(), '2026-12-18T15:59:59.999Z')
  assert.equal(deliveryDue(order({ region: 'east', ship_state: 'Sabah' }), t)!.toISOString(), '2026-12-24T15:59:59.999Z')
  assert.equal(regionForState('Sarawak'), 'east')
  assert.equal(regionForState('MY-12'), 'east')
  assert.equal(regionForState('Johor'), 'peninsula')
  assert.equal(regionForState(''), null)
})

test('dispatch batches', () => {
  const b = parseBatches('14:00,18:00')
  assert.deepEqual(b, ['14:00', '18:00'])
  // Sat 19 Dec 19:00 MYT → next batch is Mon 21 Dec 14:00 (never Sunday).
  assert.equal(nextBatch('2026-12-19T11:00:00Z', b)!.toISOString(), '2026-12-21T06:00:00.000Z')
  // Mon 14 Dec 15:00 MYT → 18:00 same day.
  assert.equal(nextBatch('2026-12-14T07:00:00Z', b)!.toISOString(), '2026-12-14T10:00:00.000Z')
})

// ── Stages from sample timelines ────────────────────────────────────────────────────────────
test('stage changes along a timeline', () => {
  const now = new Date('2026-12-16T00:00:00Z')
  const steps: [Partial<OrderRow>, Stage][] = [
    [{}, 'placed_paid'],
    [{ flexship_status: 'Pending' }, 'in_flexship'],
    [{ flexship_status: 'Stock Out', tracking_no: '630000000003', label_at: '2026-12-14T10:05:00Z' }, 'label'],
    [{ picked_up_at: '2026-12-14T11:10:00Z', last_scan_at: '2026-12-14T11:10:00Z' }, 'picked_up'],
    [{ last_scan_at: '2026-12-14T20:00:00Z' }, 'in_transit'],
    [{ out_for_delivery_at: '2026-12-15T01:00:00Z' }, 'out_for_delivery'],
    [{ delivered_at: '2026-12-15T07:22:45Z' }, 'delivered'],
  ]
  let o = order()
  for (const [patch, stage] of steps) {
    o = order({ ...o, ...patch })
    assert.equal(computeStage(o, now, t), stage, `after ${JSON.stringify(patch)}`)
  }
  assert.equal(computeStage(o, new Date('2026-12-18T08:00:00Z'), t), 'check_in_due', '3 days after delivery')
  assert.equal(computeStage(order({ ...o, checked_in_at: '2026-12-18T09:00:00Z' }), now, t), 'done')
  assert.equal(computeStage(order({ flexship_refused_reason: 'Product not found' }), now, t), 'refused')
  assert.equal(computeStage(order({ shopify_cancelled: true }), now, t), 'cancelled')
  for (const s of STAGES) assert.ok(typeof s === 'string')
})

// ── Cases open and auto-resolve ─────────────────────────────────────────────────────────────
test('each case type opens, and goes away when the order moves on', () => {
  const early = '2026-12-14T05:00:00Z' // 3 h after payment
  const late = '2026-12-15T05:00:00Z'  // 27 h after payment (label due 24 h)
  // refused_by_flexship
  assert.deepEqual(types(order({ flexship_refused_reason: 'Product not found' }), early), ['refused_by_flexship'])
  assert.deepEqual(types(order({ flexship_refused_reason: 'Product not found', flexship_status: 'Pending' }), early), [], 'in Flexship since')
  // insufficient_stock
  assert.deepEqual(types(order({ flexship_status: 'Insufficient Stock', flexship_stock_issue: true }), early), ['insufficient_stock'])
  assert.deepEqual(types(order({ flexship_status: 'Stock Out', flexship_stock_issue: true, tracking_no: '1', label_at: early }), early), [])
  // not_shipped
  assert.deepEqual(types(order({ flexship_status: 'Pending' }), early), [])
  assert.deepEqual(types(order({ flexship_status: 'Pending' }), late), ['not_shipped'])
  // fulfilled_not_shipped
  assert.deepEqual(types(order({ flexship_status: 'Picking Completed', shopify_fulfilled_at: early }), late), ['fulfilled_not_shipped', 'not_shipped'])
  assert.deepEqual(types(order({ flexship_status: 'Stock Out', shopify_fulfilled_at: early, tracking_no: '1', label_at: late }), late), [])
  // not_picked_up (label at 10:00 UTC 14 Dec → due 10:00 UTC 15 Dec)
  const labelled = { flexship_status: 'Stock Out', tracking_no: '1', label_at: '2026-12-14T10:00:00Z' }
  assert.deepEqual(types(order(labelled), '2026-12-15T09:00:00Z'), [])
  assert.deepEqual(types(order(labelled), '2026-12-15T11:00:00Z'), ['not_picked_up'])
  assert.deepEqual(types(order({ ...labelled, picked_up_at: '2026-12-15T10:30:00Z', last_scan_at: '2026-12-15T10:30:00Z' }), '2026-12-15T11:00:00Z'), [])
  // stuck (48 h without a scan)
  const moving = { ...labelled, picked_up_at: '2026-12-14T11:00:00Z', last_scan_at: '2026-12-14T12:00:00Z', region: 'east' as const }
  assert.deepEqual(types(order(moving), '2026-12-16T11:00:00Z'), [])
  assert.deepEqual(types(order(moving), '2026-12-16T13:00:00Z'), ['stuck'])
  assert.deepEqual(types(order({ ...moving, last_scan_at: '2026-12-16T12:30:00Z' }), '2026-12-16T13:00:00Z'), [])
  // problem_scan (cleared by a later normal scan: applyScans sets problem_scan_at null)
  assert.deepEqual(types(order({ ...moving, problem_scan_at: '2026-12-14T12:00:00Z' }), '2026-12-14T13:00:00Z'), ['problem_scan'])
  // late_delivery (Peninsula: end of 18 Dec MYT)
  const transit = { ...labelled, picked_up_at: '2026-12-14T11:00:00Z', last_scan_at: '2026-12-18T15:00:00Z' }
  assert.deepEqual(types(order(transit), '2026-12-18T15:30:00Z'), [])
  assert.deepEqual(types(order(transit), '2026-12-18T16:30:00Z'), ['late_delivery'])
  assert.deepEqual(types(order({ ...transit, region: 'east' }), '2026-12-18T16:30:00Z'), [], 'East has 10 days')
  assert.deepEqual(types(order({ ...transit, delivered_at: '2026-12-18T16:10:00Z' }), '2026-12-18T16:30:00Z'), [])
  // Never before Flexship has been read once, nor for test or cancelled orders.
  assert.deepEqual(types(order({ flexship_read_at: null }), late), [])
  assert.deepEqual(types(order({ is_test: true, flexship_status: 'Pending' }), late), [])
  assert.deepEqual(types(order({ shopify_cancelled: true, flexship_status: 'Pending' }), late), [])
})

// ── Sync helpers ────────────────────────────────────────────────────────────────────────────
test('applyFlexshipRow and applyScans', () => {
  const now = new Date('2026-12-14T12:00:00Z')
  const a = applyFlexshipRow(order(), { referenceNo: '27801', status: 'Stock Out', statusText: 'Stock Out', trackingNo: '630000000003', courier: null, dateAdded: null, stockOutDate: '2026-12-14T10:05:00.000Z', deliveredDate: null, marketplace: null }, now)
  assert.equal(a.error, undefined)
  assert.equal(a.patch.flexship_status, 'Stock Out')
  assert.equal(a.patch.tracking_no, '630000000003')
  assert.equal(a.patch.label_at, '2026-12-14T10:05:00.000Z')
  assert.ok(a.events.some((e) => e.kind === 'label') && a.events.some((e) => e.kind === 'imported'))
  const bad = applyFlexshipRow(order(), { referenceNo: '27801', status: null, statusText: 'Teleported', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null }, now)
  assert.ok(bad.error, 'unknown status is an error, not a guess')
  const missing = applyFlexshipRow(order(), null, now)
  assert.deepEqual(Object.keys(missing.patch), ['flexship_read_at'])

  const o = order({ tracking_no: '1', label_at: '2026-12-14T10:00:00Z' })
  const scans = [
    { at: '2026-12-14T11:10:00.000Z', kind: 'picked_up' as const, label: '快件揽收', place: 'Shah Alam Gateway' },
    { at: '2026-12-14T15:00:00.000Z', kind: 'problem' as const, label: '问题件扫描', place: 'Ipoh DC' },
  ]
  const s1 = applyScans(o, scans)
  assert.equal(s1.patch.picked_up_at, '2026-12-14T11:10:00.000Z')
  assert.equal(s1.patch.problem_scan_at, '2026-12-14T15:00:00.000Z')
  const s2 = applyScans(o, [...scans, { at: '2026-12-15T01:00:00.000Z', kind: 'out_for_delivery' as const, label: '出仓扫描', place: 'Ipoh DC' }])
  assert.equal(s2.patch.problem_scan_at ?? null, null, 'a later normal scan clears the problem')
  assert.equal(s2.patch.out_for_delivery_at, '2026-12-15T01:00:00.000Z')
})

// ── Shopify: what is tracked ────────────────────────────────────────────────────────────────
test('Shopify: only paid web orders', () => {
  const node = (over: Partial<ShopifyOrderNode> = {}): ShopifyOrderNode => ({
    id: 'gid://shopify/Order/9', name: '#27809', createdAt: '2026-12-14T02:00:00Z', processedAt: '2026-12-14T02:00:00Z',
    updatedAt: '2026-12-14T02:05:00Z', cancelledAt: null, test: false, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
    sourceName: 'web', email: 'Buyer@Example.test', phone: '012-000 0009', customer: null,
    shippingAddress: { name: 'Test Buyer', phone: null, province: 'Sabah', provinceCode: 'SBH' },
    fulfillments: [], transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: '2026-12-14T02:01:00Z' }],
    ...over,
  })
  const ok = decideShopifyOrder(node(), false)
  assert.equal(ok.action, 'track')
  if (ok.action === 'track') {
    assert.equal(ok.row.email, 'buyer@example.test')
    assert.equal(ok.row.phone, '60120000009')
    assert.equal(ok.row.region, 'east')
    assert.equal(ok.row.paid_at, '2026-12-14T02:01:00Z')
  }
  assert.deepEqual(decideShopifyOrder(node({ sourceName: 'pos' }), false), { action: 'skip', reason: 'not_web' })
  assert.deepEqual(decideShopifyOrder(node({ sourceName: 'shopify_draft_order' }), false), { action: 'skip', reason: 'not_web' })
  assert.deepEqual(decideShopifyOrder(node({ displayFinancialStatus: 'PENDING' }), false), { action: 'skip', reason: 'unpaid' })
  assert.deepEqual(decideShopifyOrder(node({ displayFinancialStatus: 'REFUNDED' }), false), { action: 'skip', reason: 'refunded' })
  assert.deepEqual(decideShopifyOrder(node({ cancelledAt: '2026-12-14T03:00:00Z' }), false), { action: 'skip', reason: 'cancelled' })
  assert.deepEqual(decideShopifyOrder(node({ cancelledAt: '2026-12-14T03:00:00Z' }), true), { action: 'end', at: '2026-12-14T03:00:00Z' })
  assert.equal(decideShopifyOrder(node({ displayFinancialStatus: 'PARTIALLY_REFUNDED' }), false).action, 'track')
})

// ── Lines for team and customer ─────────────────────────────────────────────────────────────
test('customer line never mentions warehouse, Flexship, courier, system or staff', () => {
  const now = new Date('2026-12-20T00:00:00Z')
  const variants: Partial<OrderRow>[] = [
    {}, { flexship_status: 'Pending' }, { flexship_refused_reason: 'Product not found' },
    { flexship_status: 'Insufficient Stock', flexship_stock_issue: true },
    { flexship_status: 'Stock Out', tracking_no: '1', label_at: '2026-12-14T10:00:00Z', courier: 'J&T Express' },
    { tracking_no: '1', label_at: '2026-12-14T10:00:00Z', picked_up_at: '2026-12-14T11:00:00Z', last_scan_at: '2026-12-15T11:00:00Z', last_scan_place: 'Shah Alam Gateway' },
    { tracking_no: '1', label_at: '2026-12-14T10:00:00Z', picked_up_at: '2026-12-14T11:00:00Z', last_scan_at: '2026-12-15T11:00:00Z', last_scan_place: 'Ipoh DC', problem_scan_at: '2026-12-15T11:00:00Z' },
    { tracking_no: '1', picked_up_at: '2026-12-14T11:00:00Z', out_for_delivery_at: '2026-12-15T01:00:00Z', last_scan_place: 'Kuching Hub' },
    { tracking_no: '1', picked_up_at: '2026-12-14T11:00:00Z', delivered_at: '2026-12-15T07:00:00Z', last_scan_place: 'Ipoh DC' },
    { delivered_at: '2026-12-15T07:00:00Z', checked_in_at: '2026-12-19T00:00:00Z' },
    { shopify_cancelled: true },
  ]
  for (const v of variants) {
    for (const region of ['peninsula', 'east'] as const) {
      const o = order({ ...v, region }) as LineFacts
      const stage = computeStage(o, now, t)
      const c = customerLine(o, stage, now, t)
      assert.ok(c.length > 10, `customer line for ${stage}`)
      assert.ok(!CUSTOMER_FORBIDDEN.test(c), `customer line leaks a forbidden word for ${stage}: ${c}`)
      assert.ok(!/flexship|warehouse|courier|j&t|system|staff/i.test(c), c)
      assert.ok(teamLine(o, stage, now, t).length > 5)
    }
  }
})

test('order status for the AI and the tracker page', () => {
  assert.equal(normaliseOrderName('27801'), '#27801')
  assert.equal(normaliseOrderName('#27801'), '#27801')
  assert.equal(normaliseOrderName(' 27801 '), '#27801')
  assert.equal(normaliseOrderName('27801; drop'), null)
  assert.equal(normaliseOrderName(''), null)
  const o = order({ flexship_status: 'Stock Out', tracking_no: '630000000003', courier: 'J&T Express', label_at: '2026-12-14T10:05:00Z' })
  const s = buildOrderStatus(o, [{ order_tracking_id: 'o1', at: '2026-12-14T02:00:00Z', source: 'shopify', kind: 'paid', place: null, raw_label: null }], [], t, new Date('2026-12-14T12:00:00Z'))
  assert.equal(s.stage, 'label')
  assert.ok(s.tracking_link && s.tracking_link.includes('630000000003'))
  assert.equal(s.can_change_address, false, 'label printed: too late to change the address')
  assert.ok(s.expected_delivery_day)
  assert.equal(s.timeline.length, 1)
  assert.ok(!CUSTOMER_FORBIDDEN.test(s.customer_line))
  const early = buildOrderStatus(order(), [], [], t, new Date('2026-12-14T03:00:00Z'))
  assert.equal(early.can_change_address, true)
  assert.ok(early.expected_ship_batch)
})

// ── Targets and secrets ─────────────────────────────────────────────────────────────────────
test('targets validation and secrets', () => {
  assert.equal(validateTargetEdit({ labelHours: '24' }).ok, true)
  assert.equal(validateTargetEdit({ labelHours: '-1' }).ok, false)
  assert.equal(validateTargetEdit({ labelHours: '1.5' }).ok, false)
  assert.equal(validateTargetEdit({ dispatchBatches: '25:00' }).ok, false)
  assert.equal(validateTargetEdit({ dispatchBatches: '14:00,18:00' }).ok, true)
  assert.equal(validateTargetEdit({ emails: 'not-an-email' }).ok, false)
  assert.equal(validateTargetEdit({}).ok, false)
  assert.deepEqual(parseEmails('a@example.test, B@example.test'), ['a@example.test', 'B@example.test'])
  process.env.FLEXSHIP_USERNAME = 'ops-user@example.test'
  process.env.FLEXSHIP_PASSWORD = 'local-test-only-secret'
  const r = redactSecrets('login failed for ops-user@example.test with local-test-only-secret; password=abc&x=1')
  assert.ok(!r.includes('local-test-only-secret') && !r.includes('ops-user@example.test') && !r.includes('abc&'), r)
  delete process.env.FLEXSHIP_USERNAME
  delete process.env.FLEXSHIP_PASSWORD
})

console.log(`order tracker rules: ${passed} groups passed`)
