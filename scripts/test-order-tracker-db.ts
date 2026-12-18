// Order tracker against the LOCAL test database (scripts/e2e/order-tracker/local-stack.sh).
// Invented orders, a fake Shopify and a fake Flexship built from lib/flexship/fixtures/.
// Refuses to run unless NEXT_PUBLIC_SUPABASE_URL is 127.0.0.1 / localhost.
//
// Run:
//   scripts/e2e/order-tracker/local-stack.sh start
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   scripts/mobile/with-local-env.sh npx tsx scripts/test-order-tracker-db.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { parseErrorLog, parseOrderList, parseTracking, pickOrderRow, type FlexshipOrderRow, type Parsed } from '../lib/flexship/parse'
import { FlexshipOutOfTime, type FlexshipReader } from '../lib/flexship/client'
import { runOrderTracker } from '../lib/orders/sync'
import { getOrderStatus } from '../lib/orders/status'
import { runReport } from '../lib/orders/reports'
import type { ShopifyOrderNode, ShopifyOrdersPage } from '../lib/orders/shopify'

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) {
  console.error('Refusing: NEXT_PUBLIC_SUPABASE_URL is not a local address. This test only runs on the local test stack.')
  process.exit(1)
}
const db = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

const fx = (f: string) => readFileSync(join(__dirname, '../lib/flexship/fixtures', f), 'utf8')
const SECRET = 'local-test-only-flexship-secret-7731'
process.env.FLEXSHIP_USERNAME = 'reader@example.test'
process.env.FLEXSHIP_PASSWORD = SECRET

let passed = 0
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}`); throw e }
}

// ── Fake Shopify ────────────────────────────────────────────────────────────────────────────
// Paid Sat 12 Dec 2026 10:00 MYT → label due Mon 14 Dec 10:00 MYT (Sunday skipped).
const PAID = '2026-12-12T02:00:00Z'
function node(n: number, over: Partial<ShopifyOrderNode> = {}): ShopifyOrderNode {
  return {
    id: `gid://shopify/Order/90${n}`, name: `#${n}`, createdAt: PAID, processedAt: PAID, updatedAt: '2026-12-12T02:05:00Z',
    cancelledAt: null, test: false, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', sourceName: 'web',
    email: `buyer${n}@example.test`, phone: `0120000${n % 1000}`.slice(0, 11), customer: { displayName: `Test Buyer ${n}`, email: null, phone: null },
    shippingAddress: { name: `Test Buyer ${n}`, phone: null, province: 'Selangor', provinceCode: 'SGR' },
    fulfillments: [], transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: PAID }],
    ...over,
  }
}
let shopifyOrders: ShopifyOrderNode[] = []
const resetShopify = () => {
  shopifyOrders = [
    node(27801),
    node(27802, { displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ createdAt: '2026-12-12T08:00:00Z', status: 'SUCCESS', trackingInfo: [] }] }),
    node(27803),
    node(27804),
    node(27805),
    node(27806, { shippingAddress: { name: 'Test Buyer', phone: null, province: 'Sabah', provinceCode: 'SBH' } }),
    node(27807, { sourceName: 'pos' }),
    node(27808, { displayFinancialStatus: 'PENDING', transactions: [] }),
    node(27809, { displayFinancialStatus: 'REFUNDED' }),
    node(27810, { cancelledAt: '2026-12-12T03:00:00Z', displayFinancialStatus: 'VOIDED' }),
  ]
}
async function fakeShopify(): Promise<ShopifyOrdersPage> {
  return { orders: { edges: shopifyOrders.map((n) => ({ cursor: n.id, node: n })), pageInfo: { hasNextPage: false, endCursor: null } } }
}

// ── Fake Flexship (read-only, from the fixtures) ────────────────────────────────────────────
let listHtml = fx('order-list.html')
let overrides: Record<string, Partial<FlexshipOrderRow>> = {}
/** Orders that are not in the fixture list but should be found as a copy of a fixture row (ref → fixture ref). */
const asRef: Record<string, string> = {}
let trackingHtml: Record<string, string> = { '630000000003': fx('tracking.html') }
let signInError: string | null = null
let findThrows: string | null = null
/** Throw FlexshipOutOfTime from the Nth order search on (the run's time budget ran out). */
let outOfTimeAfter: number | null = null
const searched: string[] = []
/** Each search/tracking read takes this long (ms), so reads side by side overlap. */
let readDelay = 0
class FakeReader implements FlexshipReader {
  requests = 0
  finds = 0
  signedOut = false
  inFlight = 0
  maxInFlight = 0
  private async busy() {
    this.inFlight++
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    if (readDelay) await new Promise((r) => setTimeout(r, readDelay))
    this.inFlight--
  }
  async signIn() { this.requests++; if (signInError) throw new Error(signInError) }
  async findOrder(ref: string): Promise<Parsed<FlexshipOrderRow | null>> {
    this.requests++
    searched.push(ref)
    await this.busy()
    if (findThrows) throw new Error(findThrows) // e.g. an HTTP error from the portal
    if (outOfTimeAfter !== null && this.finds++ >= outOfTimeAfter) throw new FlexshipOutOfTime()
    const r = parseOrderList(listHtml)
    if (!r.ok) return r
    // Like the real search by "#<no>": only that order's rows come back. Nothing found = the real
    // "You have not made any previous orders!" page, with no results table at all.
    const fxRef = asRef[ref] ?? ref
    const mine = r.data.rows.filter((x) => x.html.includes(`data-ref="#${fxRef}"`))
    if (!mine.length) {
      const none = parseOrderList(fx('order-list-none.html'))
      if (!none.ok) return none
      return pickOrderRow(none.data.rows, ref)
    }
    const p = pickOrderRow(mine, fxRef)
    if (!p.ok) return p
    return { ok: true, data: p.data ? { ...p.data, ...(fxRef !== ref ? { referenceNo: ref } : {}), ...(overrides[ref] ?? {}) } : null }
  }
  async readErrorLog() { this.requests++; return parseErrorLog(fx('error-log.html')) }
  async readTracking(no: string) { this.requests++; await this.busy(); return parseTracking(trackingHtml[no] ?? fx('tracking-none.html')) }
  async signOut() { this.signedOut = true }
}
let lastReader: FakeReader | null = null
const reader = () => (lastReader = new FakeReader())

const at = (iso: string) => () => new Date(iso)
const run = (kind: 'sync' | 'refresh', when: string, extra: Partial<Parameters<typeof runOrderTracker>[1]> = {}) =>
  // One order at a time unless a step asks for more (several steps check what happens in order).
  runOrderTracker(kind, { db, now: at(when), fetchShopifyPage: fakeShopify, flexship: reader, budgetMs: 50_000, flexshipConcurrency: 1, ...extra })

async function count(table: string, filter?: (q: ReturnType<SupabaseClient['from']>['select'] extends (...a: never[]) => infer R ? R : never) => unknown) {
  let q = db.from(table).select('*', { count: 'exact', head: true })
  if (filter) q = filter(q as never) as typeof q
  const { count: c, error } = await q
  if (error) throw new Error(`${table}: ${error.message}`)
  return c ?? 0
}
async function orderBy(name: string) {
  const { data } = await db.from('order_tracking').select('*').eq('order_name', name).single()
  return data as Record<string, unknown>
}
async function openCaseTypes(name: string) {
  const { data } = await db.from('cases').select('type').eq('order_name', name).in('status', ['open', 'acknowledged'])
  return ((data ?? []) as { type: string }[]).map((c) => c.type).sort()
}

async function main() {
  // Clean the tracker tables (local only).
  for (const t of ['case_events', 'cases', 'order_tracking_events', 'order_tracking', 'order_tracker_runs', 'order_tracker_settings_log']) {
    const { error } = await db.from(t).delete().not('id', 'is', null)
    if (error) throw new Error(`clean ${t}: ${error.message}`)
  }
  await db.from('notifications').delete().eq('type', 'order_case')
  await db.from('settings').delete().eq('key', 'order_tracker_shopify_cursor')
  await db.from('settings').upsert({ key: 'order_tracker_emails', value: 'ops@example.test' }, { onConflict: 'key' })
  resetShopify()

  await step('first run: only paid web orders tracked, unpaid/refunded/cancelled/non-web skipped', async () => {
    const s = await run('sync', '2026-12-15T02:00:00Z')
    assert.equal(s.skipped, undefined)
    assert.equal(s.shopify.tracked, 6)
    assert.deepEqual(s.shopify.skipped, { not_web: 1, unpaid: 1, refunded: 1, cancelled: 1 })
    assert.equal(await count('order_tracking'), 6)
    assert.equal(s.flexship.connected, true)
    assert.equal(s.flexship.ok, true, s.flexship.error)
    assert.equal(s.flexship.refused, 2)
    assert.ok(lastReader!.signedOut, 'signed out after the run')
  })

  await step('stages after the first run', async () => {
    const st = async (n: string) => (await orderBy(n)).stage
    assert.equal(await st('#27801'), 'in_flexship')
    assert.equal(await st('#27802'), 'in_flexship')
    assert.equal(await st('#27803'), 'delivered', 'J&T delivered scan on the tracking page')
    assert.equal(await st('#27804'), 'in_flexship')
    assert.equal(await st('#27805'), 'refused')
    assert.equal(await st('#27806'), 'refused')
    assert.equal((await orderBy('#27806')).region, 'east')
    const o3 = await orderBy('#27803')
    assert.equal(o3.tracking_no, '630000000003')
    assert.equal(o3.picked_up_at, '2026-12-13T11:10:00+00:00')
  })

  await step('cases opened, with instant in-app alerts and alert_sent history', async () => {
    assert.deepEqual(await openCaseTypes('#27801'), ['not_shipped'])
    assert.deepEqual(await openCaseTypes('#27802'), ['fulfilled_not_shipped', 'not_shipped'])
    assert.deepEqual(await openCaseTypes('#27803'), [])
    assert.deepEqual(await openCaseTypes('#27804'), ['insufficient_stock', 'not_shipped'])
    assert.deepEqual(await openCaseTypes('#27805'), ['refused_by_flexship'])
    const { data: nos } = await db.from('cases').select('case_no').order('case_no')
    assert.ok(((nos ?? []) as { case_no: string }[]).every((c) => /^C-\d{4}$/.test(c.case_no)))
    // Instant types: refused ×2, insufficient ×1, fulfilled_not_shipped ×1 → 4 cases × 2 roles.
    assert.equal(await count('notifications', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('type', 'order_case')), 8)
    assert.equal(await count('case_events', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('kind', 'alert_sent')), 4)
    assert.equal(await count('case_events', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('kind', 'opened')), await count('cases'))
  })

  const before = { events: await count('order_tracking_events'), cases: await count('cases'), notes: await count('notifications'), caseEvents: await count('case_events') }
  await step('re-running the sync never duplicates events, cases or alerts', async () => {
    await run('sync', '2026-12-15T02:40:00Z')
    await run('refresh', '2026-12-15T02:45:00Z')
    assert.equal(await count('order_tracking_events'), before.events)
    assert.equal(await count('cases'), before.cases)
    assert.equal(await count('notifications'), before.notes)
    assert.equal(await count('case_events'), before.caseEvents)
  })

  await step('one open case per order per type (database rule)', async () => {
    const o = await orderBy('#27801')
    const { error } = await db.from('cases').insert({ case_no: 'C-9999', order_tracking_id: o.id, order_name: '#27801', type: 'not_shipped', status: 'open', source: 'tracker', summary: 'dup' })
    assert.equal(error?.code, '23505')
  })

  await step('cases auto-resolve when the order moves on', async () => {
    overrides = { '27804': { status: 'Stock Out', statusText: 'Stock Out', trackingNo: '630000000004', stockOutDate: '2026-12-15T03:00:00.000Z' } }
    trackingHtml['630000000004'] = fx('tracking-list.html') // picked up, then a problem scan
    await run('refresh', '2026-12-15T03:30:00Z')
    assert.deepEqual(await openCaseTypes('#27804'), ['problem_scan'])
    const { data: closed } = await db.from('cases').select('type, status, resolved_by').eq('order_name', '#27804').eq('status', 'auto_resolved')
    assert.deepEqual(((closed ?? []) as { type: string }[]).map((c) => c.type).sort(), ['insufficient_stock', 'not_shipped'])
    assert.ok(((closed ?? []) as { resolved_by: string }[]).every((c) => c.resolved_by === 'system'))
    assert.equal(await count('case_events', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('kind', 'auto_resolved')), 2)
  })

  await step('Shopify cancel after tracking ends the order and resolves its cases', async () => {
    shopifyOrders = shopifyOrders.map((n) => (n.name === '#27801' ? { ...n, cancelledAt: '2026-12-15T04:00:00Z', updatedAt: '2026-12-15T04:00:00Z' } : n))
    const s = await run('refresh', '2026-12-15T04:10:00Z')
    assert.equal(s.shopify.ended, 1)
    assert.equal((await orderBy('#27801')).stage, 'cancelled')
    assert.deepEqual(await openCaseTypes('#27801'), [])
  })

  await step('parse failure keeps the last good data and records the error', async () => {
    const o2 = await orderBy('#27802')
    listHtml = fx('order-list-changed.html')
    const s = await run('refresh', '2026-12-15T05:00:00Z')
    assert.equal(s.flexship.ok, false)
    assert.match(s.flexship.error ?? '', /order list|column|reference|status/i)
    const after = await orderBy('#27802')
    assert.equal(after.flexship_status, o2.flexship_status, 'last good status kept')
    const { data: last } = await db.from('order_tracker_runs').select('flexship_ok, flexship_error').eq('kind', 'refresh').order('started_at', { ascending: false }).limit(1).single()
    assert.equal((last as { flexship_ok: boolean }).flexship_ok, false)
    assert.ok((last as { flexship_error: string }).flexship_error)
    listHtml = fx('order-list.html')
  })

  await step('a Flexship request that fails outright is filed under flexship (flexship_ok false), not Shopify', async () => {
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).eq('order_name', '#27802')
    findThrows = 'Flexship answered HTTP 500'
    const s = await run('refresh', '2026-12-15T05:10:00Z')
    findThrows = null
    assert.equal(s.shopify.error, undefined, 'not a Shopify error')
    assert.equal(s.flexship.ok, false)
    assert.match(s.flexship.error ?? '', /HTTP 500/)
    const { data: last } = await db.from('order_tracker_runs').select('flexship_ok, flexship_error, summary').eq('kind', 'refresh').order('started_at', { ascending: false }).limit(1).single()
    const l = last as { flexship_ok: boolean; flexship_error: string; summary: { shopify: { error?: string }; flexship: { error?: string } } }
    assert.equal(l.flexship_ok, false)
    assert.match(l.flexship_error, /HTTP 500/)
    assert.match(l.summary.flexship.error ?? '', /HTTP 500/)
    assert.equal(l.summary.shopify.error, undefined)
  })

  await step('no cases open (or auto-close) while Flexship reads fail', async () => {
    // A new paid order, read by Flexship once, now overdue: normally "No label yet" would open.
    shopifyOrders.push(node(27811))
    await run('sync', '2026-12-15T05:20:00Z')
    const { data: c11 } = await db.from('cases').select('id').eq('order_name', '#27811')
    const ids11 = ((c11 ?? []) as { id: string }[]).map((c) => c.id)
    assert.ok(ids11.length, 'a working run opens the overdue case')
    await db.from('case_events').delete().in('case_id', ids11)
    await db.from('cases').delete().in('id', ids11)
    const snapshot = async () => ((await db.from('cases').select('id, status')).data ?? []).map((c: { id: string; status: string }) => `${c.id}:${c.status}`).sort().join()
    const before = await snapshot()
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    for (const fail of ['sign-in', 'changed page', 'http error'] as const) {
      if (fail === 'sign-in') signInError = 'sign-in refused or not kept'
      if (fail === 'changed page') listHtml = fx('order-list-changed.html')
      if (fail === 'http error') findThrows = 'Flexship answered HTTP 502'
      const s = await run('refresh', `2026-12-16T0${['sign-in', 'changed page', 'http error'].indexOf(fail) + 1}:00:00Z`)
      signInError = null; findThrows = null; listHtml = fx('order-list.html')
      assert.equal(s.flexship.ok, false, fail)
      assert.equal(s.recompute.casesHeld, true, fail)
      assert.equal(s.recompute.casesOpened, 0, `${fail}: case opened`)
      assert.equal(s.recompute.casesAutoResolved, 0, `${fail}: case closed`)
      assert.equal(await snapshot(), before, `${fail}: cases changed`)
      assert.deepEqual(await openCaseTypes('#27811'), [], fail)
    }
    // Not connected at all: same.
    const nc = await run('refresh', '2026-12-16T05:00:00Z', { flexship: null })
    assert.equal(nc.recompute.casesOpened, 0)
    assert.deepEqual(await openCaseTypes('#27811'), [])
    // Flexship back: the overdue order gets its case.
    const ok = await run('refresh', '2026-12-16T06:00:00Z')
    assert.equal(ok.flexship.ok, true, ok.flexship.error)
    assert.deepEqual(await openCaseTypes('#27811'), ['not_shipped'])
  })

  await step('an order not in Flexship (no-results page) never stops the run: the others are read', async () => {
    // #27805, #27806 and #27811 have no row (the real "You have not made any previous orders!" page).
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    searched.length = 0
    const s = await run('refresh', '2026-12-16T07:00:00Z')
    assert.equal(s.flexship.ok, true, s.flexship.error)
    assert.equal(s.flexship.error, undefined)
    assert.ok(searched.includes('27805') && searched.includes('27811'), searched.join(','))
    const { data: rows } = await db.from('order_tracking').select('order_name, flexship_read_at, stage').eq('is_test', false).eq('shopify_cancelled', false)
    const unread = ((rows ?? []) as { order_name: string; flexship_read_at: string | null; stage: string }[])
      .filter((r) => !['done', 'cancelled', 'delivered', 'check_in_due'].includes(r.stage) && (r.flexship_read_at ?? '') < '2026-12-16')
    assert.deepEqual(unread.map((r) => r.order_name), [], 'every due order read, found or not')
    assert.equal(s.flexship.ordersRead, s.flexship.due)
  })

  await step('one bad J&T tracking page never stops the run: recorded, the others are read', async () => {
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    const keep = overrides
    overrides = { ...overrides, '27802': { status: 'Stock Out', statusText: 'Stock Out', trackingNo: '630000000002', stockOutDate: '2026-12-15T03:00:00.000Z' } }
    trackingHtml['630000000002'] = fx('tracking-changed.html') // a page with no scans we can read
    const before4 = await orderBy('#27804')
    const s = await run('refresh', '2026-12-16T07:30:00Z')
    assert.equal(s.flexship.ok, false, 'recorded as a Flexship error (cases held)')
    assert.match(s.flexship.error ?? '', /#27802 tracking page: no scan rows/)
    assert.equal(s.flexship.trackingFailed, 1)
    assert.equal(s.flexship.ordersRead, s.flexship.due, 'every due order read')
    const o2 = await orderBy('#27802')
    assert.equal(o2.flexship_status, 'Stock Out', 'order-list data kept for the order with the bad page')
    assert.equal(o2.tracking_no, '630000000002')
    const o4 = await orderBy('#27804')
    assert.ok((o4.flexship_read_at ?? '') > (before4.flexship_read_at ?? ''), '#27804 (after it) read too')
    const { data: last } = await db.from('order_tracker_runs').select('flexship_ok, flexship_error, summary').eq('kind', 'refresh').order('started_at', { ascending: false }).limit(1).single()
    const l = last as { flexship_ok: boolean; flexship_error: string; summary: { flexship: { trackingFailed?: number } } }
    assert.equal(l.flexship_ok, false)
    assert.match(l.flexship_error, /#27802 tracking page/)
    assert.equal(l.summary.flexship.trackingFailed, 1)

    // The real page shape reads fine: the run is clean again.
    trackingHtml['630000000002'] = fx('tracking-transit.html')
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    const ok = await run('refresh', '2026-12-16T07:40:00Z')
    assert.equal(ok.flexship.ok, true, ok.flexship.error)
    assert.equal(ok.flexship.trackingFailed, undefined)
    const o2b = await orderBy('#27802')
    assert.ok(o2b.picked_up_at, 'picked up from the real-shape page')
    assert.equal(o2b.last_scan_place, 'CHERAS')

    // Not the parcel's page (signed out): saved what it had, then stopped.
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    const lost = await run('refresh', '2026-12-16T07:50:00Z', { flexship: () => { const f = reader(); f.readTracking = async () => ({ ok: false, reason: 'tracking page: went to sign-in (session lost)' }); return f } })
    assert.equal(lost.flexship.ok, false)
    assert.match(lost.flexship.error ?? '', /session lost/)
    assert.ok(lost.flexship.ordersRead < (lost.flexship.due ?? 0), 'stopped after the session was lost')
    overrides = keep
    delete trackingHtml['630000000002']
  })

  await step('a GDEX parcel (MY… number) is read from the same tracking page', async () => {
    // Its page: day-first dates, English statuses, and tracking-item templates in the page script.
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    await db.from('order_tracking').update({ tracking_no: 'MY0000000002', flexship_status: 'Stock Out' }).eq('order_name', '#27802')
    trackingHtml['MY0000000002'] = fx('tracking-gdex.html')
    const s = await run('refresh', '2026-12-16T07:55:00Z')
    assert.equal(s.flexship.ok, true, s.flexship.error)
    assert.equal(s.flexship.trackingFailed, undefined)
    const o = await orderBy('#27802')
    assert.equal(o.picked_up_at, '2026-11-18T07:28:37+00:00')
    assert.equal(o.delivered_at, '2026-11-19T04:06:07+00:00')
    assert.equal(o.last_scan_place, 'Bangi')
    assert.equal(o.courier, 'GDEX')
    const { data: ev } = await db.from('order_tracking_events').select('kind, raw_label').eq('order_tracking_id', o.id).eq('source', 'courier').gte('at', '2026-11-18').lt('at', '2026-11-20')
    const kinds = ((ev ?? []) as { kind: string; raw_label: string }[])
    assert.deepEqual([...new Set(kinds.map((e) => e.kind))].sort(), ['arrived', 'delivered', 'out_for_delivery', 'picked_up'])
    assert.ok(kinds.some((e) => e.raw_label === 'Pickup'))
    delete trackingHtml['MY0000000002']
  })

  await step('sent by hand (Office): a BOOM-like order is never a stock case and is tracked from the Shopify GDEX number', async () => {
    // Paid 9 Nov; Office sent it with GDEX (Shopify fulfilled, MY number); Flexship says Insufficient Stock for ever.
    const paid = '2026-11-09T04:00:00Z'
    shopifyOrders.push(node(27812, {
      createdAt: paid, processedAt: paid, updatedAt: '2026-12-16T07:50:00Z', transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: paid }],
      displayFulfillmentStatus: 'FULFILLED',
      fulfillments: [{ createdAt: '2026-11-18T07:00:00Z', status: 'SUCCESS', trackingInfo: [{ number: 'MY 37388709509', company: 'GDEX' }] }],
    }))
    asRef['27812'] = '27804'
    overrides['27812'] = { status: 'Insufficient Stock', statusText: 'Insufficient Stock', trackingNo: null, stockOutDate: null, deliveredDate: null }
    trackingHtml['MY37388709509'] = fx('tracking-gdex.html')
    const notesBefore = await count('notifications')
    const s = await run('refresh', '2026-12-16T07:56:00Z')
    assert.equal(s.flexship.ok, true, s.flexship.error)
    assert.ok(searched.includes('27812'), 'Flexship was read once')
    let o = await orderBy('#27812')
    assert.equal(o.flexship_status, 'Insufficient Stock')
    assert.equal(o.flexship_stock_issue, false)
    assert.equal(o.shopify_tracking_no, 'MY37388709509')
    assert.equal(o.tracking_no, 'MY37388709509')
    assert.equal(o.courier, 'GDEX')
    assert.equal(o.picked_up_at, '2026-11-18T07:28:37+00:00')
    assert.equal(o.delivered_at, '2026-11-19T04:06:07+00:00', 'delivered from the GDEX "Delivered" row')
    assert.equal(o.last_scan_place, 'Bangi')
    assert.deepEqual(await openCaseTypes('#27812'), [])
    assert.equal(await count('cases', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('order_name', '#27812')), 0, 'no stock case, ever')
    assert.equal(await count('notifications'), notesBefore, 'no alert')
    const { data: ev } = await db.from('order_tracking_events').select('kind').eq('order_tracking_id', o.id)
    assert.ok(!((ev ?? []) as { kind: string }[]).some((e) => e.kind === 'insufficient_stock'))
    // An old stock flag (from before this rule) is cleared, still with no case or alert.
    await db.from('order_tracking').update({ flexship_stock_issue: true, stage: 'label', delivered_at: null, flexship_read_at: '2026-12-01T00:00:00Z' }).eq('id', o.id)
    const n0 = searched.length
    await run('refresh', '2026-12-16T07:57:00Z')
    assert.ok(!searched.slice(n0).includes('27812'), 'sent by hand: Flexship is not searched again, only the tracking page')
    o = await orderBy('#27812')
    assert.equal(o.flexship_stock_issue, false)
    assert.equal(o.delivered_at, '2026-11-19T04:06:07+00:00')
    assert.equal(await count('cases', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('order_name', '#27812')), 0)
    assert.equal(await count('notifications'), notesBefore)
    delete overrides['27812']
  })

  await step('orders are read 3 side by side: every due order read once, same results, sign-in timed', async () => {
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    const one = await run('refresh', '2026-12-16T07:52:00Z')
    const snap = async () => ((await db.from('order_tracking').select('order_name, stage, flexship_status, tracking_no, picked_up_at, delivered_at, last_scan_place').order('order_name')).data ?? []) as unknown[]
    const afterOne = await snap()
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    const from = searched.length
    readDelay = 30
    const three = await run('refresh', '2026-12-16T07:52:00Z', { flexshipConcurrency: 3 })
    readDelay = 0
    assert.equal(three.flexship.ok, one.flexship.ok, three.flexship.error)
    assert.equal(three.flexship.ordersRead, three.flexship.due, 'every due order read')
    assert.equal(three.flexship.due, one.flexship.due)
    assert.ok((lastReader?.maxInFlight ?? 0) > 1, `at most ${lastReader?.maxInFlight} at once`)
    assert.ok((lastReader?.maxInFlight ?? 0) <= 3, `${lastReader?.maxInFlight} at once`)
    const refs = searched.slice(from)
    assert.equal(new Set(refs).size, refs.length, `searched twice: ${refs.join(',')}`)
    assert.deepEqual(await snap(), afterOne, 'same results as one at a time')
    assert.equal(typeof three.flexship.signInMs, 'number')
    assert.equal(lastReader?.signedOut, true)
  })

  await step('due queue: the most overdue and the never-read are taken in turn (never-read ones are not starved)', async () => {
    const { data: openRows } = await db.from('order_tracking').select('id, order_name').not('stage', 'in', '(done,cancelled,delivered,check_in_due)').eq('is_test', false).eq('shopify_cancelled', false).is('tracking_no', null).is('shopify_tracking_no', null).order('order_name')
    const open = (openRows ?? []) as { id: string; order_name: string }[]
    assert.ok(open.length >= 3, `${open.length} open orders without a parcel`)
    const [urgent, neverRead, later] = open
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-10T00:00:00Z', due_at: '2026-12-20T00:00:00Z' }).not('id', 'is', null)
    await db.from('order_tracking').update({ due_at: '2026-12-01T00:00:00Z' }).eq('id', urgent.id)
    await db.from('order_tracking').update({ due_at: '2026-12-30T00:00:00Z', flexship_read_at: null }).eq('id', neverRead.id)
    await db.from('order_tracking').update({ due_at: '2026-12-02T00:00:00Z' }).eq('id', later.id)
    const from = searched.length
    const s = await run('refresh', '2026-12-16T07:54:00Z')
    const refs = searched.slice(from).map((r) => `#${r}`)
    assert.deepEqual(refs.slice(0, 3), [urgent.order_name, neverRead.order_name, later.order_name], refs.join(','))
    assert.equal(s.flexship.ordersRead, s.flexship.due) // (the run then set every due_at again)
  })

  await step('out of time: Flexship reads stop cleanly (flexship_ok true, fewer orders read, no error)', async () => {
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).not('id', 'is', null)
    const casesBefore = await count('cases')
    outOfTimeAfter = 2
    const s = await run('refresh', '2026-12-16T08:00:00Z')
    outOfTimeAfter = null
    assert.equal(s.flexship.ok, true)
    assert.equal(s.flexship.outOfTime, true)
    assert.equal(s.flexship.error, undefined)
    // Stopped at the 3rd search: 2 searched orders read (plus any already-shipped one picked
    // between them, which needs no search), and fewer than were due.
    assert.ok(s.flexship.ordersRead >= 2 && s.flexship.ordersRead < (s.flexship.due ?? 0), `${s.flexship.ordersRead} of ${s.flexship.due} read`)
    assert.notEqual(s.recompute.casesHeld, true, 'not a failure: cases are not held')
    assert.equal(lastReader?.signedOut, true, 'still signs out')
    const { data: last } = await db.from('order_tracker_runs').select('ok, flexship_ok, flexship_error, summary').eq('kind', 'refresh').order('started_at', { ascending: false }).limit(1).single()
    const l = last as { ok: boolean; flexship_ok: boolean; flexship_error: string | null; summary: { flexship: { outOfTime?: boolean } } }
    assert.equal(l.flexship_ok, true)
    assert.equal(l.flexship_error, null)
    assert.equal(l.summary.flexship.outOfTime, true)
    assert.ok(await count('cases') >= casesBefore)
    // Out of time during sign-in (Shopify used the time): also a clean stop.
    const r = await run('refresh', '2026-12-16T08:10:00Z', { flexship: () => { const f = reader(); f.signIn = async () => { throw new FlexshipOutOfTime() }; return f } })
    assert.equal(r.flexship.ok, true)
    assert.equal(r.flexship.outOfTime, true)
    assert.equal(r.flexship.ordersRead, 0)
  })

  await step('order searches use the order number (the client adds "#")', async () => {
    assert.ok(searched.length > 0 && searched.every((r) => /^\d+$/.test(r)), searched.slice(0, 5).join(','))
  })

  await step('no secret in logs, run rows or results', async () => {
    const logs: string[] = []
    const orig = console.error
    console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')) }
    signInError = `Flexship sign-in refused for reader@example.test password=${SECRET}`
    const s = await run('refresh', '2026-12-15T06:00:00Z')
    console.error = orig
    signInError = null
    const everything = JSON.stringify(s) + logs.join('\n')
    assert.ok(!everything.includes(SECRET), 'password leaked')
    assert.ok(!everything.includes('reader@example.test'), 'username leaked')
    const { data: runs } = await db.from('order_tracker_runs').select('*')
    assert.ok(!JSON.stringify(runs).includes(SECRET))
  })

  await step('getOrderStatus by order no, phone and email', async () => {
    const now = new Date('2026-12-15T06:00:00Z')
    const a = await getOrderStatus({ orderName: '27803' }, { db, now })
    assert.equal(a.orders.length, 1)
    assert.equal(a.orders[0].stage, 'delivered')
    assert.ok(a.orders[0].tracking_link)
    const phone = (await orderBy('#27803')).phone as string
    const b = await getOrderStatus({ phone: `+${phone}` }, { db, now })
    assert.ok(b.orders.some((o) => o.order_name === '#27803'))
    const c = await getOrderStatus({ email: 'BUYER27803@example.test' }, { db, now })
    assert.equal(c.orders[0]?.order_name, '#27803')
    assert.equal((await getOrderStatus({ orderName: '#00000' }, { db, now })).orders.length, 0)
  })

  await step('daily digest and weekly report email the team (fake sender) and log alert_sent', async () => {
    const sent: { to: string[]; subject: string; bodyHtml: string }[] = []
    const send = async (p: { to: string[]; subject: string; bodyHtml: string }) => { sent.push(p); return { ok: true } }
    const d = await runReport('daily', { db, now: new Date('2026-12-16T01:00:00Z'), send })
    assert.equal(d.ok, true)
    assert.deepEqual(sent[0].to, ['ops@example.test'])
    assert.ok(!sent[0].bodyHtml.includes(SECRET))
    const w = await runReport('weekly', { db, now: new Date('2026-12-21T01:00:00Z'), send })
    assert.equal(w.ok, true)
    assert.equal(sent.length, 2)
    await db.from('settings').upsert({ key: 'order_tracker_emails', value: '' }, { onConflict: 'key' })
    const none = await runReport('daily', { db, now: new Date('2026-12-16T01:00:00Z'), send })
    assert.equal(none.ok, false)
    assert.match(none.error ?? '', /no recipients/)
    await db.from('settings').upsert({ key: 'order_tracker_emails', value: 'ops@example.test' }, { onConflict: 'key' })
  })

  await step('customer tables are unreadable by anon and authenticated users', async () => {
    for (const t of ['order_tracking', 'order_tracking_events', 'cases', 'case_events', 'order_tracker_runs', 'order_tracker_settings_log']) {
      const r = await anon.from(t).select('*').limit(1)
      assert.ok(r.error, `anon could read ${t}`)
    }
    const authed = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    const { error: signErr } = await authed.auth.signInWithPassword({ email: 'tracker-admin@example.test', password: 'local-test-only-123' })
    assert.equal(signErr, null)
    for (const t of ['order_tracking', 'cases', 'case_events', 'order_tracking_events']) {
      const r = await authed.from(t).select('*').limit(1)
      assert.ok(r.error, `authenticated user could read ${t}`)
    }
  })

  // ── Check-in only for recent deliveries (window 7 days) ─────────────────────────────────
  // tracking.html delivers on 14 Dec 2026 07:22:45 UTC (D). Orders copy #27803's Flexship row.
  const fresh = (n: number, updatedAt: string) => {
    shopifyOrders.push(node(n, { updatedAt }))
    asRef[String(n)] = '27803'
    overrides[String(n)] = { trackingNo: `6300000000${n % 100}` }
    trackingHtml[`6300000000${n % 100}`] = fx('tracking.html')
  }
  const caseCount = (name: string) => count('cases', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('order_name', name))

  await step('check-in: delivered 2 days ago keeps the check-in (delivered, then check-in due)', async () => {
    fresh(27813, '2026-12-16T07:59:00Z')
    await run('refresh', '2026-12-16T08:00:00Z') // D + 2 days
    const o = await orderBy('#27813')
    assert.equal(o.delivered_at, '2026-12-14T07:22:45+00:00')
    assert.equal(o.stage, 'delivered')
    assert.equal(o.due_at, '2026-12-17T07:22:45+00:00', 'check-in due 3 days after delivery')
    await run('refresh', '2026-12-17T12:00:00Z') // D + 3.2 days
    assert.equal((await orderBy('#27813')).stage, 'check_in_due')
  })

  await step('check-in: delivered 8 days ago goes to done (no check-in); an open case on it closes on its own, no alert', async () => {
    const o = await orderBy('#27813')
    // An open case left on the order (e.g. from before this rule) must close by itself.
    const { error } = await db.from('cases').insert({ case_no: 'C-9813', order_tracking_id: o.id, order_name: '#27813', type: 'late_delivery', status: 'open', source: 'tracker', summary: 'left open' })
    assert.equal(error, null)
    const notesBefore = await count('notifications')
    const s = await run('refresh', '2026-12-22T08:00:00Z') // D + 8 days
    const after = await orderBy('#27813')
    assert.equal(after.stage, 'done')
    assert.equal(after.checked_in_at, null, 'skipped, not checked in')
    assert.equal(after.due_at, null)
    assert.deepEqual(await openCaseTypes('#27813'), [])
    const { data: c } = await db.from('cases').select('status, resolved_by').eq('case_no', 'C-9813').single()
    assert.deepEqual(c, { status: 'auto_resolved', resolved_by: 'system' })
    assert.equal(await caseCount('#27813'), 1, 'no new case')
    assert.equal(await count('notifications'), notesBefore, 'no alert')
    assert.ok(s.recompute.stageChanges >= 1)
    const st = await getOrderStatus({ orderName: '27813' }, { db, now: new Date('2026-12-22T08:00:00Z') })
    assert.equal(st.orders[0].stage, 'done')
    assert.equal(st.orders[0].team_line, 'Delivered on 14 Dec. No check-in (delivered more than 7 days ago).')
  })

  await step('check-in: an old delivery read for the first time goes straight to done, never check_in_due', async () => {
    fresh(27815, '2027-01-04T23:00:00Z')
    const notesBefore = await count('notifications')
    await run('refresh', '2027-01-05T00:00:00Z') // D + 21 days, first read
    const o = await orderBy('#27815')
    assert.equal(o.delivered_at, '2026-12-14T07:22:45+00:00')
    assert.equal(o.stage, 'done')
    assert.equal(o.checked_in_at, null)
    assert.equal(await caseCount('#27815'), 0, 'no case')
    assert.equal(await count('notifications'), notesBefore, 'no alert')
    const { count: due } = await db.from('order_tracking').select('id', { count: 'exact', head: true }).eq('stage', 'check_in_due').lt('delivered_at', '2026-12-29T00:00:00Z')
    assert.equal(due, 0, 'nothing delivered more than 7 days before the run is left in check-in due')
    for (const n of ['27813', '27815']) { delete asRef[n]; delete overrides[n] }
  })

  console.log(`order tracker database tests: ${passed} passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
