// Tests for the order tracker's pure rules (no database, no network).
// Run: npx tsx scripts/test-order-tracker.ts
// The database half (re-runs, one open case per type, RLS, parse failures) is
// scripts/test-order-tracker-db.ts, which needs the local test stack.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import {
  itemDateTime, maskHref, mapScanLabel, pageSnapshot, errorLogVerdict, parseOrderErrorLog, parseLoginPage, parseOrderList, parseTracking, pickOrderRow,
  signInResult, trackingFromShippingNote, skusFromText, skusFromDetailHtml, referenceNoFromText, fmtSkus, parseSkuText, type DeliveryOrderRow,
} from '../lib/flexship/parse'
import { errorLogSearchPath, flexshipConcurrency, flexshipTimeoutMs, isLoginRoute, orderSearchPath, redactSecrets, shopifyNumericId } from '../lib/flexship/config'
import { FlexshipClient, FlexshipOutOfTime } from '../lib/flexship/client'
import { memorySessionStore } from '../lib/flexship/session'
import { caseStuckAt, caseSummary, chaseFor, marketChaseBlocked, platformRead, quietBackfill, HAND_LABELS, handKind, isProductNotFound, PRODUCT_NOT_FOUND_ADVICE, refusedSummary, checkinSkipped, computeStage, courierFor, fmtStuck, orderStuckAt, TRACKING_NOT_IN_SHOPIFY_HOURS, deliveryDue, dueForStage, expectedCases, labelDue, pickupDue, regionForState, sentByHand, type StageFacts, type CaseFacts } from '../lib/orders/stages'
import { addHoursSkippingSundays, dispatchHoursBetween, nextBatch, parseBatches } from '../lib/orders/time'
import { CUSTOMER_FORBIDDEN, customerLine, teamLine, type LineFacts } from '../lib/orders/lines'
import { DEFAULT_CHASE, DEFAULT_TARGETS, TARGET_KEYS, chaseFromSettings, defaultSettingValue, parseChaseHours, targetsFromSettings, validateTargetEdit, parseEmails } from '../lib/orders/targets'
import { shipToFromNode } from '../lib/orders/shopify'
import { fmtShipAddress, fmtShipPhone, notFoundSkus, parseShopifySkus, skuLine } from '../lib/orders/flexship-message'
import { decideShopifyOrder, fmtShopifySkus, shopifySkusFromLabel, SHOPIFY_SKUS_PREFIX, type ShopifyOrderNode } from '../lib/orders/shopify'
import { applyFlexshipRow, applyScans, flexshipReserveMs, linkMissing, marketSliceMs } from '../lib/orders/sync'
import { fmtMarketSkus, kindOfPlatformEvent, marketOrderName, parseCheckpoint, platformScans, shopeeOrderOf, statusScans, tiktokOrderOf } from '../lib/orders/marketplace'
import { marketplaceOrderIdFromText, pickMarketplaceRow } from '../lib/flexship/parse'
import { marketplaceOrderSearchPath } from '../lib/flexship/config'
import { buildOrderStatus, normaliseOrderName } from '../lib/orders/status'
import { orderProgress } from '../lib/orders/progress'
import { customerMessage, firstName, msgDay, SIGN_OFF, waMeMessageLink, type MessageLang } from '../lib/orders/customer-message'
import { CHANNELS, channelOf, INSTANT_ALERT_TYPES, isMarketplace, STAGES, STUCK_AT, type OrderRow, type Stage } from '../lib/orders/types'
import {
  FLEXSHIP_ASKS, FLEXSHIP_TAGS, FOLLOW_UP_WORKING_HOURS, MESSAGE_LIMIT, RAISE_AFTER_HOURS, STOCK_ASK, addChaseHours, askFor, chaseMessage, flexshipOrderMessage, orderBlock, orderLine, chaseState, followUpMessage,
  chaseable, chaseStatusLine, fulfilledOutsideFlexship, inChaseHours, isSuperseded, nextChaseWindow, planChase, readHistory, splitMessage, waMeLink, type ChaseItem,
} from '../lib/orders/chase'

let passed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++ } catch (e) { console.error(`FAIL ${name}`); throw e }
}
const fx = (f: string) => readFileSync(join(__dirname, '../lib/flexship/fixtures', f), 'utf8')
const tOff = DEFAULT_TARGETS // check-in off: the default since the Flexship chase build
const t = { ...DEFAULT_TARGETS, checkinEnabled: true } // check-in tests run with the switch on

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
const types = (o: CaseFacts, now: string) => expectedCases(o, new Date(now), t).map((c) => c.type).sort()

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
  // The plain login page is only a Merchant / Supplier / Dropshipper chooser: no form to fill.
  const chooser = parseLoginPage(fx('login-chooser.html'))
  assert.equal(chooser.ok, false)
  // The merchant form (getForm): email + password, hidden code + redirect, action="".
  const lp = parseLoginPage(fx('login.html'))
  assert.ok(lp.ok)
  if (lp.ok) {
    assert.equal(lp.data.usernameField, 'email')
    assert.equal(lp.data.passwordField, 'password')
    assert.deepEqual(lp.data.hidden, { code: 'mc-4821', redirect: '' })
    assert.equal(lp.data.action, '', 'action="" posts to the same address')
  }
  const cap = parseLoginPage(fx('login-captcha.html'))
  assert.equal(cap.ok, false)
  if (!cap.ok) assert.match(cap.reason, /captcha/i)
  assert.equal(signInResult(fx('home.html')), 'signed_in')
  assert.equal(signInResult(fx('login-bad.html')), 'bad_login')
  assert.equal(signInResult(fx('second-step.html')), 'second_step')
  assert.equal(signInResult(fx('login-captcha.html')), 'captcha')
  // Every variant of the sign-in route counts as "bounced to sign-in".
  assert.ok(isLoginRoute('https://flexship.com.my/index.php?route=account/login'))
  assert.ok(isLoginRoute('https://flexship.com.my/index.php?route=account/login/getForm&type=1&merchant=1'))
  assert.ok(!isLoginRoute('https://flexship.com.my/index.php?route=account/account'))
  assert.ok(!isLoginRoute('https://flexship.com.my/index.php?route=account/logout'))
})

test('Delivery Order page: GET search address with "#", columns by header text', () => {
  const path = orderSearchPath('28023')
  assert.equal(path, '/index.php?route=account%2Forder&transaction_type=0&filter_reference_no=%2328023&limit=10')
  assert.equal(new URL(path, 'http://x').searchParams.get('route'), 'account/order')
  assert.equal(new URL(orderSearchPath('#28023'), 'http://x').searchParams.get('filter_reference_no'), '#28023', 'no double #')
  process.env.FLEXSHIP_ORDER_LIST_PATH = '/index.php?route=account/order_v2'
  assert.equal(new URL(orderSearchPath('1'), 'http://x').searchParams.get('route'), 'account/order_v2', 'path overridable by env')
  delete process.env.FLEXSHIP_ORDER_LIST_PATH

  const r = parseOrderList(fx('order-list.html'))
  assert.ok(r.ok, r.ok ? '' : r.reason)
  if (!r.ok) return
  assert.equal(r.data.rows.length, 4)
  assert.deepEqual(r.data.columnsFound.sort(), ['dateAdded', 'deliveryMethod', 'deliveryOrderId', 'orderStatus', 'shippingDeadline', 'shippingNote'])
  const one = (ref: string) => {
    const rows = r.data.rows.filter((x) => x.html.includes(`data-ref="#${ref}"`))
    const p = pickOrderRow(rows, ref)
    assert.ok(p.ok && p.data)
    return p.ok ? p.data! : null!
  }
  assert.equal(one('27801').status, 'Pending')
  assert.equal(one('27801').trackingNo, null)
  assert.equal(one('27802').status, 'Picking Completed')
  assert.equal(one('27803').status, 'Stock Out')
  assert.equal(one('27803').trackingNo, '630000000003', 'tracking no from Shipping Note')
  assert.equal(one('27803').deliveryOrderId, 'DO-90003')
  assert.equal(one('27803').courier, 'J&T Express')
  assert.equal(one('27803').dateAdded, '2026-12-13T01:00:00.000Z', '13/12/2026 09:00 MYT')
  assert.equal(one('27803').referenceNo, '27803')
  assert.equal(one('27804').status, 'Insufficient Stock')
  assert.equal(one('27804').trackingNo, null, '"-" is no tracking no')

  // Columns found by header text, not position: shuffle the columns and it still reads.
  const shuffled = `<table><tr><td>Order Status</td><td>Recipient</td><td>Shipping Note</td><td>Delivery Order ID</td></tr>
    <tr><td>Complete Distribution</td><td>X</td><td>J&amp;T 630000000099</td><td>DO-1</td></tr></table>`
  const sh = parseOrderList(shuffled)
  assert.ok(sh.ok)
  if (sh.ok) {
    const p = pickOrderRow(sh.data.rows, '1')
    assert.ok(p.ok && p.data && p.data.status === 'Complete Distribution' && p.data.trackingNo === '630000000099')
  }

  // No row = not in Flexship yet (not an error).
  const empty = parseOrderList(fx('order-list-empty.html'))
  assert.ok(empty.ok && empty.data.empty && empty.data.rows.length === 0)
  if (empty.ok) assert.deepEqual(pickOrderRow(empty.data.rows, '27899'), { ok: true, data: null })

  // The live "nothing found" page: NO results table, just "You have not made any previous orders!"
  // and the footer tables. That is "not in Flexship yet", not a layout change.
  const none = parseOrderList(fx('order-list-none.html'))
  assert.ok(none.ok && none.data.empty && none.data.rows.length === 0, 'no-result page is not an error')
  if (none.ok) assert.deepEqual(pickOrderRow(none.data.rows, '27899'), { ok: true, data: null })
  const showing0 = parseOrderList('<html><body><table><tr><td>SERVICES</td><td>ABOUT</td></tr></table><div>Showing 0 to 0 of 0 (0 Pages)</div></body></html>')
  assert.ok(showing0.ok && showing0.data.empty, '"Showing 0 to 0" = nothing found')
  const inTable = parseOrderList(fx('order-list-empty.html').replace('No results!', 'You have not made any previous orders!'))
  assert.ok(inTable.ok && inTable.data.empty)
  // Footer tables only and no such sentence: still a layout change.
  const footerOnly = parseOrderList(fx('order-list-none.html').replace('You have not made any previous orders!', 'Welcome'))
  assert.equal(footerOnly.ok, false)
  if (!footerOnly.ok) assert.match(footerOnly.reason, /no table with "Delivery Order ID"/)

  // The real header row: <td> cells in <thead>, the first one holds a checkbox before the text.
  const withBox = parseOrderList(fx('order-list.html'))
  assert.ok(withBox.ok && withBox.data.columnsFound.includes('deliveryOrderId'))
  if (withBox.ok) assert.equal(withBox.data.rows[0].deliveryOrderId, 'DO-90001')
  const tight = parseOrderList(`<table><thead><tr><td class="text-center"><input type="checkbox" onclick="$('input[name*=\\'selected\\']').prop('checked', this.checked);"/>Delivery Order ID</td><td>Shipping Note</td><td>Order Status</td></tr></thead>
    <tbody><tr><td><input type="checkbox" name="selected[]" value="1"/>DO-7</td><td></td><td>Pending</td></tr></tbody></table>`)
  assert.ok(tight.ok && tight.data.rows[0]?.deliveryOrderId === 'DO-7', 'checkbox in header cell')

  // A needed column missing: a clear error naming it (the run stops, last good data kept).
  const changed = parseOrderList(fx('order-list-changed.html'))
  assert.equal(changed.ok, false, 'renamed column: do not guess')
  if (!changed.ok) assert.match(changed.reason, /"Shipping Note" not found/)
  const noTable = parseOrderList('<html><body><p>Maintenance</p></body></html>')
  assert.equal(noTable.ok, false)
  const signedOut = parseOrderList(fx('login.html'))
  assert.equal(signedOut.ok, false)
  if (!signedOut.ok) assert.match(signedOut.reason, /sign-in/)

  // Several rows for one search: the exact "#<no>", else the only one not Cancelled, else skip this order.
  const row = (id: string, st: string, html = ''): DeliveryOrderRow => ({ deliveryOrderId: id, statusText: st, shippingNote: '', deliveryMethod: null, dateAdded: null, html })
  const p1 = pickOrderRow([row('A', 'Pending', '<td>#280231</td>'), row('B', 'Pending', '<td>#28023</td>')], '28023')
  assert.ok(p1.ok && p1.data?.deliveryOrderId === 'B')
  const p2 = pickOrderRow([row('A', 'Cancelled'), row('B', 'In Process')], '28023')
  assert.ok(p2.ok && p2.data?.deliveryOrderId === 'B')
  const p3 = pickOrderRow([row('A', 'Pending'), row('B', 'In Process')], '28023')
  assert.ok(!p3.ok && p3.perOrder, 'unclear: skip this order only')

  assert.equal(trackingFromShippingNote(''), null)
  assert.equal(trackingFromShippingNote('-'), null)
  assert.equal(trackingFromShippingNote('JNT: 630000000003 '), '630000000003')
  assert.equal(trackingFromShippingNote('leave at guard house'), null)
})

test('structure snapshot: shape only, no customer text, numbers as N', () => {
  const snap = pageSnapshot(fx('order-list.html'), 'https://flexship.com.my/index.php?route=account/order&transaction_type=0&filter_reference_no=%2327803&limit=10')
  assert.equal(snap.route, 'account/order')
  assert.deepEqual(snap.params, ['route', 'transaction_type', 'filter_reference_no', 'limit'])
  assert.equal(snap.forms, 0)
  assert.ok(snap.inputs.some((i) => i.name === 'filter_reference_no'))
  assert.ok(snap.buttons.some((b) => b.id === 'button-filter'))
  const t0 = snap.tables[0]
  assert.deepEqual(t0.headers, ['Delivery Order ID', 'Shipping Note', 'Date Added', 'Shipping Deadline', 'No. of Products', 'Recipient', 'Delivery Method', 'Total(RM)', 'Order Status', 'Action'])
  assert.equal(t0.rows, 8, 'each order is two <tr>: the columns and the one-cell detail row')
  assert.ok(t0.header_classes.includes('text-left'))
  assert.ok(snap.links.includes('/index.php?route=account/order/info&order_id=N'))
  assert.ok(snap.search_script.some((s) => s.includes('filter_reference_no')))
  const all = JSON.stringify(snap)
  assert.ok(!/Test Buyer|90001|630000000003|27803|DO-9/.test(all), 'customer text or a real number leaked')
  assert.equal(maskHref('/index.php?route=account/order/info&order_id=123&user_token=abcDEF99'), '/index.php?route=account/order/info&order_id=N&user_token=*')
  assert.equal(maskHref('mailto:someone@example.test'), 'mailto:*')
})

/** #28083's 7 refused SKUs (real error log, 21 Dec 2026). */
const SKUS_28083 = ['PCLAYPOT CHICKEN RICE', 'PCHAR KEUY TEOW', 'PWAN TAN HOR', 'PKOLO MEE', 'PBANANA LEAF', 'PFISH HEAD CURRY', 'PKAM HEONG CRAB']

test('error log, per order (#28083, 21 Dec): the REAL layout (two <tr> per entry), filtered by the Shopify numeric id', () => {
  assert.equal(shopifyNumericId('gid://shopify/Order/7092302577972'), '7092302577972')
  assert.equal(shopifyNumericId('#28083'), null)
  assert.equal(errorLogSearchPath('7092302577972'), '/index.php?route=account%2Fmarketplace_order_error_log&filter_marketplace_order_id=7092302577972')
  const r = parseOrderErrorLog(fx('error-log-product-not-found.html'), '7092302577972')
  assert.ok(r.ok, r.ok ? '' : r.reason)
  if (!r.ok) return
  assert.equal(r.data.rows.length, 7)
  assert.deepEqual(r.data.rows.map((x) => x.sku), SKUS_28083, 'Affected by SKU, spaces kept')
  assert.ok(r.data.rows.every((x) => x.status === 'Fail' && /Product not found/.test(x.comment)))
  assert.equal(r.data.rows[0].at, '2026-12-19T06:17:19.000Z', 'Date Added in the Status cell, Malaysia time')
  assert.deepEqual(r.data.columnsFound.sort(), ['info', 'logId', 'orderId', 'status'])
  const v = errorLogVerdict(r.data.rows)
  assert.equal(v.reason, `Product not found: ${SKUS_28083.join(', ')}`)
  assert.deepEqual(v.skus, SKUS_28083)
  assert.equal(v.at, '2026-12-19T06:17:19.000Z', 'earliest row')
  // A row of another order (should never come back from the filter) is dropped.
  const other = parseOrderErrorLog(fx('error-log-product-not-found.html'), '7000000000001')
  assert.ok(other.ok && other.data.rows.length === 0)
  // Status icon: a check (green) = Success, not counted; no icon = counted, as before.
  const html = fx('error-log-product-not-found.html')
  const ok1 = html.replace('<i class="fa fa-times" style="color:red;"></i>', '<i class="fa fa-check" style="color:green;"></i>')
  const r1 = parseOrderErrorLog(ok1, '7092302577972')
  assert.ok(r1.ok && r1.data.rows.length === 7)
  if (!r1.ok) return
  assert.deepEqual(r1.data.rows.map((x) => x.status), ['Success', 'Fail', 'Fail', 'Fail', 'Fail', 'Fail', 'Fail'])
  assert.equal(errorLogVerdict(r1.data.rows).reason, `Product not found: ${SKUS_28083.slice(1).join(', ')}`, 'the success row does not count')
  const noIcon = parseOrderErrorLog(html.replaceAll('<i class="fa fa-times" style="color:red;"></i>', ''), '7092302577972')
  assert.ok(noIcon.ok && noIcon.data.rows.every((x) => x.status === null))
  if (noIcon.ok) assert.equal(errorLogVerdict(noIcon.data.rows).skus.length, 7, 'no icon: counted')
  // An entry with no "Comments :" row after it is not read (nothing to go on).
  const noComment = parseOrderErrorLog(html.replace(/<tr>\s*<td class="text-left" colspan="5"><b><small>Comments : <\/small><\/b>[^<]*<\/td>\s*<\/tr>/, ''), '7092302577972')
  assert.ok(noComment.ok && noComment.data.rows.length === 6)
  // Only Fail rows count when the page shows a status.
  assert.equal(errorLogVerdict(r.data.rows.map((x) => ({ ...x, status: 'Success' }))).reason, null)
  assert.equal(errorLogVerdict(r.data.rows.map((x) => ({ ...x, status: null }))).skus.length, 7, 'no status column: every row')
  // Another comment: kept as the reason.
  assert.equal(errorLogVerdict([{ sku: null, comment: 'Await payment status', at: null, status: 'Fail' }]).reason, 'Await payment status')
})

test('error log: a POS "Location ID not match orders" row is ignored everywhere', () => {
  const r = parseOrderErrorLog(fx('error-log-pos.html'), '7092302577972')
  assert.ok(r.ok && r.data.rows.length === 1)
  if (!r.ok) return
  assert.deepEqual(r.data.rows[0], { sku: null, comment: 'Location ID not match orders', at: '2026-12-20T03:02:44.000Z', status: 'Fail' })
  const v = errorLogVerdict(r.data.rows)
  assert.deepEqual(v, { reason: null, at: null, skus: [], posIgnored: 1 })
  // Mixed with a real refusal: the POS row still does not count.
  const mixed = errorLogVerdict([...r.data.rows, { sku: 'X 1', comment: 'Product not found in the product management', at: null, status: 'Fail' }])
  assert.equal(mixed.reason, 'Product not found: X 1')
  assert.equal(mixed.posIgnored, 1)
  // Empty filtered log: no rows. Not the error log at all: that order's problem.
  const empty = parseOrderErrorLog(fx('error-log-empty.html'), '7092302577972')
  assert.ok(empty.ok && empty.data.rows.length === 0 && !empty.data.noTable)
  const wrong = parseOrderErrorLog('<html><body><p>Something else</p></body></html>', '1')
  assert.ok(!wrong.ok && wrong.perOrder)
  const noTable = parseOrderErrorLog('<html><body><h1>Marketplace Order Error Log</h1></body></html>', '1')
  assert.ok(noTable.ok && noTable.data.noTable)
  // PR #125's guessed layout (a "Comments" column) is not the real page: read as no table.
  const guessed = parseOrderErrorLog('<html><body><h1>Marketplace Order Error Log</h1><table><tr><td>Comments</td></tr><tr><td>x</td></tr></table></body></html>', '1')
  assert.ok(guessed.ok && guessed.data.noTable)
})

test('tracking pages: real J&T shape (nested tracking-item divs, newest first)', () => {
  const r = parseTracking(fx('tracking.html'))
  assert.ok(r.ok, r.ok ? '' : r.reason)
  if (!r.ok) return
  assert.equal(r.data.scans.length, 5)
  assert.equal(r.data.unrecognised, 0)
  assert.deepEqual(r.data.scans.map((s) => s.label), ['快件揽收', '发件扫描', '到件扫描', '出仓扫描', '快件签收'], 'oldest first after sorting')
  assert.deepEqual(r.data.scans.map((s) => s.kind), ['picked_up', 'departed', 'arrived', 'out_for_delivery', 'delivered'])
  const pick = r.data.scans.find((s) => s.kind === 'picked_up')!
  assert.equal(pick.at, '2026-12-13T11:10:00.000Z', 'date + the time inside its span, Malaysia time')
  assert.equal(pick.place, 'SHAH ALAM GATEWAY', 'commas and spaces trimmed from the span')
  assert.equal(r.data.scans.at(-1)!.kind, 'delivered')
  assert.equal(r.data.scans.at(-1)!.at, '2026-12-14T07:22:45.000Z')

  // The live 18 Dec page: newest item has class "outfordelivery" but the scan is an arrival.
  const t = parseTracking(fx('tracking-transit.html'))
  assert.ok(t.ok, t.ok ? '' : t.reason)
  if (!t.ok) return
  assert.equal(t.data.scans.length, 2)
  assert.deepEqual(t.data.scans.map((s) => [s.at, s.label, s.place]), [
    ['2026-12-17T09:31:48.000Z', '快件揽收', 'PETALING'],
    ['2026-12-18T01:00:43.000Z', '到件扫描', 'CHERAS'],
  ])
  assert.equal(t.data.scans[0].kind, 'picked_up')
  assert.notEqual(t.data.scans[1].kind, 'out_for_delivery', 'the outfordelivery CSS class is not a scan')
  assert.equal(t.data.scans[1].kind, 'arrived', 'kind comes from the Chinese label')

  // A tracking list with no items = no scans yet, not an error.
  const empty = parseTracking(fx('tracking-empty-list.html'))
  assert.ok(empty.ok && empty.data.scans.length === 0, 'empty tracking list is ok, no scans')

  // An item with no place span and an unknown label still reads.
  const odd = parseTracking('<div id="tracking"><div class="tracking-list"><div class="tracking-item"><div class="date">2026-12-18 <span>10:00</span></div><div class="content">Something new</div></div></div></div>')
  assert.ok(odd.ok && odd.data.scans.length === 1 && odd.data.scans[0].place === null && odd.data.scans[0].kind === null && odd.data.unrecognised === 1)
  // Items without any readable date are an error (page changed), not silently empty.
  assert.equal(parseTracking('<div class="tracking-list"><div class="tracking-item"><div class="date">soon</div><div class="content">快件揽收</div></div></div>').ok, false)
})

test('tracking pages: GDEX parcel (day-first dates, English statuses, script templates ignored)', () => {
  const r = parseTracking(fx('tracking-gdex.html'))
  assert.ok(r.ok, r.ok ? '' : r.reason)
  if (!r.ok) return
  assert.equal(r.data.scans.length, 6, 'the 2 tracking-item templates in the page script are not scans')
  assert.equal(r.data.unrecognised, 0)
  assert.deepEqual(r.data.scans.map((s) => s.kind), ['picked_up', 'arrived', 'arrived', 'arrived', 'out_for_delivery', 'delivered'])
  assert.equal(r.data.scans[0].at, '2026-11-18T07:28:37.000Z', '18/11/2026 15:28:37 MYT, day first')
  assert.equal(r.data.scans[0].place, 'Ampang')
  assert.equal(r.data.scans[1].place, 'Auto Hub')
  assert.equal(r.data.scans[2].place, 'PJY Hub (Petaling Jaya)', 'brackets kept')
  assert.equal(r.data.scans.at(-1)!.at, '2026-11-19T04:06:07.000Z', 'delivered 19/11/2026 12:06:07 MYT')
  assert.equal(r.data.scans.at(-1)!.place, 'Bangi')
  // Dates.
  assert.equal(itemDateTime('2026-12-18 09:00:43'), '2026-12-18 09:00:43')
  assert.equal(itemDateTime('19/11/2026 12:06:07'), '2026-11-19 12:06:07')
  assert.equal(itemDateTime('1/2/2026 8:05'), '2026-02-01 8:05')
  assert.equal(itemDateTime('19/13/2026 12:06:07'), null, 'no month 13')
  assert.equal(itemDateTime('19/11/2026'), null, 'no time')
  // English statuses: case, spaces, underscores and hyphens ignored; unseen words are not guessed.
  const en: [string, string][] = [
    ['PickedUp', 'picked_up'], ['Picked Up', 'picked_up'], ['Pickup', 'picked_up'], ['picked_up', 'picked_up'],
    ['InTransit', 'arrived'], ['In Transit', 'arrived'], ['Departed', 'departed'], ['Arrived', 'arrived'],
    ['OutForDelivery', 'out_for_delivery'], ['Out For Delivery', 'out_for_delivery'], ['out-for-delivery', 'out_for_delivery'],
    ['Delivered', 'delivered'], ['DELIVERED', 'delivered'],
    ['Failed', 'problem'], ['FailedDelivery', 'problem'], ['Failed Delivery', 'problem'], ['Exception', 'problem'],
    ['Return', 'problem'], ['ReturnedToSender', 'problem'], ['Returned To Sender', 'problem'], ['OnHold', 'problem'], ['on_hold', 'problem'],
  ]
  for (const [label, kind] of en) assert.equal(mapScanLabel(label), kind, label)
  assert.equal(mapScanLabel('DeliveryException'), null, 'unseen status: unrecognised, not guessed')
  assert.equal(mapScanLabel('Delivered to neighbour'), null)
  // A page whose only "tracking-item" text is in its script has no scans to read: not mistaken for scans.
  const scriptOnly = parseTracking(`<div id="tracking"><div class="tracking-list"></div></div><script>var h = '<div class="tracking-item"><div class="date">' + d + '</div></div>'</script>`)
  assert.ok(scriptOnly.ok && scriptOnly.data.scans.length === 0)
})

test('tracking pages: table and list fallbacks', () => {
  const r = parseTracking(fx('tracking-table.html'))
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

test('check-in only for recent deliveries (window 7 days)', () => {
  assert.equal(t.checkinWindowDays, 7, 'default window')
  const delivered = order({ flexship_status: 'Stock Out', tracking_no: '1', label_at: '2026-12-01T10:00:00Z', picked_up_at: '2026-12-01T11:00:00Z', last_scan_at: '2026-12-02T01:00:00Z', delivered_at: '2026-12-02T07:00:00Z' })
  const at = (days: number) => new Date(new Date('2026-12-02T07:00:00Z').getTime() + days * 86400_000)
  // Delivered 2 days ago: check-in kept (due after 3 days).
  assert.equal(computeStage(delivered, at(2), t), 'delivered')
  assert.equal(checkinSkipped(delivered, at(2), t), false)
  assert.equal(computeStage(delivered, at(5), t), 'check_in_due')
  assert.equal(computeStage(delivered, at(7), t), 'check_in_due', 'exactly 7 days: still inside the window')
  // Delivered 8 days ago, no check-in: done, no check-in, no case, no late item.
  assert.equal(computeStage(delivered, at(8), t), 'done')
  assert.equal(checkinSkipped(delivered, at(8), t), true)
  assert.deepEqual(expectedCases(delivered, at(8), t), [])
  assert.equal(dueForStage(delivered, 'done', t), null)
  const st = buildOrderStatus(delivered, [], [], t, at(8))
  assert.equal(st.stage, 'done')
  assert.deepEqual(st.late, [])
  assert.equal(st.team_line, 'Delivered on 2 Dec. No check-in (delivered more than 7 days ago).')
  assert.equal(teamLine(delivered, 'done', at(8), t), st.team_line)
  assert.ok(!CUSTOMER_FORBIDDEN.test(st.customer_line))
  // Checked in: the usual done line, never the skip line.
  const checked = order({ ...delivered, checked_in_at: '2026-12-05T00:00:00Z' }) as LineFacts
  assert.equal(computeStage(checked, at(8), t), 'done')
  assert.equal(checkinSkipped(checked, at(8), t), false)
  assert.match(teamLine(checked, 'done', at(8), t), /check-in done\.$/)
  // An old delivery read for the first time (weeks later) goes straight to done.
  assert.equal(computeStage(delivered, new Date('2026-12-28T00:00:00Z'), t), 'done')
  // The window is a target: 10 days keeps day 8 in check-in.
  const wide = { ...t, checkinWindowDays: 10 }
  assert.equal(computeStage(delivered, at(8), wide), 'check_in_due')
  assert.equal(teamLine(delivered, 'done', at(11), wide), 'Delivered on 2 Dec. No check-in (delivered more than 10 days ago).')
  // Settings: key, default, range 1–30.
  assert.equal(TARGET_KEYS.checkinWindowDays, 'order_checkin_window_days')
  assert.equal(targetsFromSettings([]).checkinWindowDays, 7, 'no settings row: default')
  assert.equal(targetsFromSettings([{ key: 'order_checkin_window_days', value: '14' }]).checkinWindowDays, 14)
  assert.equal(targetsFromSettings([{ key: 'order_checkin_window_days', value: '31' }]).checkinWindowDays, 7, 'out of range: default')
  assert.deepEqual(validateTargetEdit({ checkinWindowDays: '30' }), { ok: true, rows: [{ key: 'order_checkin_window_days', value: '30' }] })
  assert.equal(defaultSettingValue('order_checkin_window_days'), '7', 'no row: saving 7 is not a change')
  assert.equal(defaultSettingValue('dispatch_batches'), '14:00,18:00')
  assert.equal(defaultSettingValue('order_tracker_emails'), null)
  assert.equal(validateTargetEdit({ checkinWindowDays: '0' }).ok, false)
  assert.equal(validateTargetEdit({ checkinWindowDays: '31' }).ok, false)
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
  // Shopify has the fulfillment (else tracking_not_in_shopify, tested below), and the courier page
  // has been read once (else no courier case at all, tested below).
  const labelled = { flexship_status: 'Stock Out', tracking_no: '1', label_at: '2026-12-14T10:00:00Z', shopify_fulfilled_at: '2026-12-14T10:10:00Z', courier_read: true }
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
  const a = applyFlexshipRow(order(), { referenceNo: '27801', deliveryOrderId: 'DO-1', status: 'Stock Out', statusText: 'Stock Out', trackingNo: '630000000003', courier: null, dateAdded: null, stockOutDate: '2026-12-14T10:05:00.000Z', deliveredDate: null, marketplace: null }, now)
  assert.equal(a.error, undefined)
  assert.equal(a.patch.flexship_status, 'Stock Out')
  assert.equal(a.patch.tracking_no, '630000000003')
  assert.equal(a.patch.label_at, '2026-12-14T10:05:00.000Z')
  assert.ok(a.events.some((e) => e.kind === 'label') && a.events.some((e) => e.kind === 'imported'))
  const bad = applyFlexshipRow(order(), { referenceNo: '27801', deliveryOrderId: null, status: null, statusText: 'Teleported', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null }, now)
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
test('sent by hand (Office): a BOOM-like order is not a stock problem and is tracked from Shopify', () => {
  // Paid 9 Nov, Flexship: Insufficient Stock for ever; Office sent it with GDEX (Shopify fulfilled, MY number).
  const boom = order({
    order_name: '#26782', paid_at: '2026-11-09T04:00:00Z', placed_at: '2026-11-09T04:00:00Z',
    flexship_status: 'Insufficient Stock', flexship_stock_issue: true, flexship_read_at: '2026-12-18T05:00:00Z',
    shopify_fulfilled_at: '2026-11-18T07:00:00Z', shopify_tracking_no: 'MY37388709509',
  })
  const now = '2026-12-18T06:00:00Z'
  assert.equal(sentByHand(boom), true)
  assert.equal(sentByHand({ ...boom, flexship_status: null }), true, 'no Delivery Order in Flexship (read) + Shopify tracking no')
  assert.equal(sentByHand({ ...boom, flexship_status: null, flexship_read_at: null }), false, 'Flexship not read yet: unknown')
  assert.equal(sentByHand({ ...boom, shopify_tracking_no: null }), true, 'fulfilled in Shopify with no tracking number: still sent by hand (18 Dec)')
  assert.equal(sentByHand({ ...boom, shopify_tracking_no: null, shopify_fulfilled_at: null }), false, 'not fulfilled in Shopify: a real stock problem')
  assert.equal(sentByHand({ ...boom, flexship_status: 'Stock Out' }), false, 'shipped by Flexship')
  assert.equal(sentByHand({ ...boom, shopify_cancelled: true }), false)
  // No stock case and no "fulfilled but not shipped" case, even long overdue, even with the stock flag still set.
  const noLabel = types(boom, now)
  assert.ok(!noLabel.includes('insufficient_stock') && !noLabel.includes('fulfilled_not_shipped'), noLabel.join())
  assert.ok(types({ ...boom, shopify_tracking_no: null, shopify_fulfilled_at: null }, now).includes('insufficient_stock'), 'not fulfilled in Shopify: still a stock case')
  // Courier cases still apply: tracked like any parcel.
  const tracked = { ...boom, tracking_no: 'MY37388709509', label_at: '2026-11-18T07:00:00Z', flexship_stock_issue: false }
  assert.ok(types({ ...tracked, courier_read: true }, now).includes('not_picked_up'))
  assert.ok(!types(tracked, now).includes('not_picked_up'), 'courier page never read: no courier case')
  assert.deepEqual(types({ ...tracked, picked_up_at: '2026-11-18T07:28:37Z', delivered_at: '2026-11-19T04:06:07Z' }, now), [])
  // Flexship row "Insufficient Stock" for a hand-sent order: no stock flag, no stock event.
  const a = applyFlexshipRow({ ...boom, flexship_stock_issue: false }, { referenceNo: '26782', deliveryOrderId: 'DO-9', status: 'Insufficient Stock', statusText: 'Insufficient Stock', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null }, new Date(now))
  assert.equal(a.patch.flexship_stock_issue, undefined)
  assert.ok(!a.events.some((e) => e.kind === 'insufficient_stock'))
  const a2 = applyFlexshipRow(boom, { referenceNo: '26782', deliveryOrderId: 'DO-9', status: 'Insufficient Stock', statusText: 'Insufficient Stock', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null }, new Date(now))
  assert.equal(a2.patch.flexship_stock_issue, false, 'an old stock flag is cleared')
  const real = applyFlexshipRow(order(), { referenceNo: '27801', deliveryOrderId: 'DO-1', status: 'Insufficient Stock', statusText: 'Insufficient Stock', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null }, new Date(now))
  assert.equal(real.patch.flexship_stock_issue, true, 'a normal order is still a stock issue')
  // Courier from the number.
  assert.equal(courierFor('MY37388709509'), 'GDEX')
  assert.equal(courierFor('my37388709509'), 'GDEX')
  assert.equal(courierFor('630000000003'), 'J&T Express')
  assert.equal(courierFor(null), null)
  // Status and team line.
  const st = buildOrderStatus(tracked, [], [], t, new Date(now))
  assert.equal(st.sent_by_hand, true)
  assert.equal(st.courier, 'GDEX')
  assert.equal(st.tracking_link, null, 'the J&T site does not know GDEX numbers')
  assert.ok(st.flexship_link?.includes('MY37388709509'))
  assert.match(st.team_line, /^Sent by hand \(Office\)\. /)
  assert.ok(!/J&T|insufficient stock/i.test(st.team_line), st.team_line)
  const jt = buildOrderStatus(order({ tracking_no: '630000000003', label_at: '2026-12-14T10:00:00Z' }), [], [], t, new Date(now))
  assert.equal(jt.sent_by_hand, false)
  assert.equal(jt.courier, 'J&T')
  assert.ok(jt.tracking_link)
  assert.ok(!CUSTOMER_FORBIDDEN.test(st.customer_line), st.customer_line)
})

test('sent by hand, no tracking (festive/patch, 18 Dec #26476): fulfilled in Shopify, no Flexship DO → done, never chased', () => {
  // Paid 20 Nov, fulfilled in Shopify 23 Nov with NO tracking number; Flexship read: no Delivery Order.
  const hand = order({
    order_name: '#26476', paid_at: '2026-11-20T04:00:00Z', placed_at: '2026-11-20T04:00:00Z',
    shopify_fulfilled_at: '2026-11-23T03:30:00Z', shopify_tracking_no: null, flexship_status: null, flexship_read_at: '2026-12-18T10:00:00Z',
  })
  const now = new Date('2026-12-18T10:17:00Z')
  assert.equal(sentByHand(hand), true, 'a Shopify fulfillment counts, with or without a tracking number')
  assert.equal(computeStage(hand, now, tOff), 'done')
  assert.equal(computeStage(hand, now, t), 'done', 'check-in on too: nothing to check in on')
  assert.deepEqual(types(hand, now.toISOString()), [], 'no case: not_shipped / fulfilled_not_shipped / stock')
  assert.equal(orderStuckAt(hand), null, 'not stuck anywhere')
  const team = teamLine(hand, 'done', now, tOff)
  assert.equal(team, 'Placed by hand in Flexship, no tracking. Fulfilled in Shopify on 23 Nov.', 'no Delivery Order for the Reference No: the team placed it by hand IN FLEXSHIP (21 Dec)')
  const cust = customerLine(hand, 'done', now, tOff)
  assert.equal(cust, 'Your socks were sent on 23 Nov.')
  assert.ok(!CUSTOMER_FORBIDDEN.test(cust), cust)
  const st = buildOrderStatus(hand, [], [], tOff, now)
  assert.equal(st.stage, 'done')
  assert.equal(st.sent_by_hand, true)
  assert.deepEqual(st.late, [])
  // Insufficient Stock in Flexship, no tracking: the same.
  assert.equal(computeStage({ ...hand, flexship_status: 'Insufficient Stock' }, now, tOff), 'done')
  // Not sent by hand: Flexship not read yet, or Flexship has a Delivery Order, or not fulfilled.
  assert.equal(sentByHand({ ...hand, flexship_read_at: null }), false, 'Flexship not read yet: unknown')
  assert.notEqual(computeStage({ ...hand, flexship_read_at: null }, now, tOff), 'done')
  assert.equal(sentByHand({ ...hand, flexship_status: 'Pending' }), false, 'a Delivery Order: Flexship has it')
  assert.equal(computeStage({ ...hand, flexship_status: 'Pending' }, now, tOff), 'in_flexship')
  assert.equal(sentByHand({ ...hand, shopify_fulfilled_at: null }), false, 'not fulfilled: a real "not in Flexship"')
  assert.equal(computeStage({ ...hand, shopify_cancelled: true }, now, tOff), 'cancelled')
  // With a Shopify tracking number: tracked from Shopify as before (not done until delivered).
  const tracked = { ...hand, shopify_tracking_no: '630000000099', tracking_no: '630000000099', label_at: '2026-11-23T03:30:00Z' }
  assert.equal(sentByHand(tracked), true)
  assert.equal(computeStage(tracked, now, tOff), 'label')
  assert.match(teamLine(tracked, 'label', now, tOff), /^Placed by hand in Flexship\. /, 'a J&T number: placed by hand in Flexship, not Office')
  assert.equal(computeStage({ ...tracked, picked_up_at: '2026-11-23T08:00:00Z', delivered_at: '2026-11-24T04:00:00Z' }, now, tOff), 'done')
  assert.equal(customerLine({ ...tracked, delivered_at: '2026-11-24T04:00:00Z' }, 'done', now, tOff), 'Your socks were delivered on 24 Nov.')
})

test('chase never includes an order Shopify shows fulfilled, unless tracking-based (fulfilled_not_shipped with a DO)', () => {
  const ful = order({ shopify_fulfilled_at: '2026-12-14T05:00:00Z', flexship_read_at: '2026-12-15T00:00:00Z' })
  assert.equal(fulfilledOutsideFlexship(ful, null), true, 'fulfilled, no DO = sent by hand')
  assert.equal(chaseable('not_shipped', ful, null), false)
  assert.equal(chaseable('fulfilled_not_shipped', ful, null), false, 'no DO: not tracking-based')
  const withDo = { ...ful, flexship_status: 'Packed' }
  assert.equal(fulfilledOutsideFlexship(withDo, 'DO-1'), false)
  assert.equal(chaseable('fulfilled_not_shipped', withDo, 'DO-1'), true, 'Flexship has the DO: chase the tracking')
  assert.equal(chaseable('not_shipped', withDo, 'DO-1'), false, 'fulfilled: only the tracking-based case')
  assert.equal(chaseable('insufficient_stock', withDo, 'DO-1'), false)
  assert.equal(chaseable('not_shipped', order(), null), true, 'not fulfilled: chased as before')
  assert.equal(chaseable('not_shipped', order({ flexship_status: 'Pending' }), 'DO-2'), true)
  assert.equal(fulfilledOutsideFlexship({ ...ful, shopify_cancelled: true }, null), false, 'cancelled is its own thing')
  // A superseded message never counts as history: its orders are due again.
  const ev = [{ order_tracking_id: 'o1', at: '2026-12-18T10:18:00Z', body: 'Flexship chase [Shopify → Flexship] draft · c-old' }]
  assert.equal(readHistory(ev).get('o1')?.get('Shopify → Flexship')?.times, 1)
  assert.equal(readHistory(ev, new Set(['c-old'])).get('o1'), undefined)
  assert.equal(readHistory(ev, new Set(['c-other'])).get('o1')?.get('Shopify → Flexship')?.times, 1)
  assert.equal(isSuperseded('Superseded: #26476 fulfilled in Shopify'), true)
  assert.equal(isSuperseded('WhatsApp is not connected'), false)
  assert.equal(isSuperseded(null), false)
})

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

test('customer message (WhatsApp, filled in): every stage, EN and BM', () => {
  // Words a BM message must not use either (warehouse, courier, system, staff).
  const BM_FORBIDDEN = /gudang|kurier|kurir|sistem|\bstaf\b|pekerja/i
  const body = (m: string) => m.slice(0, m.lastIndexOf(SIGN_OFF)) // the sign-off is the brand, not a staff mention
  const jt = { tracking_no: '630000000003', courier: 'J&T Express', label_at: '2026-12-14T10:00:00Z' }
  // Paid Mon 14 Dec 10:00 MYT, Peninsula: delivery due by Fri 18 Dec.
  const cases: { want: Stage; o: Partial<OrderRow>; now: string; late?: boolean; shipped?: boolean; hand?: boolean }[] = [
    { want: 'placed_paid', o: {}, now: '2026-12-14T03:00:00Z' },
    { want: 'in_flexship', o: { flexship_status: 'Pending' }, now: '2026-12-14T03:00:00Z' },
    { want: 'refused', o: { flexship_refused_reason: 'Product not found' }, now: '2026-12-14T03:00:00Z' },
    { want: 'label', o: { flexship_status: 'Stock Out', ...jt }, now: '2026-12-14T12:00:00Z' },
    { want: 'picked_up', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z' }, now: '2026-12-14T12:00:00Z', shipped: true },
    { want: 'in_transit', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', last_scan_at: '2026-12-15T02:00:00Z', last_scan_place: 'J&T Shah Alam Gateway' }, now: '2026-12-15T03:00:00Z', shipped: true },
    { want: 'out_for_delivery', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', out_for_delivery_at: '2026-12-16T01:00:00Z' }, now: '2026-12-16T02:00:00Z', shipped: true },
    { want: 'delivered', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', delivered_at: '2026-12-16T05:00:00Z' }, now: '2026-12-16T06:00:00Z' },
    { want: 'check_in_due', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', delivered_at: '2026-12-16T05:00:00Z' }, now: '2026-12-19T06:00:00Z' },
    { want: 'done', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', delivered_at: '2026-12-16T05:00:00Z', checked_in_at: '2026-12-19T07:00:00Z' }, now: '2026-12-20T06:00:00Z' },
    { want: 'done', o: { shopify_fulfilled_at: '2026-12-15T03:00:00Z', flexship_status: 'Insufficient Stock' }, now: '2026-12-20T06:00:00Z', hand: true },
    // Late: past Fri 18 Dec, not delivered.
    { want: 'placed_paid', o: {}, now: '2026-12-19T06:00:00Z', late: true },
    { want: 'label', o: { flexship_status: 'Stock Out', ...jt }, now: '2026-12-19T06:00:00Z', late: true },
    { want: 'in_transit', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', last_scan_at: '2026-12-19T02:00:00Z', last_scan_place: 'Ipoh DC' }, now: '2026-12-19T06:00:00Z', late: true, shipped: true },
    { want: 'out_for_delivery', o: { ...jt, picked_up_at: '2026-12-14T10:30:00Z', out_for_delivery_at: '2026-12-19T01:00:00Z' }, now: '2026-12-19T06:00:00Z', late: true, shipped: true },
    // Sunday: the next batch after Sat 19 Dec 18:00 MYT is Mon 21 Dec, never Sunday.
    { want: 'placed_paid', o: { paid_at: '2026-12-19T11:00:00Z', placed_at: '2026-12-19T11:00:00Z' }, now: '2026-12-19T11:00:00Z' },
    { want: 'placed_paid', o: { paid_at: '2026-12-20T02:00:00Z', placed_at: '2026-12-20T02:00:00Z' }, now: '2026-12-20T02:00:00Z' },
  ]
  const seen = new Set<string>()
  for (const c of cases) {
    const st = buildOrderStatus(order(c.o), [], [], t, new Date(c.now))
    assert.equal(st.stage, c.want, `stage for ${JSON.stringify(c.o)}`)
    assert.equal(st.delivery_late, !!c.late, `late flag for ${c.want} at ${c.now}`)
    seen.add(st.stage)
    for (const lang of ['en', 'bm'] as MessageLang[]) {
      const m = customerMessage(st, lang)
      assert.ok(m, `${c.want} ${lang} has a message`)
      const what = `${c.want}${c.late ? ' (late)' : ''} ${lang}: ${m}`
      assert.ok(m.startsWith(lang === 'en' ? 'Hi Test! 👋' : 'Hai Test! 👋'), what)
      assert.ok(m.includes('#27801'), `order number: ${what}`)
      assert.ok(m.trimEnd().endsWith(SIGN_OFF), `sign-off: ${what}`)
      assert.ok(!CUSTOMER_FORBIDDEN.test(body(m)), `forbidden word: ${what}`)
      assert.ok(!BM_FORBIDDEN.test(m), `forbidden BM word: ${what}`)
      assert.ok(!/flexship|warehouse|courier|j&t|jnt|gdex|system|staff/i.test(body(m)), what)
      assert.ok(!/(on|pada|by|sebelum) (Sunday|Ahad)/.test(m), `never Sunday as a ship or update day: ${what}`)
      if (st.expected_ship_batch) assert.notEqual(new Date(new Date(st.expected_ship_batch).getTime() + 8 * 3600_000).getUTCDay(), 0)
      const free = /1 free pair|1 pasang stokin percuma/.test(m)
      assert.equal(free, !!c.late, `free pair only when late: ${what}`)
      if (c.late) {
        assert.ok(/Sorry it's taking longer|maaf, ia ambil masa lebih lama/i.test(m), what)
        assert.ok(/I'll always be here until this is sorted\.|Saya akan sentiasa ada sampai perkara ni selesai\./.test(m), what)
        assert.ok(!/because|due to|kerana cuti|sebab/i.test(m.split('\n')[1]), `no excuse: ${what}`)
        assert.ok(/update you by \w+day \d+ \w+, \d+(:\d+)?pm|update anda sebelum \w+ \d+ \w+, \d+(:\d+)?pm/.test(m), `firm update time: ${what}`)
      }
      const link = 'https://www.jtexpress.my/tracking/630000000003'
      if (c.shipped) {
        assert.equal(m.split(link).length - 1, 1, `tracking link once when shipped: ${what}`)
        assert.ok(m.includes('630000000003'))
      } else assert.ok(!m.includes(link), `no tracking link before shipping: ${what}`)
      if (c.want === 'check_in_due') assert.ok(/How are the socks\?|Macam mana stokin tu\?/.test(m), what)
      else assert.ok(!/How are the socks|Macam mana stokin/.test(m), what)
      if (c.hand) assert.ok(/were sent on 15 Dec\.|telah dihantar pada 15 Dis\./.test(m), what)
      // Short: at most 7 lines.
      assert.ok(m.split('\n').length <= 7, what)
    }
  }
  for (const s of STAGES) if (s !== 'cancelled') assert.ok(seen.has(s), `stage ${s} covered`)
  // Firm days.
  const placed = customerMessage(buildOrderStatus(order(), [], [], t, new Date('2026-12-14T03:00:00Z')), 'en')!
  assert.ok(placed.includes('on the way on Monday 14 Dec and should reach you by Friday 18 Dec'), placed)
  const placedBm = customerMessage(buildOrderStatus(order(), [], [], t, new Date('2026-12-14T03:00:00Z')), 'bm')!
  assert.ok(placedBm.includes('dihantar keluar pada Isnin 14 Dis dan dijangka sampai sebelum Jumaat 18 Dis'), placedBm)
  const sat = customerMessage(buildOrderStatus(order({ paid_at: '2026-12-19T11:00:00Z', placed_at: '2026-12-19T11:00:00Z' }), [], [], t, new Date('2026-12-19T11:00:00Z')), 'en')!
  assert.ok(sat.includes('on the way on Monday 21 Dec'), `Saturday evening ships Monday, not Sunday: ${sat}`)
  const transit = customerMessage(buildOrderStatus(order(cases[5].o), [], [], t, new Date(cases[5].now)), 'en')!
  assert.ok(transit.includes('now in Shah Alam'), transit)
  const late = customerMessage(buildOrderStatus(order(), [], [], t, new Date('2026-12-19T06:00:00Z')), 'en')!
  assert.ok(late.includes('update you by Saturday 19 Dec, 6pm'), late)
  // Cancelled: no message.
  const cancelled = buildOrderStatus(order({ shopify_cancelled: true }), [], [], t, new Date('2026-12-14T03:00:00Z'))
  assert.equal(cancelled.stage, 'cancelled')
  assert.equal(customerMessage(cancelled, 'en'), null)
  assert.equal(customerMessage(cancelled, 'bm'), null)
  // No usable name.
  const noName = customerMessage(buildOrderStatus(order({ customer_name: null }), [], [], t, new Date('2026-12-14T03:00:00Z')), 'en')!
  assert.ok(noName.startsWith('Hi there! 👋'), noName)
  assert.equal(firstName('aisyah binti ahmad'), 'Aisyah')
  assert.equal(firstName('  '), null)
  assert.equal(msgDay('2026-12-20T02:00:00Z', 'bm'), 'Ahad 20 Dis')
  // The wa.me link carries the text, encoded, and the number as digits.
  assert.equal(waMeMessageLink('+60 12-000 0001', 'Hi! 👋\nA & B'), `https://wa.me/60120000001?text=${encodeURIComponent('Hi! 👋\nA & B')}`)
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

// ── The real client against the mock portal (sign-in proof, GET search) ─────────────────────
// ── Check-in switched off (the default) ─────────────────────────────────────────────────────
test('check-in off by default: delivered = done, no check-in stage, case or line', () => {
  assert.equal(tOff.checkinEnabled, false, 'default off')
  assert.equal(TARGET_KEYS.checkinEnabled, 'order_checkin_enabled')
  assert.equal(targetsFromSettings([]).checkinEnabled, false)
  assert.equal(targetsFromSettings([{ key: 'order_checkin_enabled', value: 'true' }]).checkinEnabled, true)
  assert.equal(defaultSettingValue('order_checkin_enabled'), 'false')
  assert.deepEqual(validateTargetEdit({ checkinEnabled: true }), { ok: true, rows: [{ key: 'order_checkin_enabled', value: 'true' }] })
  const delivered = order({ flexship_status: 'Stock Out', tracking_no: '1', label_at: '2026-12-01T10:00:00Z', picked_up_at: '2026-12-01T11:00:00Z', last_scan_at: '2026-12-02T01:00:00Z', delivered_at: '2026-12-02T07:00:00Z', shopify_fulfilled_at: '2026-12-01T10:10:00Z' })
  for (const days of [0, 2, 5, 8]) {
    const now = new Date(new Date('2026-12-02T07:00:00Z').getTime() + days * 86400_000)
    assert.equal(computeStage(delivered, now, tOff), 'done', `day ${days}`)
    assert.equal(checkinSkipped(delivered, now, tOff), false, 'no "skipped" note when check-in is off')
    assert.deepEqual(expectedCases({ ...delivered, courier_read: true }, now, tOff), [])
    assert.equal(teamLine(delivered, 'done', now, tOff), 'Delivered on 2 Dec.')
  }
  assert.equal(computeStage(delivered, new Date('2026-12-05T08:00:00Z'), t), 'check_in_due', 'switch on: today\'s behaviour')
  const st = buildOrderStatus(delivered, [], [], tOff, new Date('2026-12-05T08:00:00Z'))
  assert.equal(st.stage, 'done')
  assert.deepEqual(st.late, [])
})

// ── No false courier cases ──────────────────────────────────────────────────────────────────
test('courier cases only after the courier page has been read once', () => {
  // A Nov order labelled long ago, read again on 18 Dec: before the first courier read no
  // not_picked_up / stuck / late_delivery (the 18 Dec false-case flood: 51 cases on Nov orders).
  const nov = order({ paid_at: '2026-11-20T02:00:00Z', placed_at: '2026-11-20T02:00:00Z', flexship_status: 'Stock Out', tracking_no: '630000000099', label_at: '2026-11-20T10:00:00Z', shopify_fulfilled_at: '2026-11-20T10:05:00Z' })
  const now = '2026-12-18T06:00:00Z'
  assert.deepEqual(types(nov, now), [], 'not read yet: nothing')
  assert.deepEqual(types({ ...nov, courier_read: false }, now), [])
  assert.deepEqual(types({ ...nov, courier_read: true }, now), ['late_delivery', 'not_picked_up'], 'read, no scans: real cases')
  // A scan on the order is proof of a read.
  const moving = { ...nov, picked_up_at: '2026-11-20T11:00:00Z', last_scan_at: '2026-11-21T11:00:00Z' }
  assert.deepEqual(types(moving, now), ['late_delivery', 'stuck'])
  // Stock and Flexship cases are not gated.
  assert.deepEqual(types(order({ flexship_status: 'Insufficient Stock', flexship_stock_issue: true }), '2026-12-14T05:00:00Z'), ['insufficient_stock'])
})

test('tracking_not_in_shopify: Flexship shipped, Shopify has no fulfillment after 6 h', () => {
  // #28029-like: Stock Out with a tracking no, Shopify unfulfilled.
  const o = order({ order_name: '#28029', flexship_status: 'Stock Out', tracking_no: '630000000029', label_at: '2026-12-14T10:00:00Z' })
  assert.equal(TRACKING_NOT_IN_SHOPIFY_HOURS, 6)
  assert.deepEqual(types(o, '2026-12-14T15:59:00Z'), [])
  assert.deepEqual(types(o, '2026-12-14T16:01:00Z'), ['tracking_not_in_shopify'])
  const c = expectedCases(o, new Date('2026-12-14T16:01:00Z'), t)[0]
  assert.match(c.summary, /tracking 630000000029/)
  assert.ok(INSTANT_ALERT_TYPES.includes('tracking_not_in_shopify'))
  assert.deepEqual(types({ ...o, shopify_fulfilled_at: '2026-12-14T16:00:00Z' }, '2026-12-14T16:01:00Z'), [], 'Shopify updated: resolves')
  // #28031-like: status Complete Distribution, no tracking no yet: counts from payment.
  const cd = order({ flexship_status: 'Complete Distribution' })
  assert.deepEqual(types(cd, '2026-12-14T07:59:00Z'), [])
  assert.ok(types(cd, '2026-12-14T08:01:00Z').includes('tracking_not_in_shopify'))
  assert.ok(!types(order({ flexship_status: 'Picking Completed' }), '2026-12-14T08:01:00Z').includes('tracking_not_in_shopify'))
  // Never for delivered, cancelled or sent-by-hand orders.
  assert.deepEqual(types({ ...o, delivered_at: '2026-12-14T15:00:00Z' }, '2026-12-14T16:01:00Z'), [])
  assert.deepEqual(types({ ...o, shopify_cancelled: true }, '2026-12-14T16:01:00Z'), [])
  const s = caseStuckAt('tracking_not_in_shopify', o)
  assert.deepEqual(s, { stuckAt: 'Flexship → Shopify (tracking not updated)', chase: 'Flexship', since: '2026-12-14T10:00:00Z' })
})

// ── Where it is stuck ───────────────────────────────────────────────────────────────────────
test('stuck at, since, and who to chase', () => {
  assert.equal(fmtStuck(30 * 3600_000), '1 d 6 h')
  assert.equal(fmtStuck(48 * 3600_000), '2 d')
  assert.equal(fmtStuck(5 * 3600_000 + 59 * 60_000), '5 h')
  assert.equal(fmtStuck(40 * 60_000), '40 min')
  const paid = '2026-12-14T02:00:00Z'
  const at = (o: Partial<OrderRow>, facts = {}) => orderStuckAt(order(o), facts)
  assert.deepEqual(at({}), { stuckAt: 'Shopify → Flexship', chase: 'Flexship', since: paid })
  assert.deepEqual(at({ flexship_status: 'Pending' }, { importedAt: '2026-12-14T03:00:00Z' }), { stuckAt: 'Flexship (not packed)', chase: 'Flexship', since: '2026-12-14T03:00:00Z' })
  assert.equal(at({ flexship_status: 'Insufficient Stock', flexship_stock_issue: true })!.stuckAt, 'Flexship (not packed)')
  assert.equal(at({ flexship_status: 'Picking Completed' })!.stuckAt, 'Flexship (packed, not handed to courier)')
  assert.equal(at({ flexship_status: 'Complete Distribution', tracking_no: '1', label_at: paid })!.stuckAt, 'Flexship (packed, not handed to courier)')
  assert.deepEqual(at({ flexship_status: 'Stock Out', tracking_no: '1', label_at: '2026-12-14T10:00:00Z' }), { stuckAt: 'Courier (not picked up)', chase: 'Courier', since: '2026-12-14T10:00:00Z' })
  assert.deepEqual(at({ flexship_status: 'Stock Out', tracking_no: '1', label_at: paid, picked_up_at: '2026-12-14T11:00:00Z', last_scan_at: '2026-12-15T01:00:00Z' }), { stuckAt: 'Courier (in transit, no scan)', chase: 'Courier', since: '2026-12-15T01:00:00Z' })
  assert.equal(at({ flexship_status: 'Stock Out', tracking_no: '1', label_at: paid, picked_up_at: paid, problem_scan_at: '2026-12-15T02:00:00Z' })!.stuckAt, 'Courier (problem scan)')
  assert.deepEqual(at({ flexship_status: 'Insufficient Stock', shopify_tracking_no: 'MY1', shopify_fulfilled_at: '2026-12-15T00:00:00Z' }), { stuckAt: 'Office (sent by hand)', chase: 'Office', since: '2026-12-15T00:00:00Z' })
  assert.equal(at({ delivered_at: paid }), null)
  assert.equal(chaseFor('Office (sent by hand)'), 'Office')
  for (const s of STUCK_AT) assert.ok(['Flexship', 'Courier', 'Office'].includes(chaseFor(s)), s)
  // The summary line.
  const info = at({ flexship_status: 'Pending' })
  assert.equal(caseSummary('Not shipped', info, new Date('2026-12-15T08:00:00Z')), 'Not shipped · Stuck at: Flexship (not packed) since 14 Dec, 10am (stuck 1 d 6 h) · Chase: Flexship')
  assert.equal(caseSummary('X', null, new Date()), 'X')
  // Case-level: link down and refused are Shopify → Flexship; stock is not packed.
  assert.equal(caseStuckAt('flexship_link_down', order())!.stuckAt, 'Shopify → Flexship')
  assert.equal(caseStuckAt('refused_by_flexship', order({ flexship_refused_reason: 'x' }))!.stuckAt, 'Shopify → Flexship')
  assert.equal(caseStuckAt('insufficient_stock', order({ flexship_status: 'Insufficient Stock' }))!.stuckAt, 'Flexship (not packed)')
  assert.equal(caseStuckAt('not_picked_up', order({ flexship_status: 'Stock Out', tracking_no: '1', label_at: paid }))!.chase, 'Courier')
})

// ── Insufficient stock by SKU ───────────────────────────────────────────────────────────────
test('Seller SKU lines: parsed, and put in the stock case summary', () => {
  assert.deepEqual(skusFromText('Seller SKU: KB-8B x 1'), [{ sku: 'KB-8B', qty: 1 }])
  assert.deepEqual(skusFromText('KB-8B ×2, KB-12B (Qty: 3)'), [{ sku: 'KB-8B', qty: 2 }, { sku: 'KB-12B', qty: 3 }])
  assert.deepEqual(skusFromText('Seller SKU: KB-5B x 2 Seller SKU: KB-8B x 1 Seller SKU: KB-5B x 1'), [{ sku: 'KB-5B', qty: 3 }, { sku: 'KB-8B', qty: 1 }])
  assert.deepEqual(skusFromText('nothing here'), [])
  assert.equal(fmtSkus([{ sku: 'KB-8B', qty: 1 }, { sku: 'KB-12B', qty: 2 }]), 'KB-8B ×1, KB-12B ×2')
  assert.deepEqual(parseSkuText('KB-8B ×1, KB-12B ×2'), [{ sku: 'KB-8B', qty: 1 }, { sku: 'KB-12B', qty: 2 }])
  // A Delivery Order table with a Seller SKU column.
  const html = `<table><thead><tr><th>Delivery Order ID</th><th>Shipping Note</th><th>Seller SKU</th><th>Order Status</th></tr></thead>
    <tbody><tr><td>DO-1</td><td>#27804</td><td>KB-8B x 1<br>KB-5B x 2</td><td>Insufficient Stock</td></tr></tbody></table>`
  const r = parseOrderList(html)
  assert.ok(r.ok, r.ok ? '' : r.reason)
  if (!r.ok) return
  assert.deepEqual(r.data.rows[0].skus, [{ sku: 'KB-8B', qty: 1 }, { sku: 'KB-5B', qty: 2 }])
  const p = pickOrderRow(r.data.rows, '27804')
  assert.ok(p.ok && p.data)
  if (p.ok && p.data) assert.deepEqual(p.data.skus, [{ sku: 'KB-8B', qty: 1 }, { sku: 'KB-5B', qty: 2 }])
  // No SKU column and no "Seller SKU" text: none.
  const plain = parseOrderList(fx('order-list.html').replace(/<tr><td colspan="8">[\s\S]*?<\/tr>/g, ''))
  assert.ok(plain.ok && plain.data.rows.every((x) => (x.skus ?? []).length === 0))
  // The stock case says which SKUs.
  const c = expectedCases({ ...order({ flexship_status: 'Insufficient Stock', flexship_stock_issue: true }), skus: 'KB-8B ×1' }, new Date('2026-12-14T05:00:00Z'), t)
  assert.match(c[0].summary, /: KB-8B ×1$/)
  // applyFlexshipRow records the SKUs on the stock event.
  const a = applyFlexshipRow(order(), { referenceNo: '27804', deliveryOrderId: 'DO-1', status: 'Insufficient Stock', statusText: 'Insufficient Stock', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null, skus: [{ sku: 'KB-8B', qty: 1 }] }, new Date('2026-12-14T05:00:00Z'))
  assert.equal(a.events.find((e) => e.kind === 'insufficient_stock')?.raw_label, 'KB-8B ×1')
  assert.equal(a.events.find((e) => e.kind === 'imported')?.raw_label, 'Delivery Order DO-1')
})

test('Seller SKU: the real two-row Delivery Order layout (21 Dec 2026, #28119)', () => {
  // The live text of row 2, and the multi-SKU shapes seen on the portal.
  const live = 'Reference No: #28119 Marketplace Order ID: #7091000000119 Marketplace Status : Open MYR 76.9 Seller SKU - KB-8B (1)'
  assert.deepEqual(skusFromText(live), [{ sku: 'KB-8B', qty: 1 }])
  assert.equal(referenceNoFromText(live), '28119')
  assert.deepEqual(skusFromText('Seller SKU - H6 (1) H10 (1) H34 (1)'), [{ sku: 'H6', qty: 1 }, { sku: 'H10', qty: 1 }, { sku: 'H34', qty: 1 }])
  assert.deepEqual(skusFromText('Seller SKU - C27 (1) M1 (1) M6 (1)'), [{ sku: 'C27', qty: 1 }, { sku: 'M1', qty: 1 }, { sku: 'M6', qty: 1 }])
  // Any case, with or without a dash, kept as Flexship writes it; the same SKU twice adds up.
  assert.deepEqual(skusFromText('Seller SKU - KB-8B (1) C26 (2) H12 (1) PKOLOMEE (1) CBlack3P (3) AForest5P (1) MX25 (1) GX (4) C26 (1)'), [
    { sku: 'KB-8B', qty: 1 }, { sku: 'C26', qty: 3 }, { sku: 'H12', qty: 1 }, { sku: 'PKOLOMEE', qty: 1 },
    { sku: 'CBlack3P', qty: 3 }, { sku: 'AForest5P', qty: 1 }, { sku: 'MX25', qty: 1 }, { sku: 'GX', qty: 4 },
  ])
  assert.deepEqual(skusFromText('Reference No: #1 MYR 76.9 Seller SKU -'), [], '"Seller SKU -" with nothing after it')
  assert.deepEqual(skusFromText('Reference No: #1 Marketplace Status : Open MYR 76.9'), [], 'no Seller SKU line: MYR / numbers are not SKUs')
  assert.equal(referenceNoFromText('Marketplace Status : Open'), null)
  // Each SKU span read on its own (the label colour does not matter).
  const spans = '<span>Reference No: #28119</span> <span class="label label-default">Seller SKU -</span> <span class="label label-danger">KB-8B (1)</span> <span class="label label-success">CBlack3P (2)</span>'
  assert.deepEqual(skusFromDetailHtml(spans), [{ sku: 'KB-8B', qty: 1 }, { sku: 'CBlack3P', qty: 2 }])
  // A span that does not read as "CODE (qty)": fall back to the text.
  assert.deepEqual(skusFromDetailHtml('<span class="label label-default">Seller SKU -</span> <span class="label label-danger">KB-8B</span> (1)'), [{ sku: 'KB-8B', qty: 1 }])
  // fmtSkus/parseSkuText round-trip keeps mixed case ("Stuck on stock" reads it back).
  assert.deepEqual(parseSkuText(fmtSkus([{ sku: 'CBlack3P', qty: 1 }, { sku: 'GX', qty: 2 }])), [{ sku: 'CBlack3P', qty: 1 }, { sku: 'GX', qty: 2 }])

  // The fixture page: each order row gets the detail row under it (Reference No + SKUs).
  const r = parseOrderList(fx('order-list.html'))
  assert.ok(r.ok, r.ok ? '' : r.reason)
  if (!r.ok) return
  assert.equal(r.data.rows.length, 4, 'detail rows are not orders')
  const by = (ref: string) => r.data.rows.find((x) => x.referenceNo === ref)!
  assert.deepEqual(by('27801').skus, [], 'no Seller SKU line')
  assert.deepEqual(by('27802').skus, [{ sku: 'H6', qty: 1 }, { sku: 'H10', qty: 1 }, { sku: 'H34', qty: 1 }])
  assert.deepEqual(by('27803').skus, [{ sku: 'CBlack3P', qty: 1 }, { sku: 'AForest5P', qty: 2 }, { sku: 'PKOLOMEE', qty: 1 }])
  assert.deepEqual(by('27804').skus, [{ sku: 'KB-8B', qty: 1 }])
  assert.equal(by('27804').statusText, 'Insufficient Stock', 'status inside <span class="order_status order_status_6">')
  assert.equal(by('27804').deliveryOrderId, 'DO-90004')
  const p = pickOrderRow([by('27804')], '#27804')
  assert.ok(p.ok && p.data)
  if (p.ok && p.data) {
    assert.deepEqual(p.data.skus, [{ sku: 'KB-8B', qty: 1 }])
    assert.equal(p.data.status, 'Insufficient Stock')
    assert.equal(fmtSkus(p.data.skus ?? []), 'KB-8B ×1', "C-0067's summary text")
  }

  // The Reference No confirms the row is the searched order's: another order's row is dropped.
  const other = pickOrderRow([by('27804')], '2780')
  assert.deepEqual(other, { ok: true, data: null }, 'a search for #2780 that only finds #27804 is not #2780')
  const two = pickOrderRow([by('27802'), by('27804')], '27804')
  assert.ok(two.ok && two.data?.deliveryOrderId === 'DO-90004', 'two rows back: the one whose Reference No matches')

  // A detail row with no order row above it is ignored; an order row with no detail row still reads.
  const loose = parseOrderList(`<table><thead><tr><td>Delivery Order ID</td><td>Shipping Note</td><td>Order Status</td></tr></thead><tbody>
    <tr><td colspan="8">Reference No: #1 Seller SKU - KB-8B (1)</td></tr>
    <tr><td>DO-2</td><td></td><td>Pending</td></tr></tbody></table>`)
  assert.ok(loose.ok && loose.data.rows.length === 1 && loose.data.rows[0].deliveryOrderId === 'DO-2' && !loose.data.rows[0].referenceNo && (loose.data.rows[0].skus ?? []).length === 0)
})

// ── Chase Flexship (pure) ───────────────────────────────────────────────────────────────────
// Dates: Mon 14 Dec 2026 … Sat 19, Sun 20, Mon 21. MYT = UTC+8.
const ci = (n: number, placedAt: string, stuckAt: ChaseItem['stuckAt'] = 'Flexship (not packed)', over: Partial<ChaseItem> = {}): ChaseItem => ({
  orderId: `o${n}`, orderName: `#2800${n}`, caseId: `c${n}`, caseNo: `C-000${n}`, stuckAt, since: placedAt, placedAt,
  deliveryOrderId: `DO-${n}`, trackingNo: null, flexshipStatus: 'Pending', refusedReason: null, skus: 'KB-8B ×1', ...over,
})
const hist = (rows: [string, string, string][]) => readHistory(rows.map(([id, at, body]) => ({ order_tracking_id: id, at, body })))
const testMode = DEFAULT_CHASE
const live = { ...DEFAULT_CHASE, send: true }

test('chase settings: defaults, test mode, hours', () => {
  assert.deepEqual(DEFAULT_CHASE, { enabled: true, send: false, whatsapp: '+60 11-3255 9998', hoursFrom: 540, hoursTo: 1140, afterHours: 24 })
  assert.deepEqual(chaseFromSettings([]), DEFAULT_CHASE)
  assert.equal(chaseFromSettings([{ key: 'order_chase_send', value: 'true' }]).send, true)
  assert.equal(chaseFromSettings([{ key: 'order_chase_send', value: 'yes please' }]).send, false, 'unclear: test mode')
  assert.deepEqual(parseChaseHours('09:00-19:00'), [540, 1140])
  assert.equal(parseChaseHours('19:00-09:00'), null)
  assert.equal(chaseFromSettings([{ key: 'order_chase_whatsapp', value: 'call me' }]).whatsapp, '+60 11-3255 9998')
  assert.equal(defaultSettingValue('order_chase_hours'), '09:00-19:00')
  assert.equal(defaultSettingValue('order_chase_send'), 'false')
  assert.equal(defaultSettingValue('order_chase_after_hours'), '24')
  assert.deepEqual(validateTargetEdit({ chaseWhatsapp: '+60 12-345 6789' }), { ok: true, rows: [{ key: 'order_chase_whatsapp', value: '+60 12-345 6789' }] })
  assert.equal(validateTargetEdit({ chaseWhatsapp: 'not a number' }).ok, false)
  const sendEdit = validateTargetEdit({ chaseSend: true, order_chase_send: 'true', send: true })
  assert.ok(!sendEdit.ok || !sendEdit.rows.some((r) => r.key === 'order_chase_send'), 'send is not editable from Targets')
  assert.match(waMeLink('+60 11-3255 9998', 'Hi & bye'), /^https:\/\/wa\.me\/601132559998\?text=Hi%20%26%20bye$/)
})

test('chase hours: Mon–Sat 09:00–19:00 MYT, next window, working hours', () => {
  assert.equal(inChaseHours(new Date('2026-12-17T01:00:00Z')), true, 'Thu 09:00')
  assert.equal(inChaseHours(new Date('2026-12-17T00:59:00Z')), false, 'Thu 08:59')
  assert.equal(inChaseHours(new Date('2026-12-17T11:00:00Z')), false, 'Thu 19:00')
  assert.equal(inChaseHours(new Date('2026-12-20T03:00:00Z')), false, 'Sunday')
  assert.equal(nextChaseWindow(new Date('2026-12-17T14:00:00Z')).toISOString(), '2026-12-18T01:00:00.000Z', 'Thu 22:00 → Fri 09:00')
  assert.equal(nextChaseWindow(new Date('2026-12-17T20:00:00Z')).toISOString(), '2026-12-18T01:00:00.000Z', 'Fri 04:00 → Fri 09:00')
  assert.equal(nextChaseWindow(new Date('2026-12-19T12:00:00Z')).toISOString(), '2026-12-21T01:00:00.000Z', 'Sat 20:00 → Mon 09:00')
  assert.equal(nextChaseWindow(new Date('2026-12-20T03:00:00Z')).toISOString(), '2026-12-21T01:00:00.000Z', 'Sun → Mon 09:00')
  assert.equal(addChaseHours('2026-12-17T02:00:00Z', 2).toISOString(), '2026-12-17T04:00:00.000Z', 'Thu 10:00 + 2 → 12:00')
  assert.equal(addChaseHours('2026-12-17T10:00:00Z', 2).toISOString(), '2026-12-18T02:00:00.000Z', 'Thu 18:00 + 2 → Fri 10:00')
  assert.equal(addChaseHours('2026-12-19T10:30:00Z', 2).toISOString(), '2026-12-21T02:30:00.000Z', 'Sat 18:30 + 2 → Mon 10:30')
})

test('chase: 3 orders due → ONE message, grouped by stuck_at, oldest first', () => {
  const now = new Date('2026-12-17T02:00:00Z') // Thu 10:00 MYT
  const items = [
    ci(1, '2026-12-15T05:00:00Z'),
    ci(2, '2026-12-15T03:00:00Z', 'Flexship (packed, not handed to courier)', { flexshipStatus: 'Picking Completed' }),
    ci(3, '2026-12-14T03:00:00Z', 'Shopify → Flexship', { deliveryOrderId: null, flexshipStatus: null, skus: null }),
    ci(4, '2026-12-16T04:00:00Z'), // placed 22 h ago: not due yet
    ci(5, '2026-12-15T01:00:00Z', 'Flexship → Shopify (tracking not updated)', { trackingNo: '630000000005', flexshipStatus: 'Stock Out' }),
  ]
  const plan = planChase(items, new Map(), now, testMode, null)
  assert.deepEqual(plan.newDue.map((i) => i.orderName).sort(), ['#28001', '#28002', '#28003', '#28005'])
  assert.deepEqual(plan.waiting, [])
  const msg = chaseMessage(plan.newDue, plan.reminders, now)
  assert.equal(msg.length, 1, 'one message')
  const m = msg[0]
  // Aisyah's group format: the 3 tags + "hi, " + the first group's ask.
  assert.ok(m.startsWith(`${FLEXSHIP_TAGS} hi, these orders didn't come into Flexship, can help create them today?\n\n*#28003* (Shopify)`), m)
  assert.equal(FLEXSHIP_TAGS, "@Roy (Fulfilment Centre) @~R'z @~ateneykin98")
  assert.ok(m.endsWith('\n\nThank you! 🙏'), m)
  // Groups in the ask order, each with its ask.
  const order1 = ["didn't come into Flexship", 'These are still not packed, can check and arrange to ship today?', 'These are packed but not picked up yet, can make sure they go out in the next pickup?', 'These are shipped but Shopify still shows no tracking, can re-push the tracking?'].map((a) => m.indexOf(a))
  assert.ok(order1.every((x, i) => x > 0 && (i === 0 || x > order1[i - 1])), JSON.stringify(order1))
  // One block per order, a blank line between blocks.
  assert.ok(m.includes("*#28001* (Shopify)\nWhat's needed: ship today\nSKU: KB-8B ×1\nDO: DO-1 · Status: Pending · Stuck since 15 Dec, 1pm\n"), m)
  assert.ok(m.includes("*#28005* (Shopify)\nWhat's needed: re-push tracking\nSKU: KB-8B ×1\nDO: DO-5 · Tracking: 630000000005 · Status: Stock Out · Stuck since"), m)
  // Not in Flexship: Name, Phone, Address (none read here: dashes).
  assert.ok(m.includes("*#28003* (Shopify)\nWhat's needed: create order\nName: –\nPhone: –\nAddress: –\nDO: none · Status: not in Flexship · Stuck since 14 Dec, 11am"), m)
  assert.ok(!/Name:/.test(m.slice(m.indexOf('*#28001*'))), 'orders in Flexship: no ship-to')
  // Oldest first inside a group.
  const two = planChase([ci(1, '2026-12-15T05:00:00Z'), ci(6, '2026-12-14T05:00:00Z')], new Map(), now, testMode, null)
  assert.deepEqual(two.newDue.map((i) => i.orderName), ['#28006', '#28001'])
  // Office and Courier never come in: items only hold Flexship stuck points (FLEXSHIP_ASKS).
  assert.ok(FLEXSHIP_ASKS.every((a) => chaseFor(a.stuckAt) === 'Flexship'))
})

test('chase: an order due at 22:00 goes in the 09:00 message', () => {
  const late = ci(7, '2026-12-16T14:00:00Z') // placed Wed 22:00 MYT → due Thu 22:00
  const early = ci(8, '2026-12-16T03:00:00Z') // due Thu 11:00, chased then
  const at22 = planChase([late], new Map(), new Date('2026-12-17T14:00:00Z'), testMode, null)
  assert.deepEqual(at22.newDue, [])
  assert.deepEqual(at22.waiting.map((i) => i.orderName), ['#28007'], 'waiting for the window')
  const at0830 = planChase([late], new Map(), new Date('2026-12-18T00:30:00Z'), testMode, null)
  assert.deepEqual(at0830.newDue, [], 'not before 09:00')
  // Fri 09:00 sync: the 22:00 order plus a reminder for one chased yesterday, in ONE message.
  const h = hist([['o8', '2026-12-17T03:00:00Z', 'Flexship chase [Flexship (not packed)] draft · x1']])
  const at09 = planChase([late, early], h, new Date('2026-12-18T01:00:00Z'), testMode, null)
  assert.deepEqual(at09.newDue.map((i) => i.orderName), ['#28007'])
  assert.deepEqual(at09.reminders.map((r) => [r.item.orderName, r.times]), [['#28008', 1]])
  const msg = chaseMessage(at09.newDue, at09.reminders, new Date('2026-12-18T01:00:00Z'))
  assert.equal(msg.length, 1)
  assert.match(msg[0], /#28007/)
  assert.ok(msg[0].includes('\n\nStill waiting on these, any update?\n\n*#28008* (Shopify)\n'), msg[0])
  assert.match(msg[0], /^DO: DO-8 · Status: Pending · Stuck since .* · Chased 1 time$/m)
  // Reminders only: the opener carries the ask.
  assert.ok(chaseMessage([], at09.reminders, new Date('2026-12-18T01:00:00Z'))[0].startsWith(`${FLEXSHIP_TAGS} hi, still waiting on these, any update?\n\n*#28008*`))
  // Sunday: nothing; Monday 09:00 instead.
  assert.deepEqual(planChase([late], new Map(), new Date('2026-12-20T03:00:00Z'), testMode, null).newDue, [])
})

test('chase: never twice for the same stuck_at; a new stuck_at is a new chase; one reminder a day', () => {
  const item = ci(1, '2026-12-15T05:00:00Z')
  const h = hist([['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] draft · x1']])
  for (const at of ['2026-12-17T02:30:00Z', '2026-12-17T05:00:00Z', '2026-12-17T10:59:00Z']) {
    const p = planChase([item], h, new Date(at), testMode, null)
    assert.deepEqual([p.newDue.length, p.reminders.length], [0, 0], at)
  }
  // Moved on to packed: chased once more, for the new stuck point.
  const moved = { ...item, stuckAt: 'Flexship (packed, not handed to courier)' as const }
  assert.deepEqual(planChase([moved], h, new Date('2026-12-17T05:00:00Z'), testMode, null).newDue.map((i) => i.stuckAt), ['Flexship (packed, not handed to courier)'])
  // Next working day: one reminder, then none again that day.
  const p1 = planChase([item], h, new Date('2026-12-18T01:00:00Z'), testMode, null)
  assert.deepEqual(p1.reminders.map((r) => r.times), [1])
  const h2 = hist([
    ['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] draft · x1'],
    ['o1', '2026-12-18T01:00:00Z', 'Flexship reminder [Flexship (not packed)] draft · x2'],
  ])
  assert.equal(h2.get('o1')!.get('Flexship (not packed)')!.times, 2)
  assert.deepEqual(planChase([item], h2, new Date('2026-12-18T05:00:00Z'), testMode, null).reminders, [])
  assert.deepEqual(planChase([item], h2, new Date('2026-12-19T01:00:00Z'), testMode, null).reminders.map((r) => r.times), [2], 'Sat: chased 2 times')
  assert.deepEqual(planChase([item], h2, new Date('2026-12-20T03:00:00Z'), testMode, null).reminders, [], 'no reminders on Sunday')
  // History that is not ours is ignored.
  assert.equal(hist([['o1', '2026-12-17T02:00:00Z', 'Alert sent: late']]).size, 0)
})

test('chase: follow-up 2 working hours after a SENT chase with no reply; never in test mode', () => {
  const item = ci(1, '2026-12-15T05:00:00Z')
  const sent = hist([['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] sent · x1']]) // Thu 10:00 MYT
  assert.equal(FOLLOW_UP_WORKING_HOURS, 2)
  assert.deepEqual(planChase([item], sent, new Date('2026-12-17T03:59:00Z'), live, null).followUps, [])
  assert.deepEqual(planChase([item], sent, new Date('2026-12-17T04:00:00Z'), live, null).followUps.map((i) => i.orderName), ['#28001'], '12:00 MYT')
  assert.deepEqual(planChase([item], sent, new Date('2026-12-17T04:00:00Z'), live, '2026-12-17T03:00:00Z').followUps, [], 'Flexship replied')
  assert.deepEqual(planChase([item], sent, new Date('2026-12-17T04:00:00Z'), live, '2026-12-17T01:00:00Z').followUps.length, 1, 'a reply before the chase is not a reply')
  // Only ONE follow-up.
  const followed = hist([
    ['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] sent · x1'],
    ['o1', '2026-12-17T04:00:00Z', 'Flexship follow-up [Flexship (not packed)] sent · x2'],
  ])
  assert.deepEqual(planChase([item], followed, new Date('2026-12-17T08:00:00Z'), live, null).followUps, [])
  // A chase sent at 18:00 MYT: follow-up at 10:00 the next working day, not at 20:00.
  const evening = hist([['o1', '2026-12-17T10:00:00Z', 'Flexship chase [Flexship (not packed)] sent · x1']])
  assert.deepEqual(planChase([item], evening, new Date('2026-12-17T12:00:00Z'), live, null).followUps, [])
  assert.deepEqual(planChase([item], evening, new Date('2026-12-18T01:30:00Z'), live, null).followUps, [])
  assert.equal(planChase([item], evening, new Date('2026-12-18T02:00:00Z'), live, null).followUps.length, 1)
  // Test mode (send=false): drafts are not sent, so no follow-up is planned at all.
  const draft = hist([['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] draft · x1']])
  assert.deepEqual(planChase([item], draft, new Date('2026-12-17T04:00:00Z'), testMode, null).followUps, [])
  assert.deepEqual(planChase([item], sent, new Date('2026-12-17T04:00:00Z'), testMode, null).followUps, [], 'send switched off again: no follow-up')
  const fu = followUpMessage([item], new Date('2026-12-17T04:00:00Z'))[0]
  assert.equal(fu, `${FLEXSHIP_TAGS} hi, any update on these?\n\n${orderBlock(item)}\n\nThank you! 🙏`)
})

test('chase: raised to the team 24 h after the first chase, once', () => {
  const item = ci(1, '2026-12-15T05:00:00Z')
  assert.equal(RAISE_AFTER_HOURS, 24)
  const followed = hist([
    ['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] sent · x1'],
    ['o1', '2026-12-17T04:00:00Z', 'Flexship follow-up [Flexship (not packed)] sent · x2'],
  ])
  assert.deepEqual(planChase([item], followed, new Date('2026-12-18T01:59:00Z'), live, null).raise, [])
  const r = planChase([item], followed, new Date('2026-12-18T02:00:00Z'), live, null).raise
  assert.deepEqual(r.map((x) => x.item.orderName), ['#28001'])
  assert.equal(r[0].h.firstChaseAt, '2026-12-17T02:00:00Z')
  // Sent, no follow-up yet and no reply: the follow-up comes first, not the raise.
  const sentOnly = hist([['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] sent · x1']])
  assert.deepEqual(planChase([item], sentOnly, new Date('2026-12-18T02:00:00Z'), live, null).raise, [])
  // Flexship replied but it is still stuck: raised.
  assert.equal(planChase([item], sentOnly, new Date('2026-12-18T02:00:00Z'), live, '2026-12-17T03:00:00Z').raise.length, 1)
  // Test mode: the draft was never sent, so it is raised at 24 h all the same.
  const draft = hist([['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] draft · x1']])
  assert.deepEqual(planChase([item], draft, new Date('2026-12-18T01:59:00Z'), testMode, null).raise, [])
  assert.equal(planChase([item], draft, new Date('2026-12-18T02:00:00Z'), testMode, null).raise.length, 1)
  // Raised outside working hours too (it is an in-app alert, not a WhatsApp).
  assert.equal(planChase([item], draft, new Date('2026-12-19T15:00:00Z'), testMode, null).raise.length, 1)
  // Once only.
  const raised = hist([
    ['o1', '2026-12-17T02:00:00Z', 'Flexship chase [Flexship (not packed)] draft · x1'],
    ['o1', '2026-12-18T02:00:00Z', 'Flexship not resolving [Flexship (not packed)] raised to team'],
  ])
  assert.equal(raised.get('o1')!.get('Flexship (not packed)')!.raisedAt, '2026-12-18T02:00:00Z')
  assert.deepEqual(planChase([item], raised, new Date('2026-12-18T05:00:00Z'), testMode, null).raise, [])
  assert.equal(chaseState(raised.get('o1')!.get('Flexship (not packed)')), 'raised to team')
  assert.equal(chaseState(followed.get('o1')!.get('Flexship (not packed)')), 'followed up')
  assert.equal(chaseState(draft.get('o1')!.get('Flexship (not packed)')), 'chased')
  assert.equal(chaseState(undefined), 'waiting')
})

test('chase message: long lists split into numbered parts', () => {
  const now = new Date('2026-12-17T02:00:00Z')
  const many = Array.from({ length: 60 }, (_, n) => ci(n + 10, '2026-12-15T05:00:00Z', 'Flexship (not packed)', { orderName: `#28${String(n).padStart(3, '0')}`, skus: 'KB-5B ×2, KB-8B ×1, KB-12B ×3' }))
  const parts = chaseMessage(many, [], now)
  assert.ok(parts.length > 1, `${parts.length} part(s)`)
  parts.forEach((p, i) => {
    assert.ok(p.startsWith(`(${i + 1}/${parts.length})\n`), p.slice(0, 20))
    assert.ok(p.length <= MESSAGE_LIMIT + 12, `part ${i + 1}: ${p.length}`)
  })
  for (const i of many) assert.equal(parts.filter((p) => p.includes(`*${i.orderName}*`)).length, 1, `${i.orderName} once`)
  // A split never cuts a block: every part's blocks are whole.
  for (const p of parts) for (const b of p.split('\n\n').filter((x) => x.startsWith('*#'))) assert.equal(b.trimEnd().split('\n').length, 4, b)
  assert.deepEqual(splitMessage(['a', 'b']), ['a\nb'], 'short: one part, no label')
})


// ── 21 Dec 2026 follow-up: link-down false alarm, hand-order wording, refused SKUs ───────────
test('dispatch hours: Mon–Sat 09:00–19:00 MYT only', () => {
  // Fri 18 Dec 15:00 MYT → Fri 19:00: 4 h. Sat 09:00–19:00 adds 10 h. Sunday adds nothing.
  assert.equal(dispatchHoursBetween('2026-12-18T07:00:00Z', '2026-12-18T11:00:00Z'), 4)
  assert.equal(dispatchHoursBetween('2026-12-18T07:00:00Z', '2026-12-18T15:00:00Z'), 4, 'after 19:00 does not count')
  assert.equal(dispatchHoursBetween('2026-12-18T07:00:00Z', '2026-12-19T15:00:00Z'), 14, 'Saturday counts')
  assert.equal(dispatchHoursBetween('2026-12-19T11:00:00Z', '2026-12-21T02:00:00Z'), 1, 'Sat 19:00 → Mon 10:00: Sunday skipped, Mon 09–10')
  assert.equal(dispatchHoursBetween('2026-12-20T00:00:00Z', '2026-12-20T12:00:00Z'), 0, 'all Sunday')
  assert.equal(dispatchHoursBetween('2026-12-18T22:00:00Z', '2026-12-18T23:00:00Z'), 0, '06:00–07:00 MYT: before dispatch')
  assert.equal(dispatchHoursBetween('2026-12-18T11:00:00Z', '2026-12-18T07:00:00Z'), 0, 'to before from')
})

test('link down: only orders paid in the last 48 h; 2 needed, or 1 missing 6+ dispatch hours (C-0052, 18 Dec)', () => {
  const now = new Date('2026-12-18T11:17:00Z') // Fri 18 Dec 19:17 MYT, when C-0052 was still open
  const miss = (id: string, paid: string, over: Partial<OrderRow> = {}) => order({ id, order_name: `#${id}`, paid_at: paid, placed_at: paid, flexship_status: null, flexship_read_at: '2026-12-18T11:00:00Z', ...over })
  // The live case: old November orders only (C-0052 sat on #26476, paid 20 Nov). None count.
  const old = [miss('26476', '2026-11-20T04:00:00Z'), miss('27157', '2026-12-10T04:00:00Z')]
  assert.deepEqual(linkMissing(old, now), { missing: [], enough: false }, 'orders older than 48 h are their own case, not "link down"')
  // One recent order missing 4 dispatch hours (paid Fri 15:00 MYT, 3 working h passed): not enough.
  const one = miss('28001', '2026-12-18T07:00:00Z')
  assert.equal(linkMissing([one], now).missing.length, 1)
  assert.equal(linkMissing([one], now).enough, false, '1 order, only 4 dispatch hours')
  // Two recent missing orders: enough.
  const two = miss('28002', '2026-12-18T06:30:00Z')
  assert.equal(linkMissing([one, two], now).enough, true, '2 orders missing')
  // One order missing 6+ dispatch hours (paid Fri 10:00 MYT → 9 h by 19:17): enough.
  const long = miss('28003', '2026-12-18T02:00:00Z')
  assert.equal(linkMissing([long], now).enough, true, '1 order, 9 dispatch hours')
  // …but paid Sat 18:00 MYT and it is Mon 08:30: 3 working h passed, only 1 dispatch hour: not enough.
  const sat = miss('28004', '2026-12-19T10:00:00Z')
  const mon = new Date('2026-12-21T00:30:00Z')
  assert.equal(linkMissing([sat], mon).missing.length, 1)
  assert.equal(linkMissing([sat], mon).enough, false, 'overnight and Sunday are not dispatch hours')
  // Under 3 working hours: not missing yet.
  assert.equal(linkMissing([miss('28005', '2026-12-18T10:00:00Z')], now).missing.length, 0)
  // Hand orders never count.
  const hand = miss('28006', '2026-12-18T02:00:00Z', { shopify_fulfilled_at: '2026-12-18T05:00:00Z' })
  assert.equal(linkMissing([hand], now).missing.length, 0, 'fulfilled in Shopify, no DO: by hand')
  // An order with its own not_shipped / refused case older than 48 h never counts.
  assert.deepEqual(linkMissing([long, two], now, new Set(['28003'])).missing.map((o) => o.id), ['28002'])
  assert.equal(linkMissing([long], now, new Set(['28003'])).enough, false)
  // 48 h boundary: paid 47 h ago counts, 49 h ago does not.
  assert.equal(linkMissing([miss('28007', new Date(now.getTime() - 47 * 3600_000).toISOString())], now).missing.length, 1)
  assert.equal(linkMissing([miss('28008', new Date(now.getTime() - 49 * 3600_000).toISOString())], now).missing.length, 0)
})

test('hand orders: "Placed by hand in Flexship" unless GDEX (MY…) from Office (Vaernand, 18 Dec)', () => {
  const now = new Date('2026-12-18T10:17:00Z')
  const base = order({ paid_at: '2026-11-20T04:00:00Z', placed_at: '2026-11-20T04:00:00Z', shopify_fulfilled_at: '2026-11-23T03:30:00Z', flexship_status: null, flexship_read_at: '2026-12-18T10:00:00Z' })
  // Patch order: no tracking, no Delivery Order for its Reference No → placed by hand in Flexship.
  assert.equal(handKind(base), 'flexship')
  assert.equal(teamLine(base, 'done', now, tOff), 'Placed by hand in Flexship, no tracking. Fulfilled in Shopify on 23 Nov.')
  assert.ok(!/Office/.test(teamLine(base, 'done', now, tOff)))
  const st = buildOrderStatus(base, [], [], tOff, now)
  assert.equal(st.hand_label, 'Placed by hand in Flexship')
  assert.equal(st.sent_by_hand, true)
  // J&T number on Shopify: also placed by hand in Flexship; with the courier, not "Office".
  const jt = { ...base, shopify_tracking_no: '630000000099', tracking_no: '630000000099', label_at: '2026-11-23T03:30:00Z' }
  assert.equal(handKind(jt), 'flexship')
  assert.match(teamLine(jt, 'label', now, tOff), /^Placed by hand in Flexship\. Label made/)
  assert.equal(orderStuckAt(jt)?.stuckAt, 'Courier (not picked up)')
  // BOOM / GDEX (MY… number): Sent by hand (Office), as before.
  const boom = { ...base, flexship_status: 'Insufficient Stock', shopify_tracking_no: 'MY37388709509', tracking_no: 'MY37388709509', label_at: '2026-11-18T07:00:00Z' }
  assert.equal(handKind(boom), 'office')
  assert.match(teamLine(boom, 'label', now, tOff), /^Sent by hand \(Office\)\. /)
  assert.equal(buildOrderStatus(boom, [], [], tOff, now).hand_label, 'Sent by hand (Office)')
  assert.equal(orderStuckAt(boom)?.stuckAt, 'Office (sent by hand)')
  // Not by hand: no label.
  assert.equal(handKind(order()), null)
  assert.equal(buildOrderStatus(order(), [], [], tOff, now).hand_label, null)
  assert.deepEqual(HAND_LABELS, { office: 'Sent by hand (Office)', flexship: 'Placed by hand in Flexship' })
})

test('refused "Product not found": the case names the Shopify SKUs and what to do; so does the chase', () => {
  const now = '2026-12-15T05:00:00Z'
  const reason = 'Product not found in the product management'
  assert.equal(isProductNotFound(reason), true)
  assert.equal(isProductNotFound('Insufficient Fund'), false)
  const refused = order({ flexship_refused_reason: reason })
  const e = expectedCases({ ...refused, shopify_skus: 'PKOLO MEE ×1, PNASI LEMAK ×2' }, new Date(now), tOff)
  assert.deepEqual(e.map((x) => x.type), ['refused_by_flexship'])
  assert.equal(e[0].summary, `Flexship refused the order: ${reason} · Shopify SKUs: PKOLO MEE ×1, PNASI LEMAK ×2 · SKU not in Flexship — place by hand or fix the SKU`)
  assert.equal(PRODUCT_NOT_FOUND_ADVICE, 'SKU not in Flexship — place by hand or fix the SKU')
  // SKUs not read yet: still the advice.
  assert.match(expectedCases(refused, new Date(now), tOff)[0].summary, /Shopify SKUs: not known yet · SKU not in Flexship/)
  // A TikTok / Shopee order names its own platform's SKUs.
  assert.match(expectedCases({ ...refused, channel: 'shopee', shopify_skus: 'GX-NOPE ×1' }, new Date(now), tOff)[0].summary, / · Shopee SKUs: GX-NOPE ×1 · SKU not in Flexship/)
  assert.match(expectedCases({ ...refused, channel: 'tiktok', shopify_skus: 'H6 ×2' }, new Date(now), tOff)[0].summary, / · TikTok SKUs: H6 ×2 · /)
  // Another refusal reason: unchanged.
  assert.equal(refusedSummary('Address too long', 'X ×1'), 'Flexship refused the order: Address too long')
  // The chase line names the SKUs.
  const line = orderLine(ci(1, '2026-12-14T02:00:00Z', 'Shopify → Flexship', { deliveryOrderId: null, flexshipStatus: null, refusedReason: reason, skus: null, shopifySkus: 'PKOLO MEE ×1' }), new Date(now))
  assert.match(line, /refused: Product not found in the product management · Shopify SKUs PKOLO MEE ×1 \(not found in Flexship\)/)
  const msg = chaseMessage([ci(1, '2026-12-14T02:00:00Z', 'Shopify → Flexship', { deliveryOrderId: null, flexshipStatus: null, refusedReason: reason, skus: null, shopifySkus: 'PKOLO MEE ×1' })], [], new Date(now)).join('\n')
  assert.ok(msg.includes('SKU: PKOLO MEE ×1 (not found in Flexship)'), msg)
  assert.ok(msg.includes(`Status: refused (${reason})`), msg)
  // An order in Flexship: no Shopify SKU text.
  assert.ok(!orderLine(ci(2, '2026-12-14T02:00:00Z', 'Flexship (not packed)', { shopifySkus: 'X ×1' }), new Date(now)).includes('Shopify SKUs'))
  // Shopify line items → the stored label.
  assert.equal(fmtShopifySkus([{ sku: 'PKOLO MEE', name: 'Kolo Mee patch', quantity: 1 }, { sku: null, name: 'Gift card', quantity: 1 }, { sku: ' ', name: '', quantity: 2 }]), 'PKOLO MEE ×1, Gift card ×1')
  assert.equal(fmtShopifySkus([]), null)
  assert.equal(shopifySkusFromLabel(`${SHOPIFY_SKUS_PREFIX}PKOLO MEE ×1`), 'PKOLO MEE ×1')
  assert.equal(shopifySkusFromLabel('something else'), null)
  const node: ShopifyOrderNode = {
    id: 'gid://shopify/Order/9', name: '#27809', createdAt: '2026-12-14T02:00:00Z', processedAt: '2026-12-14T02:00:00Z',
    updatedAt: '2026-12-14T02:05:00Z', cancelledAt: null, test: false, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
    sourceName: 'web', email: null, phone: null, customer: null, shippingAddress: null, fulfillments: [],
    transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: '2026-12-14T02:01:00Z' }],
    lineItems: { edges: [{ node: { sku: 'PKOLO MEE', name: 'Kolo Mee patch', quantity: 1 } }] },
  }
  const d = decideShopifyOrder(node, false)
  assert.equal(d.action === 'track' && d.events.find((x) => x.kind === 'placed')?.raw_label, 'Shopify SKUs: PKOLO MEE ×1')
  const d2 = decideShopifyOrder({ ...node, lineItems: undefined }, false)
  assert.equal(d2.action === 'track' && d2.events.find((x) => x.kind === 'placed')?.raw_label, null, 'no line items: no label')
})

async function clientTests() {
  const USER = 'reader@example.test'
  const PASS = 'local-test-only-secret-5521'
  const mock = spawn('node', [join(__dirname, 'e2e/order-tracker/mock-flexship.mjs')], { env: { PATH: process.env.PATH, MOCK_FLEXSHIP_USER: USER, MOCK_FLEXSHIP_PASS: PASS } as unknown as NodeJS.ProcessEnv, stdio: 'ignore' })
  try {
    for (let i = 0; i < 50; i++) {
      try { await fetch('http://127.0.0.1:8556/log'); break } catch { await new Promise((r) => setTimeout(r, 100)) }
    }
    const mode = (m: string) => fetch('http://127.0.0.1:8556/mode', { method: 'POST', body: JSON.stringify({ mode: m }) })
    const log = async () => ((await (await fetch('http://127.0.0.1:8556/clearlog', { method: 'POST' })).json()) as { log: { method: string; route: string; ref: string | null }[] }).log
    const client = () => new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS })

    await mode('ok'); await log()
    const c = client()
    await c.signIn()
    assert.equal(c.signInTrace.signed_in, true)
    assert.equal(c.signInTrace.check_route, 'account/account')
    const f = await c.findOrder('27803')
    assert.ok(f.ok && f.data?.status === 'Stock Out' && f.data.trackingNo === '630000000003', JSON.stringify(f))
    const none = await c.findOrder('27899')
    assert.deepEqual(none, { ok: true, data: null }, 'not in Flexship yet')
    const errLog = await c.readOrderErrorLog('7092302577972')
    assert.ok(errLog.ok && errLog.data.rows.length === 7, JSON.stringify(errLog))
    const posLog = await c.readOrderErrorLog('9027899')
    assert.ok(posLog.ok && errorLogVerdict(posLog.data.rows).posIgnored === 1 && !errorLogVerdict(posLog.data.rows).reason)
    await c.signOut()
    const l = await log()
    assert.deepEqual(l.filter((x) => x.method !== 'GET').map((x) => x.route), ['account/login/getForm'], 'only the sign-in POST')
    assert.deepEqual(l.filter((x) => x.route === 'account/order').map((x) => x.ref), ['#27803', '#27899'], 'searched WITH "#"')
    passed++

    // J&T tracking pages: the real nested-div page reads; one parcel's HTTP 500 or unreadable
    // page is that parcel's problem (perOrder), so the run can read on.
    await fetch('http://127.0.0.1:8556/tracking', { method: 'POST', body: JSON.stringify({ '630000000004': 'http500', '630000000005': 'tracking-changed.html', '630000000007': 'tracking-empty-list.html', MY0000000008: 'tracking-gdex.html' }) })
    const tc = client()
    await tc.signIn()
    const good = await tc.readTracking('630000000003')
    assert.ok(good.ok && good.data.scans.length === 5 && good.data.scans.at(-1)!.kind === 'delivered', JSON.stringify(good).slice(0, 200))
    const h500 = await tc.readTracking('630000000004')
    assert.deepEqual(h500, { ok: false, reason: 'tracking page: Flexship answered HTTP 500', perOrder: true })
    const bad = await tc.readTracking('630000000005')
    assert.ok(!bad.ok && bad.perOrder === true && /no scan rows/.test(bad.reason), JSON.stringify(bad))
    const nv = await tc.readTracking('MY0000000008')
    assert.ok(nv.ok && nv.data.scans.length === 6 && nv.data.scans.at(-1)!.kind === 'delivered', JSON.stringify(nv).slice(0, 200))
    const emptyList = await tc.readTracking('630000000007')
    assert.deepEqual(emptyList, { ok: true, data: { scans: [], unrecognised: 0 } })
    await tc.signOut()
    await fetch('http://127.0.0.1:8556/tracking', { method: 'POST', body: '{}' })
    passed++

    // A sign-in that "works" but bounces back to the sign-in page is caught.
    await mode('bounce')
    const b = client()
    await assert.rejects(b.signIn(), /sign-in refused or not kept/)
    assert.equal(b.signInTrace.signed_in, false)
    assert.ok(!JSON.stringify(b.signInTrace).includes(PASS) && !JSON.stringify(b.signInTrace).includes(USER))
    await b.signOut()
    // Wrong password: refused, same message.
    await mode('ok')
    await assert.rejects(new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: 'wrong-password' }).signIn(), /sign-in refused or not kept/)
    // Captcha: stopped.
    await mode('captcha')
    await assert.rejects(client().signIn(), /captcha/)
    // The plain chooser page as the login path: no form, a clear error.
    process.env.FLEXSHIP_LOGIN_PATH = '/index.php?route=account/login'
    await mode('ok')
    await assert.rejects(client().signIn(), /no form with a password box/)
    delete process.env.FLEXSHIP_LOGIN_PATH
    passed++

    // Timeouts. FLEXSHIP_TIMEOUT_MS: default 20 s, clamped to 5–45 s.
    assert.equal(flexshipTimeoutMs({}), 20_000)
    assert.equal(flexshipTimeoutMs({ FLEXSHIP_TIMEOUT_MS: '20000' }), 20_000)
    assert.equal(flexshipTimeoutMs({ FLEXSHIP_TIMEOUT_MS: '1000' }), 5_000)
    assert.equal(flexshipTimeoutMs({ FLEXSHIP_TIMEOUT_MS: '90000' }), 45_000)
    assert.equal(flexshipTimeoutMs({ FLEXSHIP_TIMEOUT_MS: 'slow' }), 20_000)
    const slow = (rule: object) => fetch('http://127.0.0.1:8556/slow', { method: 'POST', body: JSON.stringify(rule) })
    const quick = (deadline?: number) => new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { timeoutMs: 400, deadline })
    await mode('ok'); await log()
    // A slow GET (the sign-in page) is tried once more and then works.
    await slow({ method: 'GET', route: 'account/login/getForm', ms: 1200, times: 1 })
    const r1 = quick()
    await r1.signIn()
    assert.equal(r1.retries, 1)
    assert.equal(r1.timeouts, 1)
    assert.ok(r1.slowest?.route === 'account/login/getForm' && r1.slowest.ms >= 350, JSON.stringify(r1.slowest))
    await r1.signOut()
    assert.equal((await log()).filter((x) => x.route === 'account/login/getForm' && x.method === 'GET').length, 2, 'GET tried twice')
    // Slow twice in a row: "could not reach", no third try.
    await slow({ method: 'GET', route: 'account/login/getForm', ms: 1200, times: 2 })
    await assert.rejects(quick().signIn(), /could not reach Flexship \(TimeoutError/)
    assert.equal((await log()).filter((x) => x.route === 'account/login/getForm').length, 2)
    // The sign-in POST is NEVER tried again.
    await slow({ method: 'POST', route: 'account/login/getForm', ms: 1200, times: 1 })
    await assert.rejects(quick().signIn(), /could not reach Flexship \(TimeoutError/)
    await slow({})
    assert.equal((await log()).filter((x) => x.method === 'POST').length, 1, 'one POST only')
    // The run deadline caps the wait: out of time, not "could not reach".
    const r2 = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { timeoutMs: 30_000 })
    await r2.signIn()
    await slow({ method: 'GET', route: 'account/order', ms: 5000, times: -1 })
    r2.setDeadline(Date.now() + 2_500)
    const t0 = Date.now()
    await assert.rejects(r2.findOrder('27803'), (e: unknown) => e instanceof FlexshipOutOfTime)
    assert.ok(Date.now() - t0 < 4_000, 'stopped at the deadline, not after the 30 s timeout')
    // Too little time left to start a request: out of time straight away.
    r2.setDeadline(Date.now() + 500)
    await assert.rejects(r2.findOrder('27803'), (e: unknown) => e instanceof FlexshipOutOfTime)
    await slow({})
    await r2.signOut()
    passed++

    // Side by side: request STARTS stay >= 400 ms apart; the public tracking page goes without
    // the session cookie and its own cookie is not kept (the session still works after it).
    assert.equal(flexshipConcurrency({}), 3)
    assert.equal(flexshipConcurrency({ FLEXSHIP_CONCURRENCY: '1' }), 1)
    assert.equal(flexshipConcurrency({ FLEXSHIP_CONCURRENCY: '9' }), 4)
    assert.equal(flexshipConcurrency({ FLEXSHIP_CONCURRENCY: '0' }), 1)
    assert.equal(flexshipConcurrency({ FLEXSHIP_CONCURRENCY: 'many' }), 3)
    await mode('ok'); await log()
    const cc = client()
    await cc.signIn()
    await log()
    const both = await Promise.all([cc.findOrder('27803'), cc.readTracking('630000000003'), cc.findOrder('27899'), cc.readTracking('630000000003'), cc.findOrder('27803')])
    assert.ok(both.every((x) => x.ok), JSON.stringify(both).slice(0, 300))
    const again = await cc.findOrder('27803')
    assert.ok(again.ok && again.data?.status === 'Stock Out', 'session kept after the tracking pages')
    await cc.signOut()
    const cl = (await log()) as unknown as { route: string; ref: string | null; cookie: boolean; at: number }[]
    const reads = cl.filter((x) => !['account/logout', 'account/login'].includes(x.route)) // sign-out and where it lands
    assert.deepEqual(reads.map((x) => x.ref ?? x.route), ['#27803', 'information/order_tracking/orderTrackingSearch', '#27899', 'information/order_tracking/orderTrackingSearch', '#27803', '#27803'], 'started in call order')
    assert.ok(reads.every((x) => x.cookie === (x.route === 'account/order')), JSON.stringify(reads.map((x) => [x.route, x.cookie])))
    for (let i = 1; i < reads.length; i++) assert.ok(reads[i].at - reads[i - 1].at >= 380, `request ${i} started ${reads[i].at - reads[i - 1].at} ms after the one before`)
    passed++

    // Session kept between runs (21 Dec 2026): run 1 signs in (no account-page check) and keeps the
    // session; run 2 reuses it with NO sign-in request; when Flexship has dropped it, the first page
    // that bounces triggers ONE sign-in shared by side-by-side readers, then the page is read again.
    await mode('ok'); await log()
    const store = memorySessionStore()
    const run1 = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { session: store })
    await run1.signIn()
    assert.equal(run1.sessionReused, false)
    assert.equal(run1.signIns, 1)
    assert.ok((await run1.findOrder('27803')).ok)
    await run1.keepSession()
    let l1 = await log()
    assert.equal(l1.filter((x) => x.route === 'account/account').length, 1, 'only the redirect after the POST: no second account-page check with a store')
    assert.ok(!l1.some((x) => x.route === 'account/logout'), 'no sign-out: the session is kept')
    assert.ok(store.cookies?.some(([k]) => k === 'FLEXSID'), 'session cookie saved')
    const run2 = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { session: store })
    await run2.signIn()
    assert.equal(run2.sessionReused, true)
    const r2a = await run2.findOrder('27803')
    assert.ok(r2a.ok && r2a.data?.status === 'Stock Out', JSON.stringify(r2a))
    await run2.keepSession()
    l1 = await log()
    assert.ok(!l1.some((x) => x.method === 'POST' || x.route.startsWith('account/login')), `no sign-in on reuse: ${JSON.stringify(l1.map((x) => x.route))}`)
    assert.equal(run2.signIns, 0)
    // Flexship forgets the session: three readers bounce, ONE sign-in, every page read again.
    await fetch('http://127.0.0.1:8556/expire', { method: 'POST' })
    const run3 = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { session: store })
    await run3.signIn()
    const three = await Promise.all([run3.findOrder('27803'), run3.findOrder('27899'), run3.readOrderErrorLog('7092302577972')])
    assert.ok(three.every((x) => x.ok), JSON.stringify(three).slice(0, 300))
    assert.equal(run3.signIns, 1)
    assert.equal(run3.signInTrace.saved_session_dead, true)
    await run3.keepSession()
    l1 = await log()
    assert.equal(l1.filter((x) => x.method === 'POST').length, 1, 'one sign-in for all readers')
    const run4 = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { session: store })
    await run4.signIn()
    assert.ok((await run4.findOrder('27803')).ok)
    assert.equal(run4.signIns, 0, 'the new session was saved and reused')
    await run4.keepSession()
    // A refused password forgets the saved session (and says so); never writes a credential.
    await fetch('http://127.0.0.1:8556/expire', { method: 'POST' }); await log()
    const badPw = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: 'wrong-password' }, { session: store })
    await badPw.signIn()
    await assert.rejects(badPw.findOrder('27803'), /sign-in refused/)
    assert.equal(store.cookies, null, 'dead session forgotten')
    await badPw.keepSession()
    // No saved session and a refused password: fails at sign-in.
    await assert.rejects(new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: 'wrong-password' }, { session: store }).signIn(), /sign-in refused/)
    // signOut() with a store ends the session and forgets it.
    const so = new FlexshipClient('http://127.0.0.1:8555', { username: USER, password: PASS }, { session: store })
    await so.signIn(); await so.signOut()
    assert.equal(store.cookies, null)
    // The run's reserve before the function limit: 30 s at 300 s; the old 10 s at 50 s.
    assert.equal(flexshipReserveMs(300_000), 30_000)
    assert.equal(flexshipReserveMs(50_000), 10_000)
    passed++
  } finally {
    mock.kill()
  }
}

test('SKU line: Shopify items when Flexship has none; refused SKUs marked (#28083: 11 items, 7 refused)', () => {
  const shopify = [...SKUS_28083.map((x) => `${x} ×1`), 'KB-8B ×2', 'C26 ×1', 'H10 ×1', 'GX ×1'].join(', ')
  const reason = `Product not found: ${SKUS_28083.join(', ')}`
  assert.deepEqual(notFoundSkus(reason), SKUS_28083)
  assert.deepEqual(notFoundSkus('Product not found in the product management'), [])
  assert.equal(parseShopifySkus(shopify).length, 11)
  const line = skuLine({ skus: null, shopifySkus: shopify, refusedReason: reason })!
  const parts = line.split(', ')
  assert.equal(parts.length, 11, line)
  assert.equal(parts.filter((x) => x.endsWith(' (not found in Flexship)')).length, 7)
  assert.equal(parts[0], 'PCLAYPOT CHICKEN RICE ×1 (not found in Flexship)')
  assert.equal(parts[7], 'KB-8B ×2')
  // Not in Flexship, not refused: all Shopify items, nothing marked.
  assert.equal(skuLine({ skus: null, shopifySkus: 'KB-8B ×2, C26 ×1', refusedReason: null }), 'KB-8B ×2, C26 ×1')
  // Flexship's Seller SKUs win.
  assert.equal(skuLine({ skus: 'KB-8B ×1', shopifySkus: shopify, refusedReason: reason }), 'KB-8B ×1')
  // Case-insensitive match; a refused SKU no longer on the order is still named.
  assert.equal(skuLine({ skus: null, shopifySkus: 'foodie satay ×1', refusedReason: 'Product not found: FOODIE SATAY, OLD SKU' }), 'foodie satay ×1 (not found in Flexship), OLD SKU (not found in Flexship)')
  // No Shopify SKUs known: the refused ones alone.
  assert.equal(skuLine({ skus: null, shopifySkus: null, refusedReason: 'Product not found: A B' }), 'A B (not found in Flexship)')
  assert.equal(skuLine({ skus: null, shopifySkus: null, refusedReason: null }), null)
  // The whole card text, like #28083.
  const item = ci(1, '2026-12-19T06:17:05Z', 'Shopify → Flexship', { orderName: '#28083', deliveryOrderId: null, flexshipStatus: null, skus: null, refusedReason: reason, shopifySkus: shopify,
    shipTo: { name: 'Test Buyer', phone: '+60123456789', address: '1 Jalan Ujian, 43000 Kajang, Selangor' } })
  const msg = flexshipOrderMessage(item)
  const skuRow = msg.split('\n').find((l) => l.startsWith('SKU: '))!
  assert.equal(skuRow, `SKU: ${line}`)
  assert.ok(msg.includes(`Status: refused (${reason})`), msg)
  // The batch chase message carries the same line.
  assert.ok(chaseMessage([item], [], new Date('2026-12-21T02:00:00Z')).join('\n').includes(skuRow))
  // Not in Flexship with no Shopify SKUs stored yet: the ship-to read fills them in.
  assert.deepEqual(shipToFromNode({ id: 'x', phone: null, customer: null, shippingAddress: null, lineItems: { edges: [{ node: { sku: 'KB-8B', name: 'S', quantity: 2 } }] } }),
    { name: null, phone: null, address: null, skus: 'KB-8B ×2' })
})

test('Flexship message: insufficient stock, ship-to, one order (Aisyah format)', () => {
  const now = new Date('2026-12-21T02:00:00Z')
  const stock = ci(1, '2026-12-19T06:00:00Z', 'Flexship (not packed)', { orderName: '#28119', deliveryOrderId: '5521', flexshipStatus: 'Insufficient Stock', stockIssue: true, skus: 'KB-8B ×1, C26 ×2' })
  const packed = ci(2, '2026-12-19T05:00:00Z')
  assert.equal(askFor(stock), STOCK_ASK)
  assert.equal(askFor(packed).ask, 'these are still not packed, can check and arrange to ship today?')
  // Status alone also counts as a stock issue.
  assert.equal(askFor({ ...stock, stockIssue: false }), STOCK_ASK)
  const m = chaseMessage([stock, packed], [], now)[0]
  assert.ok(m.startsWith(`${FLEXSHIP_TAGS} hi, these are still not packed`), m)
  assert.ok(m.indexOf('These show insufficient stock, can check the stock and arrange to ship today?') > m.indexOf('*#28002*'), 'stock right after not packed')
  assert.ok(m.includes("*#28119* (Shopify)\nWhat's needed: check stock, ship today\nSKU: KB-8B ×1, C26 ×2\nDO: 5521 · Status: Insufficient Stock · Stuck since 19 Dec, 2pm"), m)
  // Flexship's Seller SKUs if read, else Shopify's.
  assert.match(orderBlock({ ...stock, skus: null, shopifySkus: 'KB8B ×1' }), /^SKU: KB8B ×1$/m)
  assert.ok(!/^SKU:/m.test(orderBlock({ ...stock, skus: null, shopifySkus: null })), 'no SKU known: no line')
  // Not in Flexship: Name, Phone, Address from Shopify.
  const missing = ci(3, '2026-12-19T03:00:00Z', 'Shopify → Flexship', { deliveryOrderId: null, flexshipStatus: null, skus: null, shopifySkus: 'KB-5B ×2',
    shipTo: { name: 'Aina Rahman', phone: '+60123456789', address: '12 Jalan Mawar, Taman Sri, 43000 Kajang, Selangor' } })
  assert.equal(flexshipOrderMessage(missing), [
    `${FLEXSHIP_TAGS} hi, these orders didn't come into Flexship, can help create them today?`,
    '',
    '*#28003* (Shopify)',
    "What's needed: create order",
    'SKU: KB-5B ×2',
    'Name: Aina Rahman',
    'Phone: +60123456789',
    'Address: 12 Jalan Mawar, Taman Sri, 43000 Kajang, Selangor',
    'DO: none · Status: not in Flexship · Stuck since 19 Dec, 11am',
    '',
    'Thank you! 🙏',
  ].join('\n'))
  // In Flexship but the DO not read yet: still no ship-to (it is in Flexship).
  assert.ok(!flexshipOrderMessage({ ...packed, deliveryOrderId: null, shipTo: missing.shipTo }).includes('Name:'))
  // In Flexship: the DO is enough (a ship-to, if any, is not shown).
  assert.ok(!flexshipOrderMessage({ ...stock, shipTo: missing.shipTo }).includes('Name:'))
  assert.ok(flexshipOrderMessage(packed).includes(`hi, these are still not packed`))
  // Shopify → the three lines.
  assert.deepEqual(shipToFromNode({ id: 'x', phone: null, customer: { displayName: 'Cust', phone: '012-345 6789' },
    shippingAddress: { name: ' Aina ', phone: null, address1: '12 Jalan Mawar', address2: ' Taman  Sri ', zip: '43000', city: 'Kajang', province: 'Selangor', country: 'Malaysia' } }),
  { name: 'Aina', phone: '+60123456789', address: '12 Jalan Mawar, Taman Sri, 43000 Kajang, Selangor' })
  assert.deepEqual(shipToFromNode({ id: 'x', phone: null, customer: null, shippingAddress: null }), { name: null, phone: null, address: null })
  assert.equal(fmtShipAddress({ address1: '1 Orchard Rd', city: 'Singapore', zip: '238801', country: 'Singapore' }), '1 Orchard Rd, 238801 Singapore, Singapore')
  assert.equal(fmtShipPhone('  '), null)
})

test('Message Flexship card: the grey chase line (Chase due / Already chased)', () => {
  const s = DEFAULT_CHASE // 09:00-19:00 MYT, Mon-Sat, chase after 24 h
  // Not chaseable yet (under 24 h): placed + 24 h, in chase hours.
  assert.equal(chaseStatusLine(undefined, '2026-12-21T02:00:00Z', new Date('2026-12-21T03:00:00Z'), s), 'Chase due 22 Dec, 10am')
  // Placed Sat 2pm: + 24 h is Sunday, so Monday 9am.
  assert.equal(chaseStatusLine(undefined, '2026-12-19T06:00:00Z', new Date('2026-12-19T07:00:00Z'), s), 'Chase due 21 Dec, 9am')
  // Placed Fri 8pm: + 24 h is Sat 8pm (after hours), so Monday 9am.
  assert.equal(chaseStatusLine(undefined, '2026-12-18T12:00:00Z', new Date('2026-12-18T13:00:00Z'), s), 'Chase due 21 Dec, 9am')
  // Past 24 h, not chased yet: due now in hours, else the next window (never in the past).
  assert.equal(chaseStatusLine(undefined, '2026-12-17T02:00:00Z', new Date('2026-12-21T03:00:00Z'), s), 'Chase due 21 Dec, 11am')
  assert.equal(chaseStatusLine(undefined, '2026-12-17T02:00:00Z', new Date('2026-12-21T12:00:00Z'), s), 'Chase due 22 Dec, 9am')
  // Chased: the count (chases + reminders) and the last one.
  const id = 'o1', st = 'Flexship (not packed)'
  const ev = (at: string, body: string) => ({ order_tracking_id: id, at, body })
  const h1 = readHistory([ev('2026-12-21T02:00:00Z', `Flexship chase [${st}] draft · c1`)]).get(id)!.get(st)
  assert.equal(chaseStatusLine(h1, '2026-12-17T02:00:00Z', new Date('2026-12-21T05:00:00Z'), s), 'Already chased 1 time, last 21 Dec, 10am')
  const h3 = readHistory([
    ev('2026-12-19T02:00:00Z', `Flexship chase [${st}] sent · c1`),
    ev('2026-12-19T06:00:00Z', `Flexship follow-up [${st}] sent · c2`),
    ev('2026-12-21T01:30:00Z', `Flexship reminder [${st}] sent · c3`),
    ev('2026-12-21T06:00:00Z', `Flexship reminder [${st}] draft · c4`),
  ]).get(id)!.get(st)
  assert.equal(chaseStatusLine(h3, '2026-12-17T02:00:00Z', new Date('2026-12-21T07:00:00Z'), s), 'Already chased 3 times, last 21 Dec, 2pm')
  // A superseded message never counts: back to "Chase due".
  const hSup = readHistory([ev('2026-12-21T02:00:00Z', `Flexship chase [${st}] draft · c9`)], new Set(['c9'])).get(id)?.get(st)
  assert.equal(chaseStatusLine(hSup, '2026-12-21T02:00:00Z', new Date('2026-12-21T03:00:00Z'), s), 'Chase due 22 Dec, 10am')
  // Another stuck point's history is not this one's (the card reads only its own stuck_at).
  const other = readHistory([ev('2026-12-21T02:00:00Z', `Flexship chase [Shopify → Flexship] draft · c5`)]).get(id)?.get(st)
  assert.equal(other, undefined)
})

// ── Order page progress line (Paid → Packed → Shipped → Delivered), 24 Dec 2026 ──
// #28121: label made 21 Dec 9:16am (Shopify fulfilled, Flexship Complete Distribution), no J&T
// scan. It used to tick Shipped at the label time and put "due 22 Dec, 9:16am" on Delivered while
// the problem said "label was due 22 Dec, 7:45am".
const prog = (o: OrderRow, events: Parameters<typeof buildOrderStatus>[1], now: string) => {
  const st = buildOrderStatus(o, events, [], tOff, new Date(now))
  const p = orderProgress(st)
  const state = Object.fromEntries(p.steps.map((x) => [x.key, x.done ? 'done' : x.key === p.current ? (x.due_at ? 'late' : 'current') : 'todo']))
  return { st, p, state, step: (k: string) => p.steps.find((x) => x.key === k)! }
}
const pev = (at: string, source: 'shopify' | 'flexship' | 'courier', kind: string, raw: string | null = null) =>
  ({ id: `e-${at}-${kind}`, order_tracking_id: 'o1', at, source, kind, place: null, raw_label: raw }) as unknown as Parameters<typeof buildOrderStatus>[1][number]
const PAID = '2026-12-20T23:45:45Z' // Mon 21 Dec 7:45am MYT
const LABEL = '2026-12-21T01:16:44Z' // Mon 21 Dec 9:16am MYT
const NOW28121 = '2026-12-24T04:00:00Z'
const o28121 = order({
  order_name: '#28121', paid_at: PAID, placed_at: PAID, stage: 'label', label_at: LABEL, shopify_fulfilled_at: LABEL,
  tracking_no: '632238012612', shopify_tracking_no: '632238012612', courier: 'J&T Express', flexship_status: 'Complete Distribution', flexship_read_at: LABEL,
})
const ev28121 = [pev('2026-12-20T16:00:00Z', 'flexship', 'imported'), pev(PAID, 'shopify', 'paid'), pev(LABEL, 'shopify', 'fulfilled_in_shopify'), pev(LABEL, 'shopify', 'label'), pev('2026-12-21T01:37:02Z', 'courier', 'label', 'Courier page read (no scans yet)')]

test('progress: paid only → Packed is the current step; past label due → red, same time as the "No label yet" problem', () => {
  const o = order({ paid_at: PAID, placed_at: PAID })
  const before = prog(o, [pev(PAID, 'shopify', 'paid')], '2026-12-21T05:00:00Z')
  assert.deepEqual(before.state, { paid: 'done', packed: 'current', shipped: 'todo', delivered: 'todo' })
  assert.equal(before.step('paid').at, PAID)
  const after = prog(o, [pev(PAID, 'shopify', 'paid')], NOW28121)
  assert.deepEqual(after.state, { paid: 'done', packed: 'late', shipped: 'todo', delivered: 'todo' })
  assert.equal(after.step('packed').due_at, labelDue(o, tOff)!.toISOString())
  assert.equal(after.step('packed').due_at, '2026-12-21T23:45:45.000Z') // 22 Dec, 7:45am MYT
  const nsCase = expectedCases(o, new Date(NOW28121), tOff).find((c) => c.type === 'not_shipped')!
  assert.match(nsCase.summary, /due 22 Dec, 7:45am/)
  assert.ok(!after.step('delivered').due_at, 'Delivery due never shown on a step that is not current')
})

test('progress: label made, no courier scan (#28121) → Packed ticked at the label time, Shipped current and red with the label due of the problem', () => {
  const { st, state, step, p } = prog(o28121, ev28121, NOW28121)
  assert.equal(st.stage, 'label')
  assert.deepEqual(state, { paid: 'done', packed: 'done', shipped: 'late', delivered: 'todo' })
  assert.equal(p.current, 'shipped')
  assert.equal(step('packed').at, LABEL)
  assert.equal(step('shipped').at, null)
  assert.equal(step('delivered').due_at, null, 'no due on Delivered')
  // Same time as the problem box: "Fulfilled in Shopify but not shipped; label was due 22 Dec, 7:45am".
  const fns = expectedCases({ ...o28121, courier_read: true }, new Date(NOW28121), tOff).find((c) => c.type === 'fulfilled_not_shipped')!
  assert.match(fns.summary, /label was due 22 Dec, 7:45am/)
  assert.equal(step('shipped').due_at, labelDue(o28121, tOff)!.toISOString())
  // The late list: each item says its step; the J&T pickup item is also on Shipped (later, so not shown).
  assert.deepEqual(st.late.map((l) => [l.what, l.step]), [['Label', 'shipped'], ['J&T pickup', 'shipped']])
  assert.equal(st.late[1].due_at, pickupDue(o28121, tOff)!.toISOString()) // 22 Dec 9:16am
  // Before the label due: Shipped is current, not red.
  const early = prog(o28121, ev28121, '2026-12-21T05:00:00Z')
  assert.deepEqual(early.state, { paid: 'done', packed: 'done', shipped: 'current', delivered: 'todo' })
  // A Flexship label with no Shopify fulfillment: only the pickup due applies, same as "Label made, no J&T pickup".
  const fx = order({ paid_at: PAID, placed_at: PAID, label_at: LABEL, tracking_no: '632238012612', flexship_status: 'Complete Distribution' })
  const fxp = prog(fx, [], NOW28121)
  assert.deepEqual(fxp.st.late.map((l) => [l.what, l.step]), [['J&T pickup', 'shipped']])
  assert.equal(fxp.step('shipped').due_at, pickupDue(fx, tOff)!.toISOString())
  assert.match(expectedCases({ ...fx, courier_read: true }, new Date(NOW28121), tOff).find((c) => c.type === 'not_picked_up')!.summary, /due 22 Dec, 9:16am/)
})

test('progress: courier picked up → Shipped ticked at the first pickup; Delivered current', () => {
  const PICK = '2026-12-21T09:00:00Z'
  const o = { ...o28121, picked_up_at: PICK, last_scan_at: PICK }
  const { state, step } = prog(o, [...ev28121, pev(PICK, 'courier', 'picked_up')], '2026-12-21T10:00:00Z')
  assert.deepEqual(state, { paid: 'done', packed: 'done', shipped: 'done', delivered: 'current' })
  assert.equal(step('shipped').at, PICK)
  // Picked-up time from the first courier scan when the column is empty (a departed scan first).
  const o2 = { ...o28121, picked_up_at: null }
  const p2 = prog(o2, [...ev28121, pev('2026-12-21T11:00:00Z', 'courier', 'departed')], '2026-12-21T12:00:00Z')
  assert.equal(p2.step('shipped').done, true)
  assert.equal(p2.step('shipped').at, '2026-12-21T11:00:00Z')
})

test('progress: in transit (scan or Flexship Stock Out) → Shipped done; Delivered red with the delivery due only when late', () => {
  const PICK = '2026-12-21T09:00:00Z'
  const o = { ...o28121, picked_up_at: PICK, last_scan_at: '2026-12-22T09:00:00Z', stage: 'in_transit' as Stage }
  const ok = prog(o, [...ev28121, pev(PICK, 'courier', 'picked_up'), pev('2026-12-22T09:00:00Z', 'courier', 'arrived')], '2026-12-23T01:00:00Z')
  assert.equal(ok.st.stage, 'in_transit')
  assert.deepEqual(ok.state, { paid: 'done', packed: 'done', shipped: 'done', delivered: 'current' })
  const late = prog(o, [...ev28121, pev(PICK, 'courier', 'picked_up')], '2026-12-26T01:00:00Z')
  assert.equal(late.state.delivered, 'late')
  const dItems = late.st.late.filter((l) => l.step === 'delivered').map((l) => l.due_at).sort()
  assert.equal(late.step('delivered').due_at, dItems[0])
  assert.ok(late.st.late.some((l) => l.what === 'Delivery' && l.due_at === deliveryDue(o, tOff)!.toISOString()))
  // Flexship Stock Out with no courier scan yet: the courier has it → Shipped ticked (time unknown).
  const so = prog({ ...o28121, flexship_status: 'Stock Out' }, ev28121, NOW28121)
  assert.deepEqual(so.state.shipped, 'done')
  assert.equal(so.step('shipped').at, null)
  assert.ok(!so.st.late.some((l) => l.what === 'Label'), 'no "fulfilled but not shipped" once Flexship says Stock Out')
})

test('progress: delivered → all four ticked, no red due', () => {
  const PICK = '2026-12-21T09:00:00Z', DEL = '2026-12-22T06:00:00Z'
  const o = { ...o28121, picked_up_at: PICK, last_scan_at: DEL, delivered_at: DEL }
  const { st, state, step, p } = prog(o, [...ev28121, pev(PICK, 'courier', 'picked_up'), pev(DEL, 'courier', 'delivered')], NOW28121)
  assert.equal(st.stage, 'done')
  assert.deepEqual(state, { paid: 'done', packed: 'done', shipped: 'done', delivered: 'done' })
  assert.equal(p.current, null)
  assert.equal(step('delivered').at, DEL)
  assert.ok(p.steps.every((x) => !x.due_at))
})

test('progress: sent by hand → no tracking: Packed and Shipped at the Shopify fulfilled time; with a GDEX number: Shipped waits for the GDEX scan', () => {
  const SENT = '2026-12-21T04:00:00Z'
  const noTrack = order({ paid_at: PAID, placed_at: PAID, shopify_fulfilled_at: SENT, flexship_status: 'Insufficient Stock', flexship_read_at: SENT })
  const a = prog(noTrack, [pev(PAID, 'shopify', 'paid'), pev(SENT, 'shopify', 'fulfilled_in_shopify')], NOW28121)
  assert.equal(a.st.sent_by_hand, true)
  assert.equal(a.st.stage, 'done')
  assert.deepEqual(a.state, { paid: 'done', packed: 'done', shipped: 'done', delivered: 'todo' })
  assert.equal(a.step('packed').at, SENT)
  assert.equal(a.step('shipped').at, SENT)
  assert.equal(a.p.current, null)
  const gdex = order({ paid_at: PAID, placed_at: PAID, shopify_fulfilled_at: SENT, shopify_tracking_no: 'MY37388709509', tracking_no: 'MY37388709509', label_at: SENT, flexship_status: 'Insufficient Stock', flexship_read_at: SENT })
  const b = prog(gdex, [pev(SENT, 'shopify', 'label')], '2026-12-21T06:00:00Z')
  assert.equal(b.st.hand_label, 'Sent by hand (Office)')
  assert.deepEqual(b.state, { paid: 'done', packed: 'done', shipped: 'current', delivered: 'todo' })
  assert.ok(!b.st.late.some((l) => l.what === 'Label'), 'a hand order is never "fulfilled but not shipped"')
  const c = prog({ ...gdex, picked_up_at: '2026-12-21T08:00:00Z' }, [pev(SENT, 'shopify', 'label'), pev('2026-12-21T08:00:00Z', 'courier', 'picked_up')], '2026-12-21T09:00:00Z')
  assert.deepEqual(c.state, { paid: 'done', packed: 'done', shipped: 'done', delivered: 'current' })
})


// ── TikTok Shop / Shopee orders (28 Dec 2026) ──────────────────────────────────────────────────
const TT_SHIPBY = '2026-12-15T04:00:00Z' // Tue 15 Dec 12:00 MYT
const tt = (over: Partial<OrderRow> = {}) => order({
  id: 'tt1', channel: 'tiktok', shopify_order_id: null, marketplace_order_id: '576461413000000001', order_name: 'TikTok 576461413000000001',
  email: null, phone: null, ship_by_at: TT_SHIPBY, ...over,
})

test('marketplace: label due = the platform ship-by time; web keeps its target', () => {
  assert.equal(labelDue(tt(), tOff)!.getTime(), Date.parse(TT_SHIPBY))
  assert.equal(labelDue(tt({ ship_by_at: null }), tOff)!.toISOString(), labelDue(order(), tOff)!.toISOString())
  assert.notEqual(labelDue(order(), tOff)!.getTime(), Date.parse(TT_SHIPBY))
  // Other targets as web: pickup after the label, delivery from paid.
  assert.equal(deliveryDue(tt(), tOff)!.toISOString(), deliveryDue(order(), tOff)!.toISOString())
  assert.equal(dueForStage(tt(), 'placed_paid', tOff)!.getTime(), Date.parse(TT_SHIPBY))
})

test('marketplace: stage mapping is the same ladder (ship_by_at changes only the due)', () => {
  const now = new Date('2026-12-14T05:00:00Z')
  assert.equal(computeStage(tt(), now, tOff), 'placed_paid')
  assert.equal(computeStage(tt({ flexship_status: 'Pending' }), now, tOff), 'in_flexship')
  assert.equal(computeStage(tt({ tracking_no: '576000111222', label_at: '2026-12-14T04:00:00Z' }), now, tOff), 'label')
  assert.equal(computeStage(tt({ tracking_no: '576000111222', label_at: '2026-12-14T04:00:00Z', picked_up_at: '2026-12-14T06:00:00Z' }), new Date('2026-12-14T07:00:00Z'), tOff), 'picked_up')
  assert.equal(computeStage(tt({ shopify_cancelled: true }), now, tOff), 'cancelled')
  assert.equal(sentByHand(tt({ shopify_fulfilled_at: '2026-12-14T04:00:00Z', flexship_status: 'Insufficient Stock' })), false, 'never "sent by hand" (no Shopify)')
})

test('marketplace: missed ship-by — no label, label not picked up; never for web; one case per type', () => {
  const late = new Date('2026-12-15T06:00:00Z') // 2 h past ship-by
  const kinds = (o: OrderRow, now: Date) => expectedCases({ ...o, courier_read: true, platform_read: true }, now, tOff).map((c) => c.type)
  // Before ship-by: nothing about ship-by.
  assert.ok(!kinds(tt(), new Date('2026-12-15T03:00:00Z')).includes('missed_ship_by'))
  const noLabel = expectedCases({ ...tt(), courier_read: true, platform_read: true }, late, tOff).find((c) => c.type === 'missed_ship_by')!
  assert.ok(noLabel, 'missed ship-by with no label')
  assert.match(noLabel.summary, /^Missed TikTok ship-by 15 Dec, 12pm \(2 h late\): no label yet$/)
  const labelled = tt({ tracking_no: '576000111222', label_at: '2026-12-15T02:00:00Z', flexship_status: 'Complete Distribution' })
  const l = expectedCases({ ...labelled, courier_read: true, platform_read: true }, late, tOff).find((c) => c.type === 'missed_ship_by')!
  assert.match(l.summary, /label made, not picked up$/)
  assert.ok(!kinds({ ...labelled, picked_up_at: '2026-12-15T05:00:00Z' } as OrderRow, late).includes('missed_ship_by'), 'picked up → no missed ship-by')
  assert.ok(!kinds(order({ ship_by_at: TT_SHIPBY }), late).includes('missed_ship_by'), 'web orders never get it')
  const sh = expectedCases({ ...tt({ channel: 'shopee', order_name: 'Shopee 251224MOCK0001' }), courier_read: true, platform_read: true }, late, tOff).find((c) => c.type === 'missed_ship_by')!
  assert.match(sh.summary, /^Missed Shopee ship-by/)
  const all = kinds(tt(), late)
  assert.equal(new Set(all).size, all.length, 'one case per type')
  assert.ok(INSTANT_ALERT_TYPES.includes('missed_ship_by'))
  // Needs action: the who tag is Flexship.
  const at = caseStuckAt('missed_ship_by', tt(), {})!
  assert.equal(at.chase, 'Flexship')
  assert.equal(at.stuckAt, 'TikTok → Flexship')
  assert.equal(caseStuckAt('missed_ship_by', labelled, {})!.chase, 'Flexship')
})

test('marketplace: TikTok / Shopee order → tracker order (paid, cancelled, ship-by, items, masked name)', () => {
  const ttO = tiktokOrderOf({
    id: '576461413000000001', status: 'AWAITING_SHIPMENT', create_time: 1765684800, paid_time: 1765684920, update_time: 1765685000, rts_sla_time: 1765771200,
    recipient_address: { name: 'A***n', phone_number: '(+60)11*****89', district_info: [{ address_level_name: 'State', address_name: 'Sabah' }] },
    line_items: [{ sku_id: 's1', seller_sku: 'H6', sku_name: 'H6 socks' }, { sku_id: 's1b', seller_sku: 'H6' }, { sku_id: 's2', seller_sku: 'KB-8B' }],
  })
  assert.equal(ttO.paid, true)
  assert.equal(ttO.cancelled, false)
  assert.equal(ttO.shipByAt, new Date(1765771200 * 1000).toISOString())
  assert.equal(ttO.buyerName, 'A***n')
  assert.equal(ttO.state, 'Sabah')
  assert.equal(fmtMarketSkus(ttO.items), 'H6 ×2, KB-8B ×1')
  assert.ok(!JSON.stringify(ttO).includes('*****89'), 'no phone kept')
  assert.equal(tiktokOrderOf({ id: '1', status: 'UNPAID', create_time: 1 }).paid, false)
  assert.equal(tiktokOrderOf({ id: '1', status: 'CANCELLED', create_time: 1 }).cancelled, true)
  assert.equal(tiktokOrderOf({ id: '1', status: 'ON_HOLD', create_time: 1 }).paid, true)
  assert.equal(tiktokOrderOf({ id: '1', status: 'DELIVERED', create_time: 1 }).delivered, true)
  const sp = shopeeOrderOf({
    order_sn: '251224MOCK0001', order_status: 'READY_TO_SHIP', create_time: 1765684800, pay_time: 1765684900, ship_by_date: 1765857600,
    recipient_address: { name: 'B****', state: 'Johor', phone: '******12' }, item_list: [{ model_sku: 'GX', model_quantity_purchased: 3 }],
  })
  assert.equal(sp.paid, true)
  assert.equal(sp.shipByAt, new Date(1765857600 * 1000).toISOString())
  assert.equal(sp.state, 'Johor')
  assert.equal(fmtMarketSkus(sp.items), 'GX ×3')
  assert.equal(shopeeOrderOf({ order_sn: 'X', order_status: 'UNPAID' }).paid, false)
  assert.equal(shopeeOrderOf({ order_sn: 'X', order_status: 'IN_CANCEL' }).paid, false)
  assert.equal(shopeeOrderOf({ order_sn: 'X', order_status: 'CANCELLED' }).cancelled, true)
  assert.equal(marketOrderName('tiktok', '5764'), 'TikTok 5764')
  assert.equal(regionForState('Sabah'), 'east')
})

test('marketplace: platform tracking → stages (Shopee logistics status, TikTok descriptions, status fallback)', () => {
  assert.equal(kindOfPlatformEvent({ at: '', description: 'x', status: 'LOGISTICS_PICKUP_DONE' }), 'picked_up')
  assert.equal(kindOfPlatformEvent({ at: '', description: 'x', status: 'LOGISTICS_DELIVERY_DONE' }), 'delivered')
  assert.equal(kindOfPlatformEvent({ at: '', description: 'Parcel is out for delivery', status: null }), 'out_for_delivery')
  assert.equal(kindOfPlatformEvent({ at: '', description: 'Delivery failed, will retry', status: null }), 'problem')
  assert.equal(kindOfPlatformEvent({ at: '', description: 'Package delivered', status: null }), 'delivered')
  assert.equal(kindOfPlatformEvent({ at: '', description: 'Parcel has been picked up by courier', status: null }), 'picked_up')
  assert.equal(kindOfPlatformEvent({ at: '', description: 'Arrived at sorting hub', status: null }), 'arrived')
  const base = tt({ tracking_no: '576000111222', label_at: '2026-12-14T04:00:00Z', flexship_status: 'Complete Distribution' })
  const run = (events: { at: string; description: string; status: string | null }[], o: { shipped: boolean; delivered: boolean; updatedAt: number }) => {
    const sc = applyScans(base, platformScans({ channel: 'tiktok', ...o }, events))
    return computeStage({ ...base, ...sc.patch }, new Date('2026-12-16T10:00:00Z'), tOff)
  }
  assert.equal(run([{ at: '2026-12-14T06:00:00Z', description: 'Parcel has been picked up by courier', status: null }], { shipped: true, delivered: false, updatedAt: 0 }), 'picked_up')
  assert.equal(run([
    { at: '2026-12-14T06:00:00Z', description: 'Parcel has been picked up by courier', status: null },
    { at: '2026-12-15T01:00:00Z', description: 'Departed from sorting hub', status: null },
  ], { shipped: true, delivered: false, updatedAt: 0 }), 'in_transit')
  assert.equal(run([{ at: '2026-12-16T01:00:00Z', description: 'Out for delivery', status: null }], { shipped: true, delivered: false, updatedAt: 0 }), 'out_for_delivery')
  assert.equal(run([{ at: '2026-12-16T06:00:00Z', description: 'x', status: 'LOGISTICS_DELIVERY_DONE' }], { shipped: true, delivered: true, updatedAt: 0 }), 'done')
  // No events: the order status stands in.
  const upd = Date.parse('2026-12-16T05:00:00Z') / 1000
  assert.equal(run([], { shipped: true, delivered: false, updatedAt: upd }), 'picked_up')
  assert.equal(run([], { shipped: true, delivered: true, updatedAt: upd }), 'done')
  assert.deepEqual(platformScans({ channel: 'shopee', shipped: false, delivered: false, updatedAt: upd }, []), [])
})

test('marketplace: Flexship found by Marketplace Order ID (search path, detail row, pick)', () => {
  const path = marketplaceOrderSearchPath(' 576461413000000001 ')
  assert.match(path, /filter_marketplace_order_id=576461413000000001/)
  assert.match(path, /transaction_type=0/)
  assert.equal(marketplaceOrderIdFromText('Reference No: #27801 Marketplace Order ID: #576461413000000001 Seller SKU -'), '576461413000000001')
  assert.equal(marketplaceOrderIdFromText('Marketplace Order ID : 251224MOCK0001'), '251224MOCK0001')
  assert.equal(marketplaceOrderIdFromText('Reference No: #27801'), null)
  const row = (over: Partial<DeliveryOrderRow>): DeliveryOrderRow => ({ deliveryOrderId: 'DO-1', statusText: 'Pending', shippingNote: '', deliveryMethod: null, dateAdded: null, referenceNo: '9001', html: '', ...over })
  const a = pickMarketplaceRow([row({ marketplaceOrderId: '576461413000000001', referenceNo: '#9001' })], '576461413000000001')
  assert.ok(a.ok && a.data, 'the matching row')
  const b = pickMarketplaceRow([row({ marketplaceOrderId: '999' })], '576461413000000001')
  assert.ok(b.ok && !b.data, "another order's row is dropped")
  const c = pickMarketplaceRow([], '576461413000000001')
  assert.ok(c.ok && !c.data, 'nothing found')
  const d = pickMarketplaceRow([row({ marketplaceOrderId: '576461413000000001', statusText: 'Cancelled' }), row({ marketplaceOrderId: '576461413000000001', referenceNo: '9002', deliveryOrderId: 'DO-2', statusText: 'Pending' })], '576461413000000001')
  assert.ok(d.ok && d.data?.deliveryOrderId === 'DO-2', 'the one not cancelled')
})

test('marketplace: channel filter + names (search, order names, chase line)', () => {
  assert.equal(normaliseOrderName('tiktok 576461413000000001'), 'TikTok 576461413000000001')
  assert.equal(normaliseOrderName('Shopee 251224mock0001'), 'Shopee 251224MOCK0001')
  assert.equal(normaliseOrderName('#27801'), '#27801')
  assert.equal(channelOf('tiktok'), 'tiktok')
  assert.equal(channelOf('shopee'), 'shopee')
  assert.equal(channelOf(null), 'web')
  assert.equal(isMarketplace('web'), false)
  assert.deepEqual([...CHANNELS], ['web', 'tiktok', 'shopee'])
  const item: ChaseItem = {
    orderId: 'tt1', orderName: 'TikTok 576461413000000001', channel: 'tiktok', caseId: 'c1', caseNo: 'C-9001', stuckAt: 'TikTok → Flexship',
    since: '2026-12-14T02:00:00Z', placedAt: '2026-12-14T02:00:00Z', deliveryOrderId: null, trackingNo: null, flexshipStatus: null,
    refusedReason: null, skus: null, shopifySkus: 'H6 ×2',
  }
  const msg = flexshipOrderMessage(item)
  assert.match(msg, /\*TikTok 576461413000000001\*/)
  assert.ok(!msg.includes('(Shopify)'))
  assert.ok(!/Name:|Phone:|Address:/.test(msg), 'no ship-to lines for TikTok / Shopee')
  assert.match(msg, /H6 ×2/)
  // Run slices: each channel ≤ 15 s, ≥ 5 s.
  assert.equal(marketSliceMs(300_000), 15_000)
  assert.equal(marketSliceMs(50_000), 5_000)
  assert.equal(marketSliceMs(100_000), 10_000)
})

// ── 28 Dec 2026 fix: the backfill flood (144 month-old TikTok orders at "label", 60 false cases) ──

test('marketplace fix 1: platform order status → stage with no tracking read (TikTok + Shopee)', () => {
  const upd = 1764460800 // 30 Nov 2025 00:00 UTC-ish: any fixed update time
  const updIso = new Date(upd * 1000).toISOString()
  const ttS = (status: string) => tiktokOrderOf({ id: '1', status, create_time: upd - 86400, paid_time: upd - 86400, update_time: upd, tracking_number: '576000111222' })
  const spS = (status: string) => shopeeOrderOf({ order_sn: 'S1', order_status: status, create_time: upd - 86400, pay_time: upd - 86400, update_time: upd })
  // Flags per status.
  for (const [o, shipped, delivered] of [
    [ttS('AWAITING_SHIPMENT'), false, false], [ttS('AWAITING_COLLECTION'), false, false], [ttS('IN_TRANSIT'), true, false],
    [ttS('DELIVERED'), true, true], [ttS('COMPLETED'), true, true],
    [spS('READY_TO_SHIP'), false, false], [spS('PROCESSED'), false, false], [spS('SHIPPED'), true, false],
    [spS('TO_CONFIRM_RECEIVE'), true, false], [spS('COMPLETED'), true, true],
  ] as const) {
    assert.equal(o.shipped, shipped, `${o.channel} ${o.status} shipped`)
    assert.equal(o.delivered, delivered, `${o.channel} ${o.status} delivered`)
  }
  // The stage from the status alone (a label made a month ago, no tracking read ever).
  const now = new Date('2026-12-28T03:37:00Z')
  const base = tt({ tracking_no: '576000111222', label_at: '2025-11-29T03:00:00Z', paid_at: '2025-11-28T03:00:00Z', placed_at: '2025-11-28T03:00:00Z', ship_by_at: '2025-11-30T03:00:00Z' })
  const stageAfter = (o: ReturnType<typeof ttS>, t = tOff) => {
    const sc = applyScans(base, statusScans(o, base))
    return computeStage({ ...base, ...sc.patch }, now, t)
  }
  assert.equal(stageAfter(ttS('AWAITING_COLLECTION')), 'label', 'not shipped: stays at label')
  assert.equal(stageAfter(ttS('IN_TRANSIT')), 'picked_up', 'TikTok IN_TRANSIT → picked up')
  assert.equal(stageAfter(spS('SHIPPED')), 'picked_up', 'Shopee SHIPPED → picked up')
  assert.equal(stageAfter(spS('TO_CONFIRM_RECEIVE')), 'picked_up', 'Shopee TO_CONFIRM_RECEIVE → in transit side')
  assert.equal(stageAfter(ttS('DELIVERED')), 'done', 'TikTok DELIVERED → delivered → done (check-in off)')
  assert.equal(stageAfter(ttS('COMPLETED')), 'done')
  assert.equal(stageAfter(spS('COMPLETED')), 'done')
  // Delivered at the update time; with check-in on, an old delivery still goes straight to done.
  const d = applyScans(base, statusScans(ttS('DELIVERED'), base)).patch
  assert.equal(d.delivered_at, updIso)
  assert.equal(d.picked_up_at, updIso)
  const tOn = { ...tOff, checkinEnabled: true }
  assert.equal(stageAfter(ttS('DELIVERED'), tOn), 'done', 'older than the check-in window → done, like web')
  const recent = tiktokOrderOf({ id: '1', status: 'DELIVERED', create_time: 1, update_time: Math.floor(now.getTime() / 1000) - 86400 })
  assert.equal(computeStage({ ...base, ...applyScans(base, statusScans(recent, base)).patch }, now, tOn), 'delivered', 'a recent delivery keeps its check-in')
  // Nothing to add when the row already shows it (no duplicate scans).
  assert.deepEqual(statusScans(ttS('DELIVERED'), { delivered_at: updIso }), [])
  assert.deepEqual(statusScans(ttS('IN_TRANSIT'), { picked_up_at: updIso }), [])
  assert.equal(statusScans(ttS('DELIVERED'), { picked_up_at: updIso }).length, 2, 'picked up already, now delivered')
})

test('marketplace fix 2: no missed_ship_by / not_picked_up / stuck / late_delivery before a platform read or a shipped status', () => {
  const now = new Date('2026-12-28T03:37:00Z')
  // The live shape: placed 28 Nov, ship-by 30 Nov, label (TikTok tracking no), J&T page read with no scans.
  const live = tt({ tracking_no: '576000111222', label_at: '2026-11-29T03:00:00Z', paid_at: '2026-11-28T03:00:00Z', placed_at: '2026-11-28T03:00:00Z', ship_by_at: '2026-11-30T03:00:00Z', flexship_status: 'Stock Out' })
  const types = (f: Partial<CaseFacts>) => expectedCases({ ...live, ...f }, now, tOff).map((c) => c.type).sort()
  assert.deepEqual(types({ courier_read: true }), [], 'a J&T read alone is not a platform read: no case')
  assert.deepEqual(types({ courier_read: true, platform_read: false }), [])
  assert.deepEqual(types({ platform_read: true }), ['late_delivery', 'missed_ship_by', 'not_picked_up'], 'read on the platform, still not shipped: all three')
  assert.equal(platformRead({ ...live }), false, 'from the row alone: no scan → not read')
  assert.equal(platformRead({ ...live, picked_up_at: '2026-11-30T03:00:00Z' }), true, 'shipped (status or scan) counts as read')
  // Shipped by status (picked up): no missed ship-by / not picked up; late delivery may open (it is read).
  const shipped = { ...live, picked_up_at: '2026-11-30T05:00:00Z', last_scan_at: '2026-11-30T05:00:00Z' }
  const st = expectedCases({ ...shipped, platform_read: true }, now, tOff).map((c) => c.type).sort()
  assert.ok(!st.includes('missed_ship_by') && !st.includes('not_picked_up'), st.join(','))
  assert.ok(st.includes('late_delivery') && st.includes('stuck'), st.join(','))
  // Delivered by status: nothing (done).
  assert.deepEqual(expectedCases({ ...shipped, delivered_at: '2026-12-01T05:00:00Z', platform_read: true }, now, tOff), [])
  // Stuck waits for the platform too (picked_up_at from status counts as shipped → read).
  // Web is unchanged: the courier read still gates.
  const web = order({ tracking_no: '600000000001', label_at: '2026-11-29T03:00:00Z', paid_at: '2026-11-28T03:00:00Z', flexship_status: 'Stock Out', shopify_fulfilled_at: '2026-11-29T03:00:00Z', shopify_tracking_no: '600000000001' })
  assert.ok(expectedCases({ ...web, courier_read: true }, now, tOff).some((c) => c.type === 'late_delivery'), 'web: courier read is enough')
  assert.ok(!expectedCases({ ...web, courier_read: false }, now, tOff).some((c) => c.type === 'late_delivery'))
})

test('marketplace fix 3: quiet backfill (no case / alert / chase while a channel backfills) + checkpoint parse', () => {
  const back = new Set(['tiktok'])
  assert.equal(quietBackfill({ channel: 'tiktok' }, back), true)
  assert.equal(quietBackfill({ channel: 'shopee' }, back), false, 'Shopee finished: not quiet')
  assert.equal(quietBackfill({ channel: 'web' }, new Set(['web'])), false, 'web is never quiet')
  assert.equal(quietBackfill({ channel: 'tiktok' }, new Set()), false, 'backfill done: problems start')
  assert.equal(parseCheckpoint(JSON.stringify({ phase: 'backfill', from: 1, end: 2, cursor: null }))?.phase, 'backfill')
  assert.equal(parseCheckpoint(JSON.stringify({ phase: 'update', from: 1, cursor: 'x' }))?.cursor, 'x')
  assert.equal(parseCheckpoint('nonsense'), null)
  assert.equal(parseCheckpoint(JSON.stringify({ phase: 'other', from: 1 })), null)
})

test('marketplace fix 5: the 60 live cases auto-resolve (their facts no longer qualify)', () => {
  const now = new Date('2026-12-28T04:07:00Z')
  const live = tt({ tracking_no: '576000111222', label_at: '2026-11-29T03:00:00Z', paid_at: '2026-11-28T03:00:00Z', placed_at: '2026-11-28T03:00:00Z', ship_by_at: '2026-11-30T03:00:00Z', flexship_status: 'Stock Out' })
  // Not read on the platform yet (out of time again): the open missed_ship_by + late_delivery are no longer expected.
  const notRead = expectedCases({ ...live, courier_read: true, platform_read: false }, now, tOff).map((c) => c.type)
  for (const t of ['missed_ship_by', 'late_delivery']) assert.ok(!notRead.includes(t as never), `${t} not expected → auto-resolved`)
  // TikTok says DELIVERED: stage done, nothing expected.
  const upd = Math.floor(Date.parse('2026-12-01T08:00:00Z') / 1000)
  const sc = applyScans(live, statusScans(tiktokOrderOf({ id: '1', status: 'DELIVERED', create_time: 1, update_time: upd }), live))
  const after = { ...live, ...sc.patch }
  assert.equal(computeStage(after, now, tOff), 'done')
  assert.deepEqual(expectedCases({ ...after, platform_read: true }, now, tOff), [])
})

test('Shopee status fix: get_order_detail COMPLETED → delivered at update_time; TO_CONFIRM_RECEIVE / SHIPPED → picked up (the live 261211JQ0H2MCF shape)', () => {
  const base = { order_sn: '261211JQ0H2MCF', create_time: 1765407989, pay_time: 1765622477, update_time: 1765622477, shipping_carrier: 'SPX Express (West Malaysia)', item_list: [{ model_sku: 'M4', model_quantity_purchased: 1 }] }
  const done = shopeeOrderOf({ ...base, order_status: 'COMPLETED' })
  assert.equal(done.delivered, true)
  assert.equal(done.shipped, true)
  const row = { picked_up_at: null, delivered_at: null }
  assert.deepEqual(statusScans(done, row).map((x) => [x.kind, x.at]), [['picked_up', '2025-12-13T10:41:17.000Z'], ['delivered', '2025-12-13T10:41:17.000Z']])
  for (const st of ['TO_CONFIRM_RECEIVE', 'SHIPPED']) {
    const o = shopeeOrderOf({ ...base, order_status: st })
    assert.equal(o.delivered, false, st)
    assert.deepEqual(statusScans(o, row).map((x) => x.kind), ['picked_up'], st)
    assert.deepEqual(statusScans(o, { picked_up_at: '2025-12-12T00:00:00Z', delivered_at: null }), [], `${st}: already picked up`)
  }
  for (const st of ['READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP']) assert.deepEqual(statusScans(shopeeOrderOf({ ...base, order_status: st }), row), [], st)
  // Delivered rows are left alone (no second delivered time).
  assert.deepEqual(statusScans(done, { picked_up_at: 'x', delivered_at: '2025-12-13T10:41:17Z' }), [])
})

test('marketplace fix 6: never chase Flexship when the platform says shipped/delivered (or while backfilling)', () => {
  const none = new Set<string>()
  assert.equal(marketChaseBlocked({ channel: 'tiktok' }, false, none), false, 'not shipped: may be chased')
  assert.equal(marketChaseBlocked({ channel: 'tiktok' }, true, none), true, 'platform event says shipped')
  assert.equal(marketChaseBlocked({ channel: 'shopee', picked_up_at: '2026-12-01T00:00:00Z' }, false, none), true)
  assert.equal(marketChaseBlocked({ channel: 'shopee', delivered_at: '2026-12-01T00:00:00Z' }, false, none), true)
  assert.equal(marketChaseBlocked({ channel: 'tiktok' }, false, new Set(['tiktok'])), true, 'backfilling: quiet')
  assert.equal(marketChaseBlocked({ channel: 'web', picked_up_at: '2026-12-01T00:00:00Z' }, true, new Set(['tiktok'])), false, 'web unchanged')
})

clientTests().then(() => console.log(`order tracker rules: ${passed} groups passed`), (e) => { console.error('FAIL Flexship client against the mock portal'); console.error(e); process.exit(1) })
