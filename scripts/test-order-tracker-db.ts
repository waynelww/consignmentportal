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
import { parseOrderErrorLog, parseOrderList, parseTracking, pickOrderRow, type FlexshipOrderRow, type Parsed } from '../lib/flexship/parse'
import { FlexshipOutOfTime, type FlexshipReader } from '../lib/flexship/client'
import { COURIER_READ_MARKER, runOrderTracker } from '../lib/orders/sync'
import { PLATFORM_READ_MARKER } from '../lib/orders/facts'
import { marketCursorKey, shopeeReader, type MarketOrder, type MarketReader, type MarketTrackingEvent, type MarketChannel } from '../lib/orders/marketplace'
import { loadOpenCases, openByChannel } from '../lib/orders/reports'
import { loadTargets } from '../lib/orders/targets'
import type { OrderRow } from '../lib/orders/types'
import { FLEXSHIP_SESSION_KEY, dbSessionStore } from '../lib/flexship/session'
import { flexshipOrderMessage, loadChaseData, loadChaseView, loadFlexshipCard, loadNotResolving } from '../lib/orders/chase'
import type { FetchShipTo } from '../lib/orders/shopify'
import { getOrderStatus } from '../lib/orders/status'
import { loadStuckOnStock, runReport } from '../lib/orders/reports'
import type { ShopifyOrderNode, ShopifyOrdersPage } from '../lib/orders/shopify'
import { PATHS as SP_PATHS, type ShopeeClient } from '../lib/shopee/client'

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
    node(27805, { lineItems: { edges: [{ node: { sku: 'PKOLO MEE', name: 'Kolo Mee patch', quantity: 1 } }, { node: { sku: 'KB-8B', name: 'Socks', quantity: 2 } }] } }),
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
/** The filtered error log per Shopify numeric order id: [Affected by SKU, Comments, Status]. */
const NOT_FOUND = 'Product not found in the product management'
const POS = 'Location ID not match orders'
let errorLog: Record<string, [string, string, string][]> = {}
const errorLogDefault = (): Record<string, [string, string, string][]> => ({
  '9027805': [['PKOLO MEE', NOT_FOUND, 'Fail'], ['KB-8B', NOT_FOUND, 'Fail']],
  '9027806': [['-', 'Await payment status', 'Fail']],
})
errorLog = errorLogDefault()
const errorLogAsked: string[] = []
/** The filtered error-log page in the fixture's shape (no rows = the portal's "No results!"). */
function errorLogPage(id: string, rows: [string, string, string][]) {
  if (!rows.length) return fx('error-log-empty.html')
  // The REAL layout (21 Dec 2026): two <tr> per entry; status = icon (fa-times = Fail, fa-check = Success).
  const tr = rows.map(([sku, c, st], i) => {
    const skuHtml = sku && sku !== '-' ? `<br><b><small>Affected by SKU</small></b><br><span class="label label-primary">${sku}</span>` : ''
    const icon = /success/i.test(st) ? '<i class="fa fa-check" style="color:green;"></i>' : '<i class="fa fa-times" style="color:red;"></i>'
    return `<tr><td><input type="checkbox" /> ${174300 + i}</td><td><img src="shopify.png" /> SHOPIFY <br> <span class="label label-danger">${id}</span></td>`
      + `<td><b><small>AGENT </small></b><br><span class="label label-default">Xocks Shopify</span>${skuHtml}</td>`
      + `<td>${icon} <i class="fa fa-question-circle"></i><br> Date Added <br><span class="label label-default">2026-12-19 14:${String(17 + i).padStart(2, '0')}:19</span></td><td></td></tr>`
      + `<tr><td colspan="5"><b><small>Comments : </small></b>${c}</td></tr>`
  }).join('')
  return fx('error-log-empty.html').replace(/<tbody>[\s\S]*<\/tbody>/, `<tbody>${tr}</tbody>`)
}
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
  /** TikTok / Shopee: the Delivery Order list searched by Marketplace Order ID. */
  async findMarketplaceOrder(id: string): Promise<Parsed<FlexshipOrderRow | null>> {
    this.requests++
    marketSearched.push(id)
    await this.busy()
    const r = marketRows[id]
    return { ok: true, data: r ? { referenceNo: id, deliveryOrderId: null, status: 'Pending', statusText: 'Pending', trackingNo: null, courier: null, dateAdded: null, stockOutDate: null, deliveredDate: null, marketplace: null, skus: [], ...r } : null }
  }
  async readOrderErrorLog(id: string) { this.requests++; errorLogAsked.push(id); return parseOrderErrorLog(errorLogPage(id, errorLog[id] ?? []), id) }
  async readTracking(no: string) { this.requests++; await this.busy(); return parseTracking(trackingHtml[no] ?? fx('tracking-none.html')) }
  async signOut() { this.signedOut = true }
}
/** Fake Flexship rows for TikTok / Shopee orders, by marketplace order ID; and which IDs were searched. */
const marketRows: Record<string, Partial<FlexshipOrderRow>> = {}
const marketSearched: string[] = []
let lastReader: FakeReader | null = null
const reader = () => (lastReader = new FakeReader())

const at = (iso: string) => () => new Date(iso)
/** Fake Shopify ship-to (the live one is read-only GraphQL); records which orders were asked for. */
const shipToAsked: string[] = []
const fakeShipTo: FetchShipTo = async (ids) => {
  shipToAsked.push(...ids)
  return new Map(ids.map((id) => [id, { name: 'Test Buyer', phone: '+60123456789', address: '1 Jalan Ujian, 43000 Kajang, Selangor' }]))
}
const run = (kind: 'sync' | 'refresh', when: string, extra: Partial<Parameters<typeof runOrderTracker>[1]> = {}) =>
  // One order at a time unless a step asks for more (several steps check what happens in order).
  runOrderTracker(kind, { db, now: at(when), fetchShopifyPage: fakeShopify, flexship: reader, budgetMs: 50_000, flexshipConcurrency: 1, fetchShipTo: fakeShipTo, ...extra })

async function count(table: string, filter?: (q: ReturnType<SupabaseClient['from']>['select'] extends (...a: never[]) => infer R ? R : never) => unknown) {
  let q = db.from(table).select('*', { count: 'exact', head: true })
  if (filter) q = filter(q as never) as typeof q
  const { count: c, error } = await q
  if (error) throw new Error(`${table}: ${error.message}`)
  return c ?? 0
}
/** Notifications, leaving out the link-down alerts (a separate check that re-alerts every 6 h). */
async function notesNotLink() {
  const { count: c } = await db.from('notifications').select('id', { count: 'exact', head: true }).not('title', 'like', 'Flexship stopped pulling%').not('title', 'like', 'Flexship link recovered%')
  return c ?? 0
}
async function orderBy(name: string) {
  const { data } = await db.from('order_tracking').select('*').eq('order_name', name).single()
  return data as Record<string, unknown>
}
const rowBy = async (name: string) => (await orderBy(name)) as unknown as OrderRow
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
  // The check-in steps below run with the switch ON (the default is off since the Flexship chase
  // build); the check-in-off and chase steps at the end set their own settings.
  await db.from('settings').upsert({ key: 'order_checkin_enabled', value: 'true' }, { onConflict: 'key' })
  await db.from('settings').upsert([
    { key: 'order_chase_enabled', value: 'false' }, { key: 'order_chase_send', value: 'false' }, // chase on in its own steps
    { key: 'order_chase_whatsapp', value: '+60 11-3255 9998' }, { key: 'order_chase_hours', value: '09:00-19:00' }, { key: 'order_chase_after_hours', value: '24' },
  ], { onConflict: 'key' })
  { const { error } = await db.from('order_flexship_chases').delete().not('id', 'is', null); if (error) throw new Error(`clean order_flexship_chases: ${error.message}`) }
  await db.from('notifications').delete().eq('reference_type', 'flexship_chase')
  await db.from('wa_messages').delete().eq('conversation_key', '601132559998')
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
    // "Product not found": the case names the Shopify SKUs and what to do; another reason does not.
    const { data: rc } = await db.from('cases').select('order_name, summary').eq('type', 'refused_by_flexship').order('order_name')
    const refused = (rc ?? []) as { order_name: string; summary: string }[]
    assert.match(refused.find((c) => c.order_name === '#27805')!.summary,
      /^Flexship refused the order: Product not found: PKOLO MEE, KB-8B · Shopify SKUs: PKOLO MEE ×1, KB-8B ×2 · SKU not in Flexship — place by hand or fix the SKU · Stuck at: Shopify → Flexship/)
    assert.match(refused.find((c) => c.order_name === '#27806')!.summary, /^Flexship refused the order: Await payment status · Stuck at/)
    const o05 = await orderBy('#27805')
    const { data: pl } = await db.from('order_tracking_events').select('raw_label').eq('order_tracking_id', o05.id).eq('source', 'shopify').eq('kind', 'placed')
    assert.deepEqual(pl, [{ raw_label: 'Shopify SKUs: PKOLO MEE ×1, KB-8B ×2' }], 'kept on the placed event (no new column)')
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

  await step('Seller SKUs from the real two-row Delivery Order page: stock case + "Stuck on stock"; an older SKU-less case is filled in', async () => {
    const stockCase = async () => {
      const { data } = await db.from('cases').select('id, summary').eq('order_name', '#27804').eq('type', 'insufficient_stock').in('status', ['open', 'acknowledged']).single()
      return data as { id: string; summary: string }
    }
    assert.match((await stockCase()).summary, /^Flexship says insufficient stock: KB-8B ×1 · Stuck at: Flexship \(not packed\)/)
    assert.deepEqual((await loadStuckOnStock(db)).map((r) => [r.sku, r.orders, r.qty]), [['KB-8B', 1, 1]])
    // Like C-0067 (#28119) before this fix: the stock event has no SKUs and the summary names none.
    const o4 = await orderBy('#27804')
    const c = await stockCase()
    await db.from('order_tracking_events').update({ raw_label: null }).eq('order_tracking_id', o4.id).eq('kind', 'insufficient_stock')
    await db.from('cases').update({ summary: c.summary.replace(': KB-8B ×1', '') }).eq('id', c.id)
    assert.deepEqual((await loadStuckOnStock(db)).map((r) => r.sku), ['SKU not read'])
    // The next sync that re-reads it (25 min on) reads the SKU line from the detail row and fills
    // both in (same case, no new alert).
    const notes = await count('notifications')
    await run('sync', '2026-12-15T03:12:00Z')
    const after = await stockCase()
    assert.equal(after.id, c.id)
    assert.match(after.summary, /^Flexship says insufficient stock: KB-8B ×1 · /)
    assert.deepEqual((await loadStuckOnStock(db)).map((r) => [r.sku, r.orders, r.qty]), [['KB-8B', 1, 1]])
    const { data: ev } = await db.from('order_tracking_events').select('raw_label').eq('order_tracking_id', o4.id).eq('kind', 'insufficient_stock')
    assert.deepEqual(ev, [{ raw_label: 'KB-8B ×1' }])
    assert.equal(await count('notifications'), notes)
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
    // #27811 has been missing from Flexship for 4 days: that is its own not_shipped case, NOT a
    // link-down (only orders paid in the last 48 h count; C-0052, 18 Dec 2026). Refused orders
    // never count either.
    assert.deepEqual(await openCaseTypes('#27811'), ['not_shipped'])
    assert.equal(ok.link?.down, false)
    assert.equal(ok.link?.missing, 0)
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

  await step('sent by hand, no tracking (festive/patch): fulfilled in Shopify, no Flexship DO → done, its cases close, never chased', async () => {
    // Like #26476 (18 Dec): paid 20 Nov, not in Flexship, then fulfilled in Shopify with NO tracking number.
    const paid = '2026-11-20T04:00:00Z'
    const base = { createdAt: paid, processedAt: paid, transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: paid }] }
    shopifyOrders.push(node(27830, { ...base, updatedAt: paid }))
    await run('refresh', '2026-12-16T07:58:00Z')
    let o = await orderBy('#27830')
    assert.equal(o.flexship_status, null)
    assert.ok(o.flexship_read_at, 'Flexship read: not there')
    const before = await openCaseTypes('#27830')
    assert.ok(before.includes('not_shipped'), `open before: ${before.join()}`)
    assert.ok((await loadChaseData(db)).items.some((i) => i.orderName === '#27830' && i.stuckAt === 'Shopify → Flexship'), 'a chase candidate while unfulfilled')
    // Office sends it by hand: Shopify fulfilled, no tracking number.
    const i = shopifyOrders.findIndex((n) => n.name === '#27830')
    shopifyOrders[i] = node(27830, { ...base, updatedAt: '2026-12-16T07:58:10Z', displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ createdAt: '2026-11-23T03:30:00Z', status: 'SUCCESS', trackingInfo: [] }] })
    const notes = await notesNotLink()
    await run('sync', '2026-12-16T07:58:30Z')
    o = await orderBy('#27830')
    assert.equal(o.stage, 'done', 'sent by hand, no tracking: done')
    assert.equal(o.shopify_tracking_no, null)
    assert.deepEqual(await openCaseTypes('#27830'), [], 'its cases closed on their own')
    const { data: cs } = await db.from('cases').select('status').eq('order_name', '#27830')
    assert.ok(((cs ?? []) as { status: string }[]).every((c) => c.status === 'auto_resolved'))
    assert.equal(await notesNotLink(), notes, 'no alert')
    assert.ok(!(await loadChaseData(db)).items.some((x) => x.orderName === '#27830'), 'never chased')
    const st = await getOrderStatus({ orderName: '27830' }, { db, now: new Date('2026-12-16T07:58:30Z') })
    assert.equal(st.orders.length, 1, st.error)
    const so = st.orders[0]
    assert.equal(so.stage, 'done')
    assert.equal(so.team_line, 'Placed by hand in Flexship, no tracking. Fulfilled in Shopify on 23 Nov.')
    assert.equal(so.hand_label, 'Placed by hand in Flexship')
    assert.equal(so.customer_line, 'Your socks were sent on 23 Nov.')
    const n0 = searched.length
    await run('refresh', '2026-12-16T07:59:00Z')
    assert.ok(!searched.slice(n0).includes('27830'), 'done: never read again')

    // With a Shopify tracking number: tracked from Shopify as before (not done, never chased).
    shopifyOrders.push(node(27831, { ...base, updatedAt: '2026-12-16T07:59:00Z', displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ createdAt: '2026-11-23T03:30:00Z', status: 'SUCCESS', trackingInfo: [{ number: '630000000031', company: 'J&T Express' }] }] }))
    await run('refresh', '2026-12-16T07:59:30Z')
    o = await orderBy('#27831')
    assert.ok(o.flexship_read_at)
    assert.equal(o.flexship_status, null)
    assert.equal(o.tracking_no, '630000000031', 'tracked from the Shopify number')
    assert.equal(o.courier, 'J&T Express')
    assert.notEqual(o.stage, 'done')
    const types31 = await openCaseTypes('#27831')
    assert.ok(!types31.some((x) => ['not_shipped', 'fulfilled_not_shipped', 'insufficient_stock'].includes(x)), types31.join())
    assert.ok(!(await loadChaseData(db)).items.some((x) => x.orderName === '#27831'), 'never chased with Flexship')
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
    assert.ok(typeof three.flexship.totalMs === 'number' && three.flexship.totalMs >= 0, 'total Flexship ms in the summary')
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
    const notesBefore = await notesNotLink()
    const s = await run('refresh', '2026-12-22T08:00:00Z') // D + 8 days
    const after = await orderBy('#27813')
    assert.equal(after.stage, 'done')
    assert.equal(after.checked_in_at, null, 'skipped, not checked in')
    assert.equal(after.due_at, null)
    assert.deepEqual(await openCaseTypes('#27813'), [])
    const { data: c } = await db.from('cases').select('status, resolved_by').eq('case_no', 'C-9813').single()
    assert.deepEqual(c, { status: 'auto_resolved', resolved_by: 'system' })
    assert.equal(await caseCount('#27813'), 1, 'no new case')
    assert.equal(await notesNotLink(), notesBefore, 'no alert')
    assert.ok(s.recompute.stageChanges >= 1)
    const st = await getOrderStatus({ orderName: '27813' }, { db, now: new Date('2026-12-22T08:00:00Z') })
    assert.equal(st.orders[0].stage, 'done')
    assert.equal(st.orders[0].team_line, 'Delivered on 14 Dec. No check-in (delivered more than 7 days ago).')
  })

  await step('check-in: an old delivery read for the first time goes straight to done, never check_in_due', async () => {
    fresh(27815, '2027-01-04T23:00:00Z')
    const notesBefore = await notesNotLink()
    await run('refresh', '2027-01-05T00:00:00Z') // D + 21 days, first read
    const o = await orderBy('#27815')
    assert.equal(o.delivered_at, '2026-12-14T07:22:45+00:00')
    assert.equal(o.stage, 'done')
    assert.equal(o.checked_in_at, null)
    assert.equal(await caseCount('#27815'), 0, 'no case')
    assert.equal(await notesNotLink(), notesBefore, 'no alert')
    const { count: due } = await db.from('order_tracking').select('id', { count: 'exact', head: true }).eq('stage', 'check_in_due').lt('delivered_at', '2026-12-29T00:00:00Z')
    assert.equal(due, 0, 'nothing delivered more than 7 days before the run is left in check-in due')
    for (const n of ['27813', '27815']) { delete asRef[n]; delete overrides[n] }
  })

  // ── Check-in switched off (the default since the Flexship chase build) ───────────────────
  await step('check-in off: a recent delivery is done at once, no check-in stage or case; on again: delivered', async () => {
    await db.from('settings').upsert({ key: 'order_checkin_enabled', value: 'false' }, { onConflict: 'key' })
    // #27813 delivered yesterday; not due for a Flexship read (so the read does not change it).
    const recent = { delivered_at: '2027-01-04T07:00:00Z', stage: 'delivered', checked_in_at: null, flexship_read_at: '2027-01-05T00:50:00Z' }
    await db.from('order_tracking').update(recent).eq('order_name', '#27813')
    await run('refresh', '2027-01-05T01:00:00Z')
    let o = await orderBy('#27813')
    assert.equal(o.stage, 'done')
    assert.equal(o.due_at, null)
    assert.deepEqual(await openCaseTypes('#27813'), [])
    const st = await getOrderStatus({ orderName: '27813' }, { db, now: new Date('2027-01-05T01:00:00Z') })
    assert.equal(st.orders[0].team_line, 'Delivered on 4 Jan.')
    // Switched on: today's behaviour (delivered, check-in due after 3 days).
    await db.from('settings').upsert({ key: 'order_checkin_enabled', value: 'true' }, { onConflict: 'key' })
    await db.from('order_tracking').update(recent).eq('order_name', '#27813')
    await run('refresh', '2027-01-05T01:00:00Z')
    o = await orderBy('#27813')
    assert.equal(o.stage, 'delivered')
    await db.from('settings').upsert({ key: 'order_checkin_enabled', value: 'false' }, { onConflict: 'key' })
    await run('refresh', '2027-01-05T01:01:00Z')
    assert.equal((await orderBy('#27813')).stage, 'done')
  })

  // ── No false courier cases ───────────────────────────────────────────────────────────────
  await step('courier cases wait for the first courier read (the 18 Dec flood), then open', async () => {
    // Labelled 20 Dec, Shopify fulfilled; J&T has no scans yet.
    shopifyOrders.push(node(27817, { updatedAt: '2027-01-05T01:30:00Z', displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ createdAt: '2026-12-20T01:00:00Z', status: 'SUCCESS', trackingInfo: [] }] }))
    asRef['27817'] = '27803'
    overrides['27817'] = { trackingNo: '630000000017', stockOutDate: '2026-12-20T00:00:00.000Z', deliveredDate: null }
    trackingHtml['630000000017'] = fx('tracking-none.html')
    await run('refresh', '2027-01-05T01:35:00Z')
    const o = await orderBy('#27817')
    assert.equal(o.tracking_no, '630000000017')
    const marker = async () => (await db.from('order_tracking_events').select('raw_label, source').eq('order_tracking_id', o.id).eq('raw_label', COURIER_READ_MARKER)).data ?? []
    assert.equal((await marker()).length, 1, 'the empty J&T page was read: marker saved')
    assert.deepEqual(await openCaseTypes('#27817'), ['late_delivery', 'not_picked_up'], 'read, no scans: real cases')
    // The same order before any courier read: take the marker away, close its cases, keep it from
    // being read again → recompute opens nothing.
    await db.from('order_tracking_events').delete().eq('order_tracking_id', o.id).eq('source', 'courier')
    const { data: cs } = await db.from('cases').select('id').eq('order_name', '#27817')
    const ids = ((cs ?? []) as { id: string }[]).map((c) => c.id)
    await db.from('case_events').delete().in('case_id', ids)
    await db.from('cases').delete().in('id', ids)
    await db.from('order_tracking').update({ flexship_read_at: '2027-01-05T01:59:00Z' }).eq('id', o.id)
    await run('refresh', '2027-01-05T02:00:00Z')
    assert.deepEqual(await openCaseTypes('#27817'), [], 'never read by the courier page: no courier case')
    // Read again: the marker comes back, the cases open.
    await db.from('order_tracking').update({ flexship_read_at: '2026-12-01T00:00:00Z' }).eq('id', o.id)
    await run('refresh', '2027-01-05T02:05:00Z')
    assert.equal((await marker()).length, 1)
    assert.deepEqual(await openCaseTypes('#27817'), ['late_delivery', 'not_picked_up'])
    // Every open case says where it is stuck, since when, and who to chase.
    const { data: open } = await db.from('cases').select('order_name, type, summary').in('status', ['open', 'acknowledged']).eq('source', 'tracker')
    const rows = (open ?? []) as { order_name: string; type: string; summary: string }[]
    assert.ok(rows.length >= 3)
    for (const c of rows) assert.match(c.summary, / · Stuck at: .+ · Chase: (Flexship|Courier|Office)$/, `${c.order_name} ${c.type}: ${c.summary}`)
    const np = rows.find((c) => c.order_name === '#27817' && c.type === 'not_picked_up')!
    assert.match(np.summary, /Stuck at: Courier \(not picked up\) since 20 Dec, 8am \(stuck 16 d 2 h\) · Chase: Courier$/)
  })

  await step('orders not in Flexship (refused or missing) with no SKUs kept: SKUs read from Shopify by id, case updated', async () => {
    const o05 = await orderBy('#27805')
    // As if tracked before this change: no line items in the Shopify read, no SKUs on the event.
    const i05 = shopifyOrders.findIndex((n) => n.name === '#27805')
    const saved = shopifyOrders[i05]
    shopifyOrders[i05] = { ...saved, lineItems: undefined }
    await db.from('order_tracking_events').update({ raw_label: null }).eq('order_tracking_id', o05.id).eq('source', 'shopify').eq('kind', 'placed')
    const calls: string[][] = []
    const fetchShopifySkus = async (ids: string[]) => { calls.push([...ids].sort()); return new Map([['gid://shopify/Order/9027805', 'PKOLO MEE ×1']]) }
    await run('refresh', '2027-01-05T02:06:00Z', { fetchShopifySkus })
    assert.deepEqual(calls, [['gid://shopify/Order/9027805', 'gid://shopify/Order/9027806', 'gid://shopify/Order/9027811']],
      'only orders not in Flexship (refused #27805/#27806, missing #27811) with no SKUs yet')
    const { data: c } = await db.from('cases').select('summary').eq('order_name', '#27805').eq('type', 'refused_by_flexship').in('status', ['open', 'acknowledged']).single()
    assert.match((c as { summary: string }).summary, / · Shopify SKUs: PKOLO MEE ×1 · SKU not in Flexship — place by hand or fix the SKU · /)
    // Next run: #27805 has its SKUs, only #27806 and #27811 (still none) are asked again.
    await run('refresh', '2027-01-05T02:07:00Z', { fetchShopifySkus })
    assert.deepEqual(calls[1], ['gid://shopify/Order/9027806', 'gid://shopify/Order/9027811'])
    // A failing Shopify read never stops the run.
    const s = await run('refresh', '2027-01-05T02:08:00Z', { fetchShopifySkus: async () => { throw new Error('Shopify 503') } })
    assert.equal(s.flexship.ok, true)
    shopifyOrders[i05] = saved
  })

  // ── Flexship link down ───────────────────────────────────────────────────────────────────
  await step('Flexship link down: an old-order case (C-0052) auto-resolves on the next sync', async () => {
    // As the old rule left it on 18 Dec: a link-down case open on an order paid weeks ago.
    const o11 = await orderBy('#27811')
    const { data: c52, error } = await db.from('cases').insert({
      case_no: 'C-9052', order_tracking_id: o11.id, order_name: '#27811', channel: 'web', type: 'flexship_link_down', status: 'open', source: 'tracker',
      summary: 'Flexship has stopped pulling Shopify orders since 17 Dec, 1pm; 1 order missing: #27811', opened_at: '2026-12-18T07:00:00Z',
    }).select('id').single()
    assert.ok(c52, error?.message)
    const s = await run('sync', '2027-01-05T01:40:00Z')
    assert.equal(s.link?.down, false)
    assert.equal(s.link?.missing, 0, '#27811 (paid 12 Dec) is its own not_shipped case')
    assert.equal(s.link?.recovered, true)
    const { data: after } = await db.from('cases').select('status, resolved_by').eq('id', (c52 as { id: string }).id).single()
    assert.deepEqual(after, { status: 'auto_resolved', resolved_by: 'system' })
    assert.deepEqual(await openCaseTypes('#27811'), ['not_shipped'])
  })

  await step('Flexship link down: 2 recent orders missing, or 1 for 6 dispatch hours; one alert per 6 h; recovery alert', async () => {
    // Two orders paid Tue 5 Jan 08:00 MYT, never pulled into Flexship.
    const p = '2027-01-05T00:00:00Z'
    const fresh = (n: number) => node(n, { createdAt: p, processedAt: p, updatedAt: '2027-01-05T00:05:00Z', transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: p }] })
    shopifyOrders.push(fresh(27840), fresh(27841))
    const linkCases = async () => ((await db.from('cases').select('id, order_name, summary, status').eq('type', 'flexship_link_down').in('status', ['open', 'acknowledged'])).data ?? []) as { id: string; order_name: string; summary: string; status: string }[]
    // 09:30 MYT: only 1.5 working hours since payment: not missing yet.
    let s = await run('refresh', '2027-01-05T01:30:00Z')
    assert.equal(s.link?.missing, 0)
    assert.equal((await linkCases()).length, 0)
    // 12:00 MYT: both missing (3 working h) → down.
    s = await run('refresh', '2027-01-05T04:00:00Z')
    assert.equal(s.link?.down, true)
    assert.equal(s.link?.missing, 2)
    const link = await linkCases()
    assert.equal(link.length, 1, 'one link-down case, ever open at once')
    assert.equal(link[0].order_name, '#27840', 'on the oldest missing order')
    assert.match(link[0].summary, /^Flexship has stopped pulling Shopify orders since .+; 2 orders missing: #27840, #27841 · Stuck at: Shopify → Flexship .+ · Chase: Flexship$/)
    const alerts = () => count('case_events', (q) => (q as never as { eq: (a: string, b: string) => { eq: (a: string, b: string) => unknown } }).eq('case_id', link[0].id).eq('kind', 'alert_sent'))
    assert.equal(await alerts(), 1)
    await run('refresh', '2027-01-05T04:10:00Z')
    assert.equal(await alerts(), 1, 'no new alert inside 6 h')
    // Flexship pulls #27840: 1 missing, only 3.3 dispatch hours (09:00→12:20) → not down, recovered.
    asRef['27840'] = '27801'
    const recNotes = async () => ((await db.from('notifications').select('id').eq('title', 'Flexship link recovered')).data ?? []).length
    const r0 = await recNotes()
    s = await run('refresh', '2027-01-05T04:20:00Z')
    assert.equal(s.link?.missing, 1)
    assert.equal(s.link?.down, false, '1 order under 6 dispatch hours is not "link down"')
    assert.equal(s.link?.recovered, true)
    assert.equal(await recNotes(), r0 + 2, 'admin + ops')
    const { data: after } = await db.from('cases').select('status, resolved_by').eq('id', link[0].id).single()
    assert.deepEqual(after, { status: 'auto_resolved', resolved_by: 'system' })
    // 15:30 MYT: #27841 has been missing 6.5 dispatch hours → down again, on it.
    s = await run('refresh', '2027-01-05T07:30:00Z')
    assert.equal(s.link?.down, true)
    assert.equal(s.link?.missing, 1)
    assert.equal((await linkCases())[0]?.order_name, '#27841')
    // Pulled: recovered.
    asRef['27841'] = '27801'
    s = await run('refresh', '2027-01-05T07:40:00Z')
    assert.equal(s.link?.down, false)
    assert.equal(s.link?.recovered, true)
    assert.equal((await linkCases()).length, 0)
    assert.equal((await orderBy('#27841')).flexship_status, 'Pending')
    // Out of the way of the chase steps below.
    for (const n of ['#27840', '#27841']) {
      const o = await orderBy(n)
      const { data: cs } = await db.from('cases').select('id').eq('order_tracking_id', o.id)
      const ids = ((cs ?? []) as { id: string }[]).map((c) => c.id)
      await db.from('case_events').delete().in('case_id', ids)
      await db.from('cases').delete().in('id', ids)
      await db.from('order_tracking_events').delete().eq('order_tracking_id', o.id)
      await db.from('order_tracking').delete().eq('id', o.id)
    }
    shopifyOrders = shopifyOrders.filter((x) => !['#27840', '#27841'].includes(x.name))
    delete asRef['27840']; delete asRef['27841']
  })

  await step('error log per order (#28083): a link-down case on a refused order auto-resolves; refused case lists the SKUs; POS-only rows make no case', async () => {
    const p = '2027-01-05T00:00:00Z'
    const fresh = (n: number) => node(n, { createdAt: p, processedAt: p, updatedAt: '2027-01-05T00:05:00Z', transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: p }] })
    shopifyOrders.push(fresh(27842), fresh(27843))
    // #27843: its error log only has a POS sale row ("Location ID not match orders").
    errorLog['9027843'] = [['KB-8B', POS, 'Fail']]
    errorLogAsked.length = 0
    let s = await run('refresh', '2027-01-05T04:00:00Z')
    assert.ok(errorLogAsked.includes('9027842') && errorLogAsked.includes('9027843'), 'error log read per order, by the Shopify numeric id')
    assert.equal(s.flexship.posIgnored, 1)
    assert.equal(s.link?.down, true, '2 orders missing (POS rows do not make an order "found")')
    const linkCase = async () => ((await db.from('cases').select('id, order_name, status').eq('type', 'flexship_link_down').in('status', ['open', 'acknowledged'])).data ?? []) as { id: string; order_name: string }[]
    const [lc] = await linkCase()
    assert.equal(lc.order_name, '#27842')
    // Later the filtered error log shows #27842 was refused: #28083's 7 SKUs (spaces kept).
    const FOODIE = ['PCLAYPOT CHICKEN RICE', 'PCHAR KEUY TEOW', 'PWAN TAN HOR', 'PKOLO MEE', 'PBANANA LEAF', 'PFISH HEAD CURRY', 'PKAM HEONG CRAB'] // #28083's real SKUs
    // Plus a POS row, and a row with a success (check) icon that must not count.
    errorLog['9027842'] = [...FOODIE.map((k): [string, string, string] => [k, NOT_FOUND, 'Fail']), ['KB-8B', POS, 'Fail'], ['OK SKU', NOT_FOUND, 'Success']]
    await db.from('order_tracking').update({ flexship_read_at: null }).in('order_name', ['#27842'])
    s = await run('refresh', '2027-01-05T04:10:00Z')
    const o42 = await orderBy('#27842')
    assert.equal(o42.stage, 'refused')
    assert.equal(o42.flexship_refused_reason, `Product not found: ${FOODIE.join(', ')}`)
    assert.equal(s.link?.refusedNotLink, true)
    const { data: lcAfter } = await db.from('cases').select('status, resolved_by').eq('id', lc.id).single()
    assert.deepEqual(lcAfter, { status: 'auto_resolved', resolved_by: 'system' })
    const { data: ev } = await db.from('case_events').select('body').eq('case_id', lc.id).eq('kind', 'auto_resolved')
    assert.deepEqual(ev, [{ body: 'Was refused by Flexship, not a link problem' }])
    assert.deepEqual(await openCaseTypes('#27842'), ['refused_by_flexship'])
    const { data: rc } = await db.from('cases').select('summary').eq('order_name', '#27842').eq('type', 'refused_by_flexship').single()
    assert.match((rc as { summary: string }).summary, new RegExp(`^Flexship refused the order: Product not found: ${FOODIE.join(', ')} · Shopify SKUs: `))
    // The refused order no longer counts: 1 missing (#27843, 3 dispatch h) is not "link down".
    assert.equal(s.link?.missing, 1)
    assert.equal(s.link?.down, false)
    assert.equal((await linkCase()).length, 0)
    // #27843 (POS rows only): not refused, no case from the error log.
    const o43 = await orderBy('#27843')
    assert.equal(o43.flexship_refused_reason, null)
    assert.equal(o43.stage, 'placed_paid')
    assert.deepEqual(await openCaseTypes('#27843'), [])
    // Read once: an order already refused is not looked up again.
    errorLogAsked.length = 0
    await db.from('order_tracking').update({ flexship_read_at: null }).eq('order_name', '#27842')
    await run('refresh', '2027-01-05T04:20:00Z')
    assert.ok(!errorLogAsked.includes('9027842'))
    for (const n of ['#27842', '#27843']) {
      const o = await orderBy(n)
      const { data: cs } = await db.from('cases').select('id').eq('order_tracking_id', o.id)
      const ids = ((cs ?? []) as { id: string }[]).map((c) => c.id)
      await db.from('case_events').delete().in('case_id', ids)
      await db.from('cases').delete().in('id', ids)
      await db.from('order_tracking_events').delete().eq('order_tracking_id', o.id)
      await db.from('order_tracking').delete().eq('id', o.id)
    }
    shopifyOrders = shopifyOrders.filter((x) => !['#27842', '#27843'].includes(x.name))
    delete errorLog['9027842']; delete errorLog['9027843']
    // Clear the link-down cases this step opened, out of the way of the chase steps.
    const { data: lk } = await db.from('cases').select('id').eq('type', 'flexship_link_down')
    const lkIds = ((lk ?? []) as { id: string }[]).map((c) => c.id)
    await db.from('case_events').delete().in('case_id', lkIds)
    await db.from('cases').delete().in('id', lkIds)
  })

  // ── Chase Flexship ───────────────────────────────────────────────────────────────────────
  const waCalls: { to: string; text: string }[] = []
  let waAnswer: { ok: boolean; waMessageId?: string; errorMessage?: string } = { ok: true, waMessageId: 'wamid.test' }
  const sendWa = async (to: string, text: string) => { waCalls.push({ to, text }); return waAnswer }
  const chaseRows = async () => ((await db.from('order_flexship_chases').select('*').order('created_at')).data ?? []) as { id: string; kind: string; status: string; sent_to: string; message: string; order_names: string[]; error: string | null; created_at: string }[]
  const chaseNotes = async (like: string) => ((await db.from('notifications').select('title').like('title', like)).data ?? []).length
  const flexshipWa = async () => count('wa_messages', (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq('conversation_key', '601132559998'))
  const paidAt = (n: number, iso: string) => node(n, { createdAt: iso, processedAt: iso, updatedAt: iso, transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: iso }] })

  await step('chase (TEST MODE, send=false): every due order in ONE draft, nothing sent', async () => {
    await db.from('settings').upsert({ key: 'order_chase_enabled', value: 'true' }, { onConflict: 'key' })
    const s = await run('sync', '2027-01-05T02:00:00Z', { sendWa }) // Tue 10:00 MYT
    const due = (await loadChaseData(db)).items
    assert.ok(due.length >= 2, `due: ${due.map((i) => i.orderName).join()}`)
    assert.ok(due.every((i) => !['Courier', 'Office'].some((w) => i.stuckAt.startsWith(w))), 'only Flexship stuck points')
    assert.ok(!due.some((i) => i.orderName === '#27817'), 'a courier case is not chased with Flexship')
    assert.equal(s.chase?.send, false)
    assert.equal(s.chase?.chased, due.length)
    const rows = await chaseRows()
    assert.equal(rows.length, 1, 'ONE message')
    assert.equal(rows[0].kind, 'chase')
    assert.equal(rows[0].status, 'draft')
    assert.equal(rows[0].sent_to, '+60 11-3255 9998')
    assert.deepEqual([...rows[0].order_names].sort(), due.map((i) => i.orderName).sort())
    for (const i of due) assert.ok(rows[0].message.includes(`*${i.orderName}* (Shopify)`), i.orderName)
    assert.match(rows[0].message, /^@Roy \(Fulfilment Centre\) @~R'z @~ateneykin98 hi, /)
    assert.ok(rows[0].message.endsWith('Thank you! 🙏'), rows[0].message)
    // Orders with no Delivery Order carry Name / Phone / Address (read from Shopify); the others don't.
    const noDo = due.filter((i) => !i.deliveryOrderId && !i.flexshipStatus)
    assert.equal(rows[0].message.split('Name: Test Buyer\nPhone: +60123456789\nAddress: 1 Jalan Ujian, 43000 Kajang, Selangor\nDO: none').length - 1, noDo.length, rows[0].message)
    assert.deepEqual([...new Set(shipToAsked)].sort(), [...new Set(noDo.map((i) => i.shopifyOrderId!))].sort(), 'ship-to read only for orders not in Flexship')
    // The order page's card: the same block, one order, read-only.
    const one = due[0]
    const card = await loadFlexshipCard(db, one.orderName, { fetchShipTo: fakeShipTo })
    assert.ok(card, 'card shown for a chased order')
    assert.equal(card!.item.stuckAt, one.stuckAt)
    assert.equal(card!.whatsapp, '+60 11-3255 9998')
    const cm = flexshipOrderMessage(card!.item)
    assert.ok(cm.startsWith("@Roy (Fulfilment Centre) @~R'z @~ateneykin98 hi, ") && cm.includes(`*${one.orderName}* (Shopify)`) && cm.endsWith('Thank you! 🙏'), cm)
    assert.equal(card!.chaseLine, 'Already chased 1 time, last 5 Jan, 10am', 'the grey line, from the chase history')
    assert.equal((await chaseRows()).length, 1, 'the card writes nothing')
    assert.equal(waCalls.length, 0, 'send=false: WhatsApp never called')
    assert.equal(await flexshipWa(), 0, 'no WhatsApp message logged')
    assert.equal(await chaseNotes(`Flexship chase ready (${due.length} orders)`), 2, 'in-app alert to admin + ops')
    // History on each order's case.
    const { data: ev } = await db.from('case_events').select('case_id, body').like('body', 'Flexship chase [%')
    assert.equal((ev ?? []).length, due.length)
    for (const e of (ev ?? []) as { body: string }[]) assert.match(e.body, new RegExp(`^Flexship chase \\[.+\\] draft · ${rows[0].id}$`))
    // The view: grouped, with the draft, the copy text and the wa.me link.
    const v = await loadChaseView(db, new Date('2027-01-05T02:00:00Z'))
    assert.equal(v.settings.send, false)
    assert.equal(v.drafts[0].message, rows[0].message)
    assert.match(v.drafts[0].waLink, /^https:\/\/wa\.me\/601132559998\?text=%40Roy%20\(Fulfilment%20Centre\)%20%40~R'z%20%40~ateneykin98%20hi%2C%20/)
    assert.ok(v.groups.flatMap((g) => g.orders).every((o) => o.state === 'chased'))
  })

  await step('chase: never twice for the same stuck point (next syncs the same day)', async () => {
    for (const t of ['2027-01-05T02:30:00Z', '2027-01-05T05:00:00Z', '2027-01-05T10:30:00Z']) {
      const s = await run('sync', t, { sendWa })
      assert.equal(s.chase?.chased, 0, t)
      assert.equal(s.chase?.reminded, 0, t)
    }
    assert.equal((await chaseRows()).length, 1)
    assert.equal(waCalls.length, 0)
  })

  await step('chase: an order due at 22:00 waits, then goes in the 09:00 message with "Still waiting on"', async () => {
    // Paid Mon 4 Jan 22:00 MYT, not in Flexship: due Tue 22:00 MYT.
    shopifyOrders.push(paidAt(27820, '2027-01-04T14:00:00Z'))
    const s22 = await run('sync', '2027-01-05T14:30:00Z', { sendWa }) // Tue 22:30 MYT
    assert.ok((await openCaseTypes('#27820')).length >= 1, 'its case is open')
    assert.equal(s22.chase?.inHours, false)
    assert.equal(s22.chase?.chased, 0)
    assert.ok((s22.chase?.waiting ?? 0) >= 1)
    assert.equal((await chaseRows()).length, 1, 'nothing at 22:30')
    const s08 = await run('sync', '2027-01-06T00:30:00Z', { sendWa }) // Wed 08:30
    assert.equal(s08.chase?.chased, 0)
    const s09 = await run('sync', '2027-01-06T01:00:00Z', { sendWa }) // Wed 09:00
    assert.equal(s09.chase?.chased, 1)
    assert.ok((s09.chase?.reminded ?? 0) >= 2, 'yesterday\'s orders: still waiting')
    const rows = await chaseRows()
    assert.equal(rows.length, 2, 'ONE new message')
    assert.ok(rows[1].order_names.includes('#27820'))
    assert.match(rows[1].message, /\n\nStill waiting on these, any update\?\n\n\*#/)
    assert.match(rows[1].message, /Chased 1 time/)
    assert.ok(rows[1].message.indexOf('#27820') < rows[1].message.indexOf('Still waiting on'), 'new order in the groups, above the reminders')
    assert.equal(waCalls.length, 0)
  })

  await step('chase: still stuck 24 h after the first chase → raised to the team (test mode too), once', async () => {
    const s = await run('sync', '2027-01-06T02:00:00Z', { sendWa }) // first chase was Tue 02:00Z
    const first = (await chaseRows())[0].order_names
    assert.equal(s.chase?.raised, first.length)
    assert.equal(await chaseNotes(`Flexship not resolving (${first.length} orders)`), 2)
    const { data: ev } = await db.from('case_events').select('body').like('body', 'Flexship not resolving [%')
    assert.equal((ev ?? []).length, first.length)
    const s2 = await run('sync', '2027-01-06T02:30:00Z', { sendWa })
    assert.equal(s2.chase?.raised, 0, 'once')
    const nr = await loadNotResolving(db)
    assert.deepEqual(nr.map((x) => x.orderName).sort(), [...first].sort(), 'for the 9 am digest')
    assert.ok(nr.every((x) => x.times >= 2), 'chase + reminder')
    const v = await loadChaseView(db, new Date('2027-01-06T02:30:00Z'))
    assert.ok(v.groups.flatMap((g) => g.orders).some((o) => o.state === 'raised to team'))
    assert.equal(waCalls.length, 0)
  })

  await step('chase SENDING (send=true): sent on WhatsApp, one follow-up after 2 working hours', async () => {
    await db.from('settings').upsert({ key: 'order_chase_send', value: 'true' }, { onConflict: 'key' })
    shopifyOrders.push(paidAt(27821, '2027-01-05T03:00:00Z')) // due Wed 11:00 MYT
    const s = await run('sync', '2027-01-06T03:05:00Z', { sendWa }) // 11:05 MYT: its case is open (late)
    assert.equal(s.chase?.chased, 1)
    assert.equal(waCalls.length, 1, 'one WhatsApp')
    assert.equal(waCalls[0].to, '601132559998')
    assert.match(waCalls[0].text, /\*#27821\* \(Shopify\)/)
    const last = (await chaseRows()).at(-1)!
    assert.equal(last.status, 'sent')
    assert.equal(await flexshipWa(), 1, 'logged in wa_messages')
    // 2 working hours: not at 13:04, once at 13:05, never again.
    assert.equal((await run('sync', '2027-01-06T05:04:00Z', { sendWa })).chase?.followedUp, 0)
    assert.equal((await run('sync', '2027-01-06T05:05:00Z', { sendWa })).chase?.followedUp, 1)
    assert.equal(waCalls.length, 2)
    assert.match(waCalls[1].text, /^@Roy \(Fulfilment Centre\) @~R'z @~ateneykin98 hi, any update on these\?\n\n\*#/)
    assert.match(waCalls[1].text, /#27821/)
    assert.equal((await chaseRows()).at(-1)!.kind, 'follow_up')
    assert.equal((await run('sync', '2027-01-06T06:00:00Z', { sendWa })).chase?.followedUp, 0, 'ONE follow-up')
    assert.equal(waCalls.length, 2)
  })

  await step('chase: a reply from Flexship\'s number stops the follow-up', async () => {
    shopifyOrders.push(paidAt(27822, '2027-01-05T06:30:00Z')) // due Wed 14:30 MYT
    await run('sync', '2027-01-06T06:35:00Z', { sendWa })
    assert.equal(waCalls.length, 3)
    await db.from('wa_messages').insert({ phone: '601132559998', direction: 'inbound', conversation_key: '601132559998', message_type: 'text', body: 'Checking now', status: 'received', created_at: '2027-01-06T07:00:00Z' })
    const s = await run('sync', '2027-01-06T08:30:00Z', { sendWa }) // 16:30 MYT, 2 h on
    assert.equal(s.chase?.followedUp, 0)
    assert.equal(waCalls.length, 3)
    const sent = (await chaseRows()).filter((r) => r.status === 'sent' && r.created_at < '2027-01-06T07:00:00Z')
    const { data: replied } = await db.from('order_flexship_chases').select('replied_at').in('id', sent.map((r) => r.id))
    assert.ok(((replied ?? []) as { replied_at: string | null }[]).every((r) => r.replied_at), 'replied_at set')
  })

  await step('chase: a failed send keeps the draft, alerts the team, and is never retried in a loop', async () => {
    waAnswer = { ok: false, errorMessage: 'Re-engagement message: outside the 24 h window' }
    shopifyOrders.push(paidAt(27823, '2027-01-05T09:00:00Z')) // due Wed 17:00 MYT
    const s = await run('sync', '2027-01-06T09:05:00Z', { sendWa })
    assert.equal(s.chase?.failed, 1)
    assert.equal(waCalls.length, 4)
    const last = (await chaseRows()).at(-1)!
    assert.equal(last.status, 'failed')
    assert.match(last.error ?? '', /24 h window/)
    assert.match(last.message, /#27823/, 'the text is kept to send by hand')
    assert.equal(await chaseNotes('Flexship chase NOT sent (1 order)'), 2)
    for (const t of ['2027-01-06T09:30:00Z', '2027-01-06T10:00:00Z']) await run('sync', t, { sendWa })
    assert.equal(waCalls.length, 4, 'not retried')
    const v = await loadChaseView(db, new Date('2027-01-06T10:00:00Z'))
    assert.ok(v.drafts.some((d) => d.status === 'failed' && d.message.includes('#27823')), 'shown with Copy / Open in WhatsApp')
    // Back to the defaults for anything after.
    waAnswer = { ok: true, waMessageId: 'wamid.test' }
    await db.from('settings').upsert([{ key: 'order_chase_send', value: 'false' }, { key: 'order_chase_enabled', value: 'false' }], { onConflict: 'key' })
  })

  await step('chase: a draft listing an order since fulfilled in Shopify (sent by hand) is superseded; the next one goes without it', async () => {
    await db.from('settings').upsert([{ key: 'order_chase_enabled', value: 'true' }, { key: 'order_chase_send', value: 'false' }], { onConflict: 'key' })
    shopifyOrders.push(paidAt(27832, '2027-01-06T02:00:00Z'), paidAt(27833, '2027-01-06T02:00:00Z')) // due Thu 10:00 MYT
    const s1 = await run('sync', '2027-01-07T02:05:00Z', { sendWa }) // Thu 10:05 MYT
    assert.ok((s1.chase?.chased ?? 0) >= 2)
    const draft = (await chaseRows()).at(-1)!
    assert.equal(draft.status, 'draft')
    assert.ok(draft.order_names.includes('#27832') && draft.order_names.includes('#27833'), draft.order_names.join())
    // Office sends #27832 by hand: Shopify fulfilled, no tracking number.
    const i = shopifyOrders.findIndex((n) => n.name === '#27832')
    shopifyOrders[i] = { ...shopifyOrders[i], updatedAt: '2027-01-07T03:00:00Z', displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ createdAt: '2027-01-07T03:00:00Z', status: 'SUCCESS', trackingInfo: [] }] }
    const s2 = await run('sync', '2027-01-07T03:30:00Z', { sendWa }) // 11:30 MYT
    assert.equal(s2.chase?.superseded, 1)
    assert.equal((await orderBy('#27832')).stage, 'done')
    assert.equal(await loadFlexshipCard(db, '#27832', { fetchShipTo: fakeShipTo }), null, 'no Message Flexship card once sent by hand / done')
    const c33 = await loadFlexshipCard(db, '#27833', { fetchShipTo: fakeShipTo })
    assert.ok(c33, 'still shown for the order still stuck')
    // The superseded draft never counts; the new message at 11:30 does.
    assert.equal(c33!.chaseLine, 'Already chased 1 time, last 7 Jan, 11:30am')
    const { data: old } = await db.from('order_flexship_chases').select('status, error').eq('id', draft.id).single()
    assert.equal((old as { status: string }).status, 'draft', 'status kept (the table allows draft/sent/failed only)')
    assert.match((old as { error: string }).error, /^Superseded: #27832 fulfilled in Shopify/)
    const next = (await chaseRows()).at(-1)!
    assert.notEqual(next.id, draft.id, 'a new message')
    assert.equal(next.kind, 'chase')
    assert.ok(next.order_names.includes('#27833'), next.order_names.join())
    assert.ok(!next.order_names.includes('#27832') && !next.message.includes('#27832'), 'without the hand-sent order')
    assert.deepEqual([...next.order_names].sort(), draft.order_names.filter((n) => n !== '#27832').sort(), 'the rest of the superseded message, nothing else')
    const v = await loadChaseView(db, new Date('2027-01-07T03:30:00Z'))
    const vOld = v.drafts.find((d) => d.id === draft.id)!
    assert.equal(vOld.superseded, true)
    assert.equal(vOld.followUpDueAt, null)
    assert.equal(v.drafts.find((d) => d.id === next.id)!.superseded, false)
    assert.ok(!v.groups.flatMap((g) => g.orders).some((o) => o.orderName === '#27832'))
    // Next sync: nothing new, nothing superseded again.
    const s3 = await run('sync', '2027-01-07T04:00:00Z', { sendWa })
    assert.equal(s3.chase?.superseded, 0)
    assert.equal(s3.chase?.chased, 0)
    assert.equal(s3.chase?.reminded, 0)
    assert.equal(waCalls.length, 4, 'test mode: nothing sent')
    await db.from('settings').upsert([{ key: 'order_chase_send', value: 'false' }, { key: 'order_chase_enabled', value: 'false' }], { onConflict: 'key' })
  })

  await step('order_flexship_chases: service role only (RLS)', async () => {
    const { data, error } = await anon.from('order_flexship_chases').select('id')
    assert.ok(error || (data ?? []).length === 0, 'anon reads nothing')
    const { error: insErr } = await anon.from('order_flexship_chases').insert({ kind: 'chase', status: 'draft', sent_to: 'x', message: 'x', order_names: [] })
    assert.ok(insErr, 'anon cannot write')
  })

  await step('Flexship session kept between runs: hr_secrets round trip, service role only, never in a run summary', async () => {
    const store = dbSessionStore(db)
    await store.save(null)
    assert.equal(await store.load(), null)
    await store.save([['FLEXSID', 'sess-local-7731'], ['lang', 'en']])
    const got = await store.load()
    assert.deepEqual(got?.cookies, [['FLEXSID', 'sess-local-7731'], ['lang', 'en']])
    assert.ok(got?.savedAt)
    const { data, error } = await anon.from('hr_secrets').select('key, value').eq('key', FLEXSHIP_SESSION_KEY)
    assert.ok(error || (data ?? []).length === 0, 'anon reads nothing')
    const { error: insErr } = await anon.from('hr_secrets').upsert({ key: FLEXSHIP_SESSION_KEY, value: '{}' })
    assert.ok(insErr, 'anon cannot write')
    const { data: runs } = await db.from('order_tracker_runs').select('summary').limit(500)
    assert.ok(!JSON.stringify(runs ?? []).includes('sess-local-7731'), 'cookie never in a run summary')
    await store.save(null)
    assert.equal(await store.load(), null, 'forgotten')
  })

  await step('run summary: region and total Flexship ms; the lock covers the whole 300 s budget', async () => {
    const prev = process.env.VERCEL_REGION
    process.env.VERCEL_REGION = 'sin1'
    try {
      const s = await runOrderTracker('refresh', { db, fetchShopifyPage: null, flexship: null, fetchShopifySkus: null, budgetMs: 300_000 })
      assert.equal(s.region, 'sin1')
      const { data: row } = await db.from('order_tracker_runs').select('summary').eq('id', s.runId!).single()
      assert.equal((row as { summary: { region: string } }).summary.region, 'sin1')
      // A run started 4 min ago and not finished still holds the lock at a 300 s budget.
      const started = new Date(Date.now() - 240_000).toISOString()
      const { data: open } = await db.from('order_tracker_runs').insert({ kind: 'sync', started_at: started }).select('id').single()
      const blocked = await runOrderTracker('refresh', { db, fetchShopifyPage: null, flexship: null, fetchShopifySkus: null, budgetMs: 300_000 })
      assert.equal(blocked.skipped, 'already_running')
      await db.from('order_tracker_runs').update({ finished_at: new Date().toISOString() }).eq('id', (open as { id: string }).id)
    } finally {
      if (prev === undefined) delete process.env.VERCEL_REGION
      else process.env.VERCEL_REGION = prev
    }
  })


  // ── TikTok Shop / Shopee orders (28 Dec 2026) ──────────────────────────────────────────────
  await step('marketplace constraints: web needs a Shopify id, TikTok/Shopee need a marketplace id, unique per channel; event sources', async () => {
    const base = { placed_at: PAID, paid_at: PAID, is_test: true }
    const web = await db.from('order_tracking').insert({ ...base, channel: 'web', order_name: '#DBX1', shopify_order_id: null })
    assert.ok(web.error, 'a web row without a Shopify id is refused')
    const tt = await db.from('order_tracking').insert({ ...base, channel: 'tiktok', order_name: 'TikTok DBX2', shopify_order_id: null, marketplace_order_id: null })
    assert.ok(tt.error, 'a TikTok row without a marketplace id is refused')
    const sp = await db.from('order_tracking').insert({ ...base, channel: 'shopee', order_name: 'Shopee DBX3', shopify_order_id: null, marketplace_order_id: null })
    assert.ok(sp.error, 'a Shopee row without a marketplace id is refused')
    const ok1 = await db.from('order_tracking').insert({ ...base, channel: 'tiktok', order_name: 'TikTok DBX4', shopify_order_id: null, marketplace_order_id: 'DBX4' }).select('id').single()
    assert.equal(ok1.error, null)
    const dup = await db.from('order_tracking').insert({ ...base, channel: 'tiktok', order_name: 'TikTok DBX4b', shopify_order_id: null, marketplace_order_id: 'DBX4' })
    assert.ok(dup.error, 'the same TikTok order id twice is refused')
    const other = await db.from('order_tracking').insert({ ...base, channel: 'shopee', order_name: 'Shopee DBX4', shopify_order_id: null, marketplace_order_id: 'DBX4' }).select('id').single()
    assert.equal(other.error, null, 'the same id on another channel is allowed')
    const id = (ok1.data as { id: string }).id
    for (const src of ['tiktok', 'shopee']) {
      const e = await db.from('order_tracking_events').insert({ order_tracking_id: id, at: PAID, source: src, kind: 'placed' })
      assert.equal(e.error, null, `${src} event source allowed`)
    }
    const bad = await db.from('order_tracking_events').insert({ order_tracking_id: id, at: PAID, source: 'lazada', kind: 'placed' })
    assert.ok(bad.error, 'unknown event source refused')
    const mc = await db.from('cases').insert({ order_tracking_id: id, order_name: 'TikTok DBX4', type: 'missed_ship_by', summary: 'x', case_no: 'C-DBX4' }).select('id').single()
    assert.equal(mc.error, null, 'missed_ship_by is a case type')
    await db.from('cases').delete().eq('id', (mc.data as { id: string }).id)
    await db.from('order_tracking').delete().in('id', [id, (other.data as { id: string }).id])
    // Web rows already in the table still have their Shopify id.
    const { count: webNoId } = await db.from('order_tracking').select('id', { count: 'exact', head: true }).eq('channel', 'web').is('shopify_order_id', null)
    assert.equal(webNoId, 0)
  })

  const fakeMarket = (channel: MarketChannel) => {
    const orders = new Map<string, MarketOrder>()
    const track: Record<string, MarketTrackingEvent[]> = {}
    const calls: string[] = []
    const r: MarketReader = {
      channel,
      async list(field, from, to) {
        calls.push(field)
        const key = (o: MarketOrder) => (field === 'create' ? Date.parse(o.placedAt) / 1000 : o.updatedAt)
        return { orders: [...orders.values()].filter((o) => key(o) >= from && key(o) < to), next: null }
      },
      async get(ids) { calls.push('get'); return ids.map((i) => orders.get(i)).filter((o): o is MarketOrder => !!o) },
      async tracking(id) { calls.push(`tracking:${id}`); return track[id] ?? [] },
    }
    return { r, orders, track, calls }
  }
  const u = (iso: string) => Math.floor(Date.parse(iso) / 1000)
  const mo = (channel: MarketChannel, id: string, over: Partial<MarketOrder> = {}): MarketOrder => ({
    channel, id, status: 'AWAITING_SHIPMENT', placedAt: '2026-12-15T01:00:00Z', paidAt: '2026-12-15T01:02:00Z', updatedAt: u('2026-12-15T01:03:00Z'),
    shipByAt: null, buyerName: 'A***n', state: 'Selangor', items: [{ sku: 'H6', qty: 2 }], trackingNo: null, courier: null,
    paid: true, cancelled: false, shipped: false, delivered: false, ...over,
  })
  const TT_FOUND = '576461413000000001'
  const TT_DELIV = '576461413000000004'
  const SP_REFUSED = '251224MOCK0001'
  const tt = fakeMarket('tiktok')
  const sp = fakeMarket('shopee')

  await step('marketplace sync: 30-day backfill once (checkpoint), paid only, found in Flexship by marketplace id, refused via the error log, platform tracking → delivered', async () => {
    await db.from('hr_secrets').delete().in('key', [marketCursorKey('tiktok'), marketCursorKey('shopee')])
    await db.from('order_tracking').delete().in('channel', ['tiktok', 'shopee'])
    tt.orders.set(TT_FOUND, mo('tiktok', TT_FOUND, { shipByAt: '2026-12-15T04:00:00Z', items: [{ sku: 'H6', qty: 2 }, { sku: 'KB-8B', qty: 1 }] }))
    tt.orders.set('576461413000000002', mo('tiktok', '576461413000000002', { status: 'UNPAID', paid: false, paidAt: null }))
    tt.orders.set('576461413000000003', mo('tiktok', '576461413000000003', { status: 'CANCELLED', paid: false, cancelled: true }))
    tt.orders.set('576461413000000009', mo('tiktok', '576461413000000009', { placedAt: '2026-11-01T01:00:00Z', updatedAt: u('2026-11-01T01:00:00Z') })) // older than 30 days
    tt.orders.set(TT_DELIV, mo('tiktok', TT_DELIV, { status: 'DELIVERED', shipped: true, delivered: true, trackingNo: '576000111444', placedAt: '2026-12-13T01:00:00Z', paidAt: '2026-12-13T01:01:00Z', updatedAt: u('2026-12-16T05:00:00Z') }))
    tt.track[TT_DELIV] = [
      { at: '2026-12-14T06:00:00.000Z', description: 'Parcel has been picked up by courier', status: null },
      { at: '2026-12-15T01:00:00.000Z', description: 'Departed from sorting hub', status: null },
      { at: '2026-12-16T05:00:00.000Z', description: 'Package delivered', status: null },
    ]
    sp.orders.set(SP_REFUSED, mo('shopee', SP_REFUSED, { status: 'READY_TO_SHIP', items: [{ sku: 'GX-NOPE', qty: 1 }], buyerName: 'b****', state: 'Sabah' }))
    marketRows[TT_FOUND] = { deliveryOrderId: 'DO-TT-0001', status: 'Pending', statusText: 'Pending' }
    errorLog[SP_REFUSED] = [['GX-NOPE', NOT_FOUND, 'Fail']]
    marketSearched.length = 0
    errorLogAsked.length = 0

    const r = await run('sync', '2026-12-16T09:00:00Z', { tiktok: tt.r, shopee: sp.r, fetchShopifyPage: null })
    assert.equal(r.skipped, undefined)
    const sum = { tiktok: r.tiktok!, shopee: r.shopee! }
    assert.equal(sum.tiktok.error, undefined)
    assert.equal(sum.shopee.error, undefined)
    assert.equal(sum.tiktok.tracked, 2, 'paid TikTok orders: found + delivered')
    assert.equal(sum.tiktok.skipped.unpaid, 1)
    assert.equal(sum.tiktok.skipped.cancelled, 1)
    assert.equal(sum.tiktok.backfill, false, 'backfill finished in one run')
    assert.equal(sum.shopee.tracked, 1)
    assert.deepEqual(tt.calls.filter((c) => c === 'create').length, 2, '30 days in two 15-day windows')
    const { data: cp } = await db.from('hr_secrets').select('value').eq('key', marketCursorKey('tiktok')).single()
    assert.equal(JSON.parse((cp as { value: string }).value).phase, 'update', 'checkpoint saved: backfill done')

    const { data: rows } = await db.from('order_tracking').select('*').in('channel', ['tiktok', 'shopee']).order('order_name')
    const names = ((rows ?? []) as { order_name: string }[]).map((x) => x.order_name)
    assert.deepEqual(names, [`Shopee ${SP_REFUSED}`, `TikTok ${TT_FOUND}`, `TikTok ${TT_DELIV}`])
    for (const x of (rows ?? []) as { shopify_order_id: string | null; email: string | null; phone: string | null; ship_address?: unknown }[]) {
      assert.equal(x.shopify_order_id, null)
      assert.equal(x.email, null, 'no email kept')
      assert.equal(x.phone, null, 'no phone kept')
    }
    // Found in Flexship by marketplace order id (not by "#…").
    assert.ok(marketSearched.includes(TT_FOUND))
    assert.ok(!searched.includes(TT_FOUND) && !searched.includes(`TikTok ${TT_FOUND}`))
    const found = await rowBy(`TikTok ${TT_FOUND}`)
    assert.equal(found.flexship_status, 'Pending')
    assert.equal(found.stage, 'in_flexship')
    assert.equal(found.ship_by_at && new Date(found.ship_by_at).toISOString(), '2026-12-15T04:00:00.000Z')
    const types = await openCaseTypes(`TikTok ${TT_FOUND}`)
    assert.ok(types.includes('missed_ship_by'), `missed ship-by case open (got ${types.join(', ')})`)
    const { data: mc } = await db.from('cases').select('summary').eq('order_name', `TikTok ${TT_FOUND}`).eq('type', 'missed_ship_by').eq('status', 'open')
    assert.match((mc as { summary: string }[])[0].summary, /^Missed TikTok ship-by 15 Dec, 12pm/)
    // Shopee refused for a SKU: read from the error log by marketplace order id.
    assert.ok(errorLogAsked.includes(SP_REFUSED))
    const refused = await rowBy(`Shopee ${SP_REFUSED}`)
    assert.equal(refused.stage, 'refused')
    assert.equal(refused.region, 'east')
    const { data: rc } = await db.from('cases').select('summary').eq('order_name', `Shopee ${SP_REFUSED}`).eq('type', 'refused_by_flexship').eq('status', 'open')
    assert.equal((rc ?? []).length, 1)
    assert.match((rc as { summary: string }[])[0].summary, / · Shopee SKUs: GX-NOPE ×1 · /)
    // Delivered via TikTok's own tracking (no J&T page read for it).
    const deliv = await rowBy(`TikTok ${TT_DELIV}`)
    assert.ok(['delivered', 'check_in_due', 'done'].includes(deliv.stage), deliv.stage)
    assert.equal(new Date(deliv.delivered_at!).toISOString(), '2026-12-16T05:00:00.000Z')
    assert.equal(deliv.tracking_no, '576000111444')
    const { data: ev } = await db.from('order_tracking_events').select('source, kind').eq('order_tracking_id', deliv.id)
    const kinds = ((ev ?? []) as { source: string; kind: string }[]).filter((e) => e.source === 'tiktok').map((e) => e.kind)
    for (const k of ['placed', 'paid', 'label', 'picked_up', 'delivered']) assert.ok(kinds.includes(k), `tiktok event ${k}`)
    assert.ok(!((ev ?? []) as { source: string; kind: string }[]).some((e) => e.source === 'courier' && e.kind !== 'label'), 'no courier page scans for it')
    // Needs action covers all channels, with the channel on each item.
    const open = await loadOpenCases(db, new Date('2026-12-16T09:00:00Z'), await loadTargets(db))
    const byCh = openByChannel(open)
    assert.ok(byCh.tiktok >= 2 && byCh.shopee >= 1, JSON.stringify(byCh))
    const ms = open.find((i) => i.case.order_name === `TikTok ${TT_FOUND}` && i.case.type === 'missed_ship_by')!
    assert.equal(ms.channel, 'tiktok')
    // Order status by the bare marketplace id, and by "TikTok <id>".
    const st = await getOrderStatus({ orderName: TT_FOUND }, { db, now: new Date('2026-12-16T09:00:00Z') })
    assert.equal(st.orders[0]?.order_name, `TikTok ${TT_FOUND}`)
    const st2 = await getOrderStatus({ orderName: `tiktok ${TT_FOUND}` }, { db, now: new Date('2026-12-16T09:00:00Z') })
    assert.equal(st2.orders[0]?.order_name, `TikTok ${TT_FOUND}`)
  })

  await step('marketplace sync: re-run is incremental (update time), never duplicates; a later cancel ends the order and its cases', async () => {
    const before = await count('order_tracking_events')
    tt.calls.length = 0
    await run('sync', '2026-12-16T09:30:00Z', { tiktok: tt.r, shopee: sp.r, fetchShopifyPage: null })
    assert.ok(!tt.calls.includes('create'), 'no second backfill')
    assert.ok(tt.calls.includes('update'))
    const { count: n } = await db.from('order_tracking').select('id', { count: 'exact', head: true }).in('channel', ['tiktok', 'shopee'])
    assert.equal(n, 3)
    assert.ok((await count('order_tracking_events')) - before <= 2, 'no duplicate events')
    tt.orders.set(TT_FOUND, { ...tt.orders.get(TT_FOUND)!, status: 'CANCELLED', cancelled: true, paid: false, updatedAt: u('2026-12-16T09:40:00Z') })
    await run('sync', '2026-12-16T10:00:00Z', { tiktok: tt.r, shopee: sp.r, fetchShopifyPage: null })
    const c = await rowBy(`TikTok ${TT_FOUND}`)
    assert.equal(c.stage, 'cancelled')
    assert.deepEqual(await openCaseTypes(`TikTok ${TT_FOUND}`), [])
  })

  // ── 28 Dec 2026 fix: the backfill flood ────────────────────────────────────────────────────
  const LIVE = (n: number) => `5764614139${String(n).padStart(8, '0')}`
  const LIVE_NOW = '2026-12-28T04:07:00Z'
  const liveNotes = async () => {
    const { count: c } = await db.from('notifications').select('id', { count: 'exact', head: true }).like('title', '%TikTok 5764614139%')
    return c ?? 0
  }
  const clearTikTok = async () => {
    const { data: ids } = await db.from('order_tracking').select('id').eq('channel', 'tiktok')
    const list = ((ids ?? []) as { id: string }[]).map((x) => x.id)
    if (list.length) {
      const { data: cs } = await db.from('cases').select('id').in('order_tracking_id', list)
      const cids = ((cs ?? []) as { id: string }[]).map((x) => x.id)
      if (cids.length) { await db.from('case_events').delete().in('case_id', cids); await db.from('cases').delete().in('id', cids) }
      await db.from('order_tracking').delete().in('id', list)
    }
  }

  await step('live shape (28 Dec 11:37): 30 month-old TikTok orders at label + 60 open missed_ship_by/late_delivery cases → delivered/done, all 60 auto_resolved, no new case, alert or chase', async () => {
    await clearTikTok()
    await db.from('hr_secrets').upsert({ key: marketCursorKey('tiktok'), value: JSON.stringify({ phase: 'update', from: u('2026-12-28T03:37:00Z'), cursor: null }), updated_at: LIVE_NOW }, { onConflict: 'key' })
    const live = fakeMarket('tiktok')
    const caseIds: string[] = []
    for (let n = 1; n <= 30; n++) {
      const id = LIVE(n)
      const placed = `2026-11-${String(28 + (n % 3)).padStart(2, '0')}T03:00:00Z`
      const { data: row, error } = await db.from('order_tracking').insert({
        channel: 'tiktok', marketplace_order_id: id, order_name: `TikTok ${id}`, shopify_order_id: null, placed_at: placed, paid_at: placed,
        stage: 'label', tracking_no: `57600${String(n).padStart(7, '0')}`, label_at: '2026-11-30T02:00:00Z', courier: 'J&T Express',
        ship_by_at: '2026-11-30T03:00:00Z', flexship_status: 'Stock Out', flexship_read_at: '2026-12-28T03:37:00Z', region: 'peninsula', ship_state: 'Selangor', is_test: false,
      }).select('id').single()
      assert.equal(error, null, error?.message)
      const oid = (row as { id: string }).id
      // The J&T page was read with no scans (that is what let the old rules open late_delivery).
      await db.from('order_tracking_events').insert({ order_tracking_id: oid, at: '2026-12-28T03:37:00Z', source: 'courier', kind: 'label', raw_label: COURIER_READ_MARKER })
      for (const [k, type] of [[0, 'missed_ship_by'], [1, 'late_delivery']] as const) {
        const { data: c, error: ce } = await db.from('cases').insert({
          case_no: `C-${8000 + n * 2 + k}`, order_tracking_id: oid, order_name: `TikTok ${id}`, channel: 'tiktok', type, status: 'open', source: 'tracker',
          summary: type === 'missed_ship_by' ? 'Missed TikTok ship-by 30 Nov, 11am: label made, not picked up' : 'Not delivered; due by 2 Dec (Peninsula)', opened_at: '2026-12-28T03:37:00Z', updated_at: '2026-12-28T03:37:00Z',
        }).select('id').single()
        assert.equal(ce, null, ce?.message)
        caseIds.push((c as { id: string }).id)
      }
      marketRows[id] = { deliveryOrderId: `DO-LIVE-${n}`, status: 'Stock Out', statusText: 'Stock Out' }
      // TikTok says delivered (29) / completed; order 30 is not returned by TikTok this run.
      if (n < 30) live.orders.set(id, mo('tiktok', id, { status: n % 2 ? 'DELIVERED' : 'COMPLETED', shipped: true, delivered: true, trackingNo: `57600${String(n).padStart(7, '0')}`, placedAt: placed, paidAt: placed, updatedAt: u('2026-12-01T08:00:00Z') }))
    }
    assert.equal(caseIds.length, 60)
    const notesBefore = await liveNotes()
    const r = await run('sync', LIVE_NOW, { tiktok: live.r, shopee: null, fetchShopifyPage: null })
    assert.equal(r.tiktok?.error, undefined)
    assert.equal(r.tiktok?.statusReads, 29, 'status of every open order asked; 29 returned')
    // Stage from TikTok's status: delivered (1 Dec) → done (check-in off / older than the window).
    for (let n = 1; n < 30; n++) {
      const o = await rowBy(`TikTok ${LIVE(n)}`)
      assert.equal(o.stage, 'done', `${n}: ${o.stage}`)
      assert.equal(new Date(o.delivered_at!).toISOString(), '2026-12-01T08:00:00.000Z')
    }
    // Not read on TikTok: still at label, but its cases no longer qualify either (no platform read).
    assert.equal((await rowBy(`TikTok ${LIVE(30)}`)).stage, 'label')
    const { data: after } = await db.from('cases').select('status, resolved_by').in('id', caseIds)
    const st = ((after ?? []) as { status: string; resolved_by: string | null }[])
    assert.equal(st.filter((c) => c.status === 'auto_resolved' && c.resolved_by === 'system').length, 60, JSON.stringify(st.filter((c) => c.status !== 'auto_resolved').length))
    const { count: ev } = await db.from('case_events').select('id', { count: 'exact', head: true }).in('case_id', caseIds).eq('kind', 'auto_resolved')
    assert.equal(ev, 60)
    const { data: opened } = await db.from('cases').select('type').like('order_name', 'TikTok 5764614139%').in('status', ['open', 'acknowledged'])
    assert.deepEqual(opened, [], 'no new case on them')
    assert.equal(await liveNotes(), notesBefore, 'no new alert')
    const chase = await loadChaseData(db)
    assert.ok(!chase.items.some((i) => i.orderName.startsWith('TikTok 5764614139')), 'never in a Flexship chase')
    // A second run: still nothing (no flip-flop).
    await run('sync', '2026-12-28T04:37:00Z', { tiktok: live.r, shopee: null, fetchShopifyPage: null })
    const { data: again } = await db.from('cases').select('id').like('order_name', 'TikTok 5764614139%').in('status', ['open', 'acknowledged'])
    assert.deepEqual(again, [])
    assert.equal(await liveNotes(), notesBefore)
  })

  await step('quiet backfill + run budget: open orders read before backfill pages (trackingReads > 0 while out of time); no case/alert/chase until the backfill ends, then only for orders still open', async () => {
    await clearTikTok()
    await db.from('hr_secrets').delete().eq('key', marketCursorKey('tiktok'))
    const A = LIVE(101) // to ship, ship-by passed, no label
    const B = LIVE(102) // label made (TikTok tracking no), awaiting collection
    const q = fakeMarket('tiktok')
    q.orders.set(A, mo('tiktok', A, { placedAt: '2026-12-20T01:00:00Z', paidAt: '2026-12-20T01:01:00Z', updatedAt: u('2026-12-20T01:02:00Z'), shipByAt: '2026-12-21T04:00:00Z' }))
    q.orders.set(B, mo('tiktok', B, { status: 'AWAITING_COLLECTION', trackingNo: '576000999102', placedAt: '2026-12-20T02:00:00Z', paidAt: '2026-12-20T02:01:00Z', updatedAt: u('2026-12-20T02:02:00Z'), shipByAt: '2026-12-21T04:00:00Z' }))
    marketRows[A] = { status: 'Pending', statusText: 'Pending' }
    marketRows[B] = { status: 'Pending', statusText: 'Pending' }
    // A long backfill: every page is slow and there is always a next page.
    let slow = true
    const reader: MarketReader = {
      ...q.r,
      async list(field, from, to, cursor) {
        if (!slow) return q.r.list(field, from, to, cursor)
        await new Promise((res) => setTimeout(res, 250))
        q.calls.push(field)
        return { orders: [...q.orders.values()], next: 'more' }
      },
    }
    const notesBefore = await liveNotes()
    const r1 = await run('sync', '2026-12-28T05:00:00Z', { tiktok: reader, shopee: null, fetchShopifyPage: null })
    assert.equal(r1.tiktok?.backfill, true)
    assert.equal(r1.tiktok?.outOfTime, true)
    assert.equal(r1.tiktok?.tracked && r1.tiktok.tracked > 0, true)
    const r2 = await run('sync', '2026-12-28T05:30:00Z', { tiktok: reader, shopee: null, fetchShopifyPage: null })
    assert.equal(r2.tiktok?.backfill, true, 'still backfilling')
    assert.equal(r2.tiktok?.outOfTime, true, 'pages ran out of time again')
    assert.ok((r2.tiktok?.trackingReads ?? 0) >= 1, `tracking read before more pages (got ${r2.tiktok?.trackingReads})`)
    assert.ok((r2.tiktok?.statusReads ?? 0) >= 2, `status reads ${r2.tiktok?.statusReads}`)
    assert.ok(q.calls.includes(`tracking:${B}`))
    const { data: mk } = await db.from('order_tracking_events').select('id').eq('order_tracking_id', (await rowBy(`TikTok ${A}`)).id).eq('raw_label', PLATFORM_READ_MARKER)
    assert.equal((mk ?? []).length, 1, 'A: platform status read (no tracking number yet), marked once')
    // Quiet: A would be a missed ship-by, but its channel is backfilling.
    assert.deepEqual(await openCaseTypes(`TikTok ${A}`), [])
    assert.deepEqual(await openCaseTypes(`TikTok ${B}`), [])
    assert.ok((r2.recompute.quietBackfill ?? 0) >= 1, JSON.stringify(r2.recompute))
    assert.equal(await liveNotes(), notesBefore, 'no alert while backfilling')
    assert.ok(!(await loadChaseData(db)).items.some((i) => i.orderName === `TikTok ${A}` || i.orderName === `TikTok ${B}`), 'no chase while backfilling')
    // The backfill ends; B was delivered meanwhile → only A (still open) gets its case.
    slow = false
    q.orders.set(B, { ...q.orders.get(B)!, status: 'DELIVERED', shipped: true, delivered: true, updatedAt: u('2026-12-27T08:00:00Z') })
    const r3 = await run('sync', '2026-12-28T06:00:00Z', { tiktok: reader, shopee: null, fetchShopifyPage: null })
    assert.equal(r3.tiktok?.backfill, false, 'backfill finished')
    assert.ok((await openCaseTypes(`TikTok ${A}`)).includes('missed_ship_by'), (await openCaseTypes(`TikTok ${A}`)).join(','))
    assert.equal((await rowBy(`TikTok ${B}`)).stage, 'done')
    assert.deepEqual(await openCaseTypes(`TikTok ${B}`), [])
    assert.ok((await liveNotes()) > notesBefore, 'the missed ship-by alert now')
    await clearTikTok()
  })

  await step('Shopee live shape (28 Dec): 93 orders at label with an SPX tracking no, Shopee says COMPLETED / TO_CONFIRM_RECEIVE / SHIPPED → delivered/done and picked up; the status read is applied even when the read itself is slow', async () => {
    const clearShopee = async () => {
      const { data: ids } = await db.from('order_tracking').select('id').eq('channel', 'shopee')
      const list = ((ids ?? []) as { id: string }[]).map((x) => x.id)
      if (list.length) {
        const { data: cs } = await db.from('cases').select('id').in('order_tracking_id', list)
        const cids = ((cs ?? []) as { id: string }[]).map((x) => x.id)
        if (cids.length) { await db.from('case_events').delete().in('case_id', cids); await db.from('cases').delete().in('id', cids) }
        await db.from('order_tracking').delete().in('id', list)
      }
    }
    await clearShopee()
    await db.from('hr_secrets').upsert({ key: marketCursorKey('shopee'), value: JSON.stringify({ phase: 'update', from: u('2026-12-28T04:37:00Z'), cursor: null }), updated_at: '2026-12-28T04:37:00Z' }, { onConflict: 'key' })
    const SN = (n: number) => `261211JQ${String(n).padStart(6, '0')}`
    const statusOf = (n: number) => (n <= 89 ? 'COMPLETED' : n <= 91 ? 'TO_CONFIRM_RECEIVE' : 'SHIPPED')
    const DONE_AT = u('2026-12-13T10:41:17Z')
    for (let n = 1; n <= 93; n++) {
      const placed = `2026-12-${String(10 + (n % 4)).padStart(2, '0')}T23:06:29Z`
      const { error } = await db.from('order_tracking').insert({
        channel: 'shopee', marketplace_order_id: SN(n), order_name: `Shopee ${SN(n)}`, shopify_order_id: null, placed_at: placed, paid_at: placed,
        stage: 'label', tracking_no: `SPXMY0628824${String(n).padStart(4, '0')}C`, label_at: '2026-12-28T04:07:00.671Z', courier: 'SPX Express (West Malaysia)',
        ship_by_at: '2026-12-15T04:00:00Z', flexship_status: null, region: 'peninsula', ship_state: 'Selangor', is_test: false, updated_at: '2026-12-28T04:08:51.691Z',
      })
      assert.equal(error, null, error?.message)
      marketRows[SN(n)] = { deliveryOrderId: `DO-SP-${n}`, status: 'Stock Out', statusText: 'Stock Out' }
    }
    // A fake Shopee API behind the real reader: get_order_detail as Shopee returns it (order_status
    // and update_time are default fields); get_tracking_number takes ~45 ms a call, as live.
    const calls: string[] = []
    const client = {
      async shopGet(path: string, params: Record<string, string | number> = {}) {
        calls.push(path)
        if (path === SP_PATHS.orderList) return { response: { order_list: [], more: false } }
        if (path === SP_PATHS.orderDetail) {
          const sns = String(params.order_sn_list).split(',')
          return { response: { order_list: sns.map((sn) => {
            const n = Number(sn.slice(8))
            return { order_sn: sn, order_status: statusOf(n), create_time: u('2026-12-10T23:06:29Z'), update_time: statusOf(n) === 'COMPLETED' ? DONE_AT : u('2026-12-27T02:00:00Z'), pay_time: u('2026-12-13T10:41:17Z'), ship_by_date: u('2026-12-15T04:00:00Z'), shipping_carrier: 'SPX Express (West Malaysia)', item_list: [{ model_sku: 'M4', model_quantity_purchased: 1 }], recipient_address: { name: 'a***', state: 'Selangor' } }
          }) } }
        }
        if (path === SP_PATHS.trackingNumber) {
          await new Promise((res) => setTimeout(res, 45))
          return { response: { tracking_number: `SPXMY0628824${String(params.order_sn).slice(-4)}C` } }
        }
        if (path === SP_PATHS.trackingInfo) return { response: { tracking_info: [] } }
        throw new Error(`not allowed: ${path}`)
      },
    } as unknown as ShopeeClient
    const r = await run('sync', '2026-12-28T05:07:00Z', { shopee: shopeeReader(client), tiktok: null, fetchShopifyPage: null })
    assert.equal(r.shopee?.error, undefined)
    assert.equal(r.shopee?.statusReads, 93)
    assert.equal(calls.filter((p) => p === SP_PATHS.trackingNumber).length, 0, 'tracking numbers we already hold are not read again')
    for (let n = 1; n <= 93; n++) {
      const o = await rowBy(`Shopee ${SN(n)}`)
      if (n <= 89) {
        assert.equal(o.delivered_at && new Date(o.delivered_at).toISOString(), '2026-12-13T10:41:17.000Z', `${SN(n)} delivered_at`)
        assert.equal(o.stage, 'done', `${SN(n)}: ${o.stage}`)
        assert.deepEqual(await openCaseTypes(`Shopee ${SN(n)}`), [])
      } else {
        assert.equal(o.delivered_at, null)
        assert.ok(o.picked_up_at, `${SN(n)} picked up`)
        assert.ok(['picked_up', 'in_transit'].includes(o.stage), `${SN(n)}: ${o.stage}`)
      }
    }
    // Still applied when the read itself outlasts the open-order share (as live: one call per order).
    await clearShopee()
    for (let n = 1; n <= 3; n++) {
      await db.from('order_tracking').insert({ channel: 'shopee', marketplace_order_id: SN(n), order_name: `Shopee ${SN(n)}`, shopify_order_id: null, placed_at: '2026-12-10T23:06:29Z', paid_at: '2026-12-10T23:06:29Z', stage: 'label', tracking_no: null, label_at: '2026-12-28T04:07:00Z', courier: 'SPX Express (West Malaysia)', is_test: false, region: 'peninsula', ship_state: 'Selangor' })
    }
    const slow: MarketReader = { ...shopeeReader(client), async get(ids, opts) { await new Promise((res) => setTimeout(res, 3500)); return shopeeReader(client).get(ids, opts) } }
    await run('sync', '2026-12-28T05:37:00Z', { shopee: slow, tiktok: null, fetchShopifyPage: null })
    for (let n = 1; n <= 3; n++) assert.equal((await rowBy(`Shopee ${SN(n)}`)).stage, 'done', 'applied although the read took longer than the share')
    await clearShopee()
    await db.from('hr_secrets').delete().eq('key', marketCursorKey('shopee'))
  })

  await step('marketplace: checkpoints and orders are service-role only (anon reads nothing)', async () => {
    const { data, error } = await anon.from('hr_secrets').select('key').eq('key', marketCursorKey('tiktok'))
    assert.ok(error || (data ?? []).length === 0)
    const r = await anon.from('order_tracking').select('*').eq('channel', 'tiktok').limit(1)
    assert.ok(r.error)
    const { data: runs } = await db.from('order_tracker_runs').select('summary').order('started_at', { ascending: false }).limit(5)
    assert.ok(!JSON.stringify(runs ?? []).includes('A***n'), 'no buyer names in run summaries')
  })

  console.log(`order tracker database tests: ${passed} passed`)
}

main().catch((e) => { console.error(e); process.exit(1) })
