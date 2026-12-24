// Unit tests for the Shopee orders lookup (no database, no network: Shopee is a mocked fetch).
// Run: npx tsx scripts/test-shopee.ts
import assert from 'node:assert/strict'
import { signPublic, signShop } from '../lib/shopee/sign'
import { overrideUrl, shopeeConfig } from '../lib/shopee/env'
import { ShopeeClient, PATHS, REFRESH_MARGIN_MS, assertAllowed, authPartnerUrl, type FetchLike } from '../lib/shopee/client'
import { memoryShopeeStore, type ShopeeConn } from '../lib/shopee/store'
import { ShopeeError, shopeeErrorMessage, shopeeHttpStatus } from '../lib/shopee/errors'
import { MAX_STEP, TABS, clampStep, isMasked, looksLikeOrderSn, statusLabel, tabOf, windowFor, MASKED_NOTE } from '../lib/shopee/status'
import { decodeCursor, encodeCursor, listOrders, orderPage } from '../lib/shopee/orders'
import { customerLine, shopeeOrderStatus } from '../lib/shopee/lookup'

let passed = 0
const groups: string[] = []
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; groups.push(`PASS ${name}`); console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; groups.push(`FAIL ${name}`) }
}

const KEY = 'shpk_test_key_0123456789'
const cfg = shopeeConfig({ SHOPEE_PARTNER_ID: '1261005', SHOPEE_PARTNER_KEY: KEY, SHOPEE_ENV: 'test', SHOPEE_BASE_URL: 'https://shopee.mock' })
const NOW = 1_766_534_400_000 // 2025-12-24T00:00:00Z — any fixed time

function conn(over: Partial<ShopeeConn> = {}): ShopeeConn {
  return { shopId: 2001, accessToken: 'acc-1', refreshToken: 'ref-1', accessExpiresAt: NOW + 3 * 3600_000, refreshExpiresAt: NOW + 20 * 86_400_000, connectedAt: new Date(NOW - 86_400_000).toISOString(), env: 'test', shopName: 'Xocks Test', status: null, ...over }
}

/** A tiny fake Shopee: handlers by path; records every call (path + params). */
function fakeShopee(handlers: Record<string, (q: URLSearchParams, body: Record<string, unknown>) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>>) {
  const calls: { path: string; q: URLSearchParams; body: Record<string, unknown> }[] = []
  const f: FetchLike = async (url, init) => {
    const u = new URL(url)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ path: u.pathname, q: u.searchParams, body })
    const h = handlers[u.pathname]
    if (!h) return new Response(JSON.stringify({ error: 'error_not_found', message: 'no handler' }), { status: 404 })
    const r = await h(u.searchParams, body)
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  return { f, calls }
}

async function main() {
  await test('sign: known vectors (checked with openssl)', () => {
    // printf '%s' "1261005/api/v2/shop/auth_partner1700000000" | openssl dgst -sha256 -hmac "shpk_test_key_0123456789"
    assert.equal(signPublic(KEY, 1261005, '/api/v2/shop/auth_partner', 1700000000), 'b2f3e144230a4f1c0fe4c0d87dba1716847cac95e4d75e09fd1464dfc972828f')
    // printf '%s' "1261005/api/v2/shop/get_shop_info1700000000abc123token987654" | openssl dgst -sha256 -hmac …
    assert.equal(signShop(KEY, 1261005, '/api/v2/shop/get_shop_info', 1700000000, 'abc123token', 987654), '3f484b77551b9e5472c5216804ea906afae2f61da8feb5e79c7afc8dd9babea6')
  })

  await test('env: missing names only (never values), SHOPEE_ENV default test, base URLs', () => {
    const e = shopeeConfig({})
    assert.deepEqual(e.missing, ['SHOPEE_PARTNER_ID', 'SHOPEE_PARTNER_KEY'])
    assert.equal(e.env, 'test')
    const live = shopeeConfig({ SHOPEE_PARTNER_ID: '1', SHOPEE_PARTNER_KEY: 'k', SHOPEE_ENV: 'live' })
    assert.deepEqual(live.missing, [])
    assert.deepEqual(shopeeConfig({ SHOPEE_PARTNER_ID: '1', SHOPEE_PARTNER_KEY: 'k', SHOPEE_ENV: 'prod' }).missing, ['SHOPEE_ENV (must be test or live)'])
  })

  await test('hosts: test = Sandbox v2 + sandbox Seller Centre, live = partner.shopeemobile.com + seller.shopee.com.my', () => {
    const t = shopeeConfig({ SHOPEE_PARTNER_ID: '1261005', SHOPEE_PARTNER_KEY: 'k' })
    assert.equal(t.baseUrl, 'https://openplatform.sandbox.test-stable.shopee.sg')
    assert.equal(t.sellerUrl, 'https://seller.sandbox.test-stable.shopee.com.my')
    assert.equal(t.host, 'openplatform.sandbox.test-stable.shopee.sg')
    assert.notEqual(t.baseUrl, 'https://partner.test-stable.shopeemobile.com')
    const l = shopeeConfig({ SHOPEE_PARTNER_ID: '1', SHOPEE_PARTNER_KEY: 'k', SHOPEE_ENV: 'live' })
    assert.equal(l.baseUrl, 'https://partner.shopeemobile.com')
    assert.equal(l.sellerUrl, 'https://seller.shopee.com.my')
    assert.equal(l.host, 'partner.shopeemobile.com')
  })

  await test('overrides: used when https (trailing slash dropped); empty / not https / junk ignored', () => {
    const base = { SHOPEE_PARTNER_ID: '1', SHOPEE_PARTNER_KEY: 'k', SHOPEE_ENV: 'test' }
    const o = shopeeConfig({ ...base, SHOPEE_BASE_URL: 'https://other.shopee.example/', SHOPEE_SELLER_URL: ' https://seller.other.example// ' })
    assert.equal(o.baseUrl, 'https://other.shopee.example')
    assert.equal(o.host, 'other.shopee.example')
    assert.equal(o.sellerUrl, 'https://seller.other.example')
    for (const bad of ['', '   ', 'http://openplatform.sandbox.test-stable.shopee.sg', 'ftp://x.example', 'not a url', 'openplatform.sandbox.test-stable.shopee.sg']) {
      const c = shopeeConfig({ ...base, SHOPEE_BASE_URL: bad, SHOPEE_SELLER_URL: bad })
      assert.equal(c.baseUrl, 'https://openplatform.sandbox.test-stable.shopee.sg', `base kept for ${JSON.stringify(bad)}`)
      assert.equal(c.sellerUrl, 'https://seller.sandbox.test-stable.shopee.com.my', `seller kept for ${JSON.stringify(bad)}`)
    }
    const live = shopeeConfig({ ...base, SHOPEE_ENV: 'live', SHOPEE_BASE_URL: 'http://evil.example' })
    assert.equal(live.baseUrl, 'https://partner.shopeemobile.com')
    // Local E2E mock only: http on loopback.
    assert.equal(shopeeConfig({ ...base, SHOPEE_BASE_URL: 'http://127.0.0.1:8602' }).baseUrl, 'http://127.0.0.1:8602')
    assert.equal(overrideUrl('http://localhost:8602/'), 'http://localhost:8602')
    assert.equal(overrideUrl(undefined), null)
  })

  await test('connect link: auth_partner signed with partner_id + path + timestamp, redirect kept', () => {
    const u = new URL(authPartnerUrl(cfg, 'https://consignmentportal.vercel.app/api/shopee/callback?state=abc', NOW))
    assert.equal(u.pathname, PATHS.authPartner)
    assert.equal(u.searchParams.get('partner_id'), '1261005')
    const ts = Number(u.searchParams.get('timestamp'))
    assert.equal(ts, Math.floor(NOW / 1000))
    assert.equal(u.searchParams.get('sign'), signPublic(KEY, 1261005, PATHS.authPartner, ts))
    assert.equal(u.searchParams.get('redirect'), 'https://consignmentportal.vercel.app/api/shopee/callback?state=abc')
  })

  await test('read-only: only the 8 allowed paths can be called', () => {
    for (const p of Object.values(PATHS)) assertAllowed(p)
    for (const p of ['/api/v2/logistics/ship_order', '/api/v2/order/cancel_order', '/api/v2/product/update_stock', '/api/v2/returns/confirm', '/api/v2/sellerchat/send_message'])
      assert.throws(() => assertAllowed(p), /not allowed/)
  })

  await test('shop call: signed with partner_id + path + timestamp + access_token + shop_id', async () => {
    const { f, calls } = fakeShopee({ [PATHS.shopInfo]: () => ({ body: { error: '', shop_name: 'Xocks Test', region: 'MY' } }) })
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: f, now: () => NOW })
    const info = await c.shopInfo()
    assert.equal(info.shopName, 'Xocks Test')
    const q = calls[0].q
    assert.equal(q.get('access_token'), 'acc-1')
    assert.equal(q.get('shop_id'), '2001')
    assert.equal(q.get('sign'), signShop(KEY, 1261005, PATHS.shopInfo, Number(q.get('timestamp')), 'acc-1', 2001))
  })

  await test('refresh: token expiring within 10 min is refreshed first; both new tokens saved', async () => {
    const store = memoryShopeeStore(conn({ accessExpiresAt: NOW + REFRESH_MARGIN_MS - 1000 }))
    const { f, calls } = fakeShopee({
      [PATHS.refresh]: (_q, b) => { assert.equal(b.refresh_token, 'ref-1'); assert.equal(b.shop_id, 2001); assert.equal(b.partner_id, 1261005); return { body: { error: '', access_token: 'acc-2', refresh_token: 'ref-2', expire_in: 14400 } } },
      [PATHS.shopInfo]: (q) => ({ body: { error: '', shop_name: q.get('access_token') } }),
    })
    const c = new ShopeeClient({ cfg, store, fetch: f, now: () => NOW })
    assert.equal((await c.shopInfo()).shopName, 'acc-2')
    assert.deepEqual(calls.map((x) => x.path), [PATHS.refresh, PATHS.shopInfo])
    assert.equal(store.conn!.accessToken, 'acc-2')
    assert.equal(store.conn!.refreshToken, 'ref-2')
    assert.equal(store.conn!.accessExpiresAt, NOW + 14400_000)
    // A fresh token is not refreshed again.
    await c.shopInfo()
    assert.equal(calls.filter((x) => x.path === PATHS.refresh).length, 1)
  })

  await test('refresh: single-flight — 5 calls at once make ONE refresh', async () => {
    const store = memoryShopeeStore(conn({ shopId: 3003, accessExpiresAt: NOW + 60_000 }))
    let refreshes = 0
    const { f } = fakeShopee({
      [PATHS.refresh]: async () => { refreshes++; await new Promise((r) => setTimeout(r, 30)); return { body: { error: '', access_token: 'acc-sf', refresh_token: 'ref-sf', expire_in: 14400 } } },
      [PATHS.shopInfo]: (q) => ({ body: { error: '', shop_name: q.get('access_token') } }),
    })
    const c = new ShopeeClient({ cfg, store, fetch: f, now: () => NOW })
    const names = await Promise.all([1, 2, 3, 4, 5].map(() => c.shopInfo()))
    assert.equal(refreshes, 1)
    assert.ok(names.every((n) => n.shopName === 'acc-sf'))
  })

  await test('refresh fails → Disconnected, ONE alert, later calls do not call Shopee or alert again', async () => {
    const store = memoryShopeeStore(conn({ shopId: 4004, accessExpiresAt: NOW - 1000 }))
    let alerts = 0
    const { f, calls } = fakeShopee({ [PATHS.refresh]: () => ({ status: 403, body: { error: 'error_auth', message: 'Invalid refresh_token' } }) })
    const c = new ShopeeClient({ cfg, store, fetch: f, now: () => NOW, onDisconnected: async () => { alerts++ } })
    await assert.rejects(() => c.shopInfo(), (e: unknown) => e instanceof ShopeeError && e.kind === 'disconnected')
    await assert.rejects(() => c.shopInfo(), (e: unknown) => e instanceof ShopeeError && e.kind === 'disconnected')
    assert.equal(alerts, 1)
    assert.equal(calls.length, 1)
    assert.equal(store.conn!.status, 'disconnected')
  })

  await test('refresh token expired → Disconnected without calling Shopee', async () => {
    const store = memoryShopeeStore(conn({ shopId: 5005, accessExpiresAt: NOW - 1000, refreshExpiresAt: NOW - 1 }))
    let alerts = 0
    const { f, calls } = fakeShopee({})
    const c = new ShopeeClient({ cfg, store, fetch: f, now: () => NOW, onDisconnected: async () => { alerts++ } })
    await assert.rejects(() => c.shopInfo(), (e: unknown) => e instanceof ShopeeError && e.kind === 'disconnected')
    assert.equal(calls.length, 0)
    assert.equal(alerts, 1)
  })

  await test('refresh hit by a network error does NOT disconnect', async () => {
    const store = memoryShopeeStore(conn({ shopId: 6006, accessExpiresAt: NOW - 1000 }))
    const c = new ShopeeClient({ cfg, store, fetch: async () => { throw new TypeError('fetch failed') }, now: () => NOW })
    await assert.rejects(() => c.shopInfo(), (e: unknown) => e instanceof ShopeeError && e.kind === 'network')
    assert.equal(store.conn!.status, null)
  })

  await test('rate limit: waits and retries once; twice → busy ("Shopee is busy, try again in a minute")', async () => {
    let n = 0
    const waits: number[] = []
    const { f } = fakeShopee({ [PATHS.shopInfo]: () => (++n === 1 ? { status: 429, body: { error: 'error_too_many_request' } } : { body: { error: '', shop_name: 'ok' } }) })
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: f, now: () => NOW, sleep: async (ms) => { waits.push(ms) } })
    assert.equal((await c.shopInfo()).shopName, 'ok')
    assert.deepEqual(waits, [2000])
    const { f: f2 } = fakeShopee({ [PATHS.shopInfo]: () => ({ status: 429, body: { error: 'error_too_many_request' } }) })
    const c2 = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: f2, now: () => NOW, sleep: async () => {} })
    const err = await c2.shopInfo().catch((e) => e)
    assert.equal(err.kind, 'busy')
    assert.equal(shopeeErrorMessage(err).text, 'Shopee is busy, try again in a minute.')
  })

  await test('not connected / wrong env / missing env errors', async () => {
    const { f } = fakeShopee({})
    await assert.rejects(() => new ShopeeClient({ cfg, store: memoryShopeeStore(null), fetch: f }).shopInfo(), (e: unknown) => (e as ShopeeError).kind === 'not_connected')
    await assert.rejects(() => new ShopeeClient({ cfg, store: memoryShopeeStore(conn({ env: 'live' })), fetch: f, now: () => NOW }).shopInfo(), (e: unknown) => (e as ShopeeError).kind === 'wrong_env')
    await assert.rejects(() => new ShopeeClient({ cfg: shopeeConfig({}), store: memoryShopeeStore(conn()), fetch: f }).shopInfo(), (e: unknown) => (e as ShopeeError).kind === 'missing_env' && (e as Error).message === 'SHOPEE_PARTNER_ID, SHOPEE_PARTNER_KEY')
  })

  await test('error → message mapping (plain words + one way out + HTTP status)', () => {
    const cases: [ShopeeError | Error, string, RegExp, number][] = [
      [new ShopeeError('missing_env', 'SHOPEE_PARTNER_KEY'), 'settings', /SHOPEE_PARTNER_KEY not set in Vercel/, 409],
      [new ShopeeError('not_connected', 'x'), 'settings', /No Shopee shop is connected/, 409],
      [new ShopeeError('disconnected', 'x'), 'reconnect', /Shopee disconnected — reconnect/, 409],
      [new ShopeeError('wrong_env', 'The connected shop is a test shop'), 'reconnect', /test shop/, 409],
      [new ShopeeError('busy', 'x'), 'retry', /^Shopee is busy, try again in a minute\.$/, 503],
      [new ShopeeError('not_found', 'No Shopee order 241224ABCDEF12'), 'retry', /No Shopee order/, 404],
      [new ShopeeError('network', 'x'), 'retry', /Could not reach Shopee/, 502],
      [new ShopeeError('api', 'Wrong sign'), 'retry', /Shopee said: Wrong sign/, 502],
      [new Error('boom'), 'retry', /Something went wrong/, 502],
    ]
    for (const [e, action, re, status] of cases) {
      const m = shopeeErrorMessage(e)
      assert.equal(m.action, action, String(e.message))
      assert.match(m.text, re)
      assert.equal(shopeeHttpStatus(e), status)
    }
  })

  await test('status mapping: tabs, labels, unknown shown as-is (All only)', () => {
    assert.equal(tabOf('READY_TO_SHIP'), 'to_ship')
    assert.equal(tabOf('PROCESSED'), 'to_ship')
    assert.equal(tabOf('SHIPPED'), 'shipped')
    assert.equal(tabOf('TO_CONFIRM_RECEIVE'), 'shipped')
    assert.equal(tabOf('COMPLETED'), 'completed')
    assert.equal(tabOf('CANCELLED'), 'cancelled')
    assert.equal(tabOf('IN_CANCEL'), 'cancelled')
    assert.equal(tabOf('TO_RETURN'), 'return')
    assert.equal(tabOf('UNPAID'), null)
    assert.equal(tabOf('SOMETHING_NEW'), null)
    assert.equal(statusLabel('SOMETHING_NEW'), 'SOMETHING_NEW')
    assert.equal(statusLabel('READY_TO_SHIP'), 'To ship')
    assert.deepEqual(TABS.map((t) => t.label), ['All', 'To ship', 'Shipped', 'Completed', 'Cancelled', 'Return/refund'])
  })

  await test('15-day windows: step back to 90 days, never overlap, clamp', () => {
    const a = 1_800_000_000
    const day = 86_400
    assert.deepEqual(windowFor(0, a), { from: a - 15 * day, to: a, step: 0 })
    assert.deepEqual(windowFor(1, a), { from: a - 30 * day, to: a - 15 * day - 1, step: 1 })
    assert.equal(MAX_STEP, 5)
    assert.deepEqual(windowFor(5, a), { from: a - 90 * day, to: a - 75 * day - 1, step: 5 })
    assert.deepEqual(windowFor(9, a), windowFor(5, a))
    for (let s = 0; s <= MAX_STEP; s++) {
      const w = windowFor(s, a)
      assert.ok(w.to - w.from <= 15 * day, `step ${s} wider than 15 days`)
      if (s > 0) assert.equal(windowFor(s - 1, a).from - 1, w.to)
    }
    assert.equal(clampStep('-3'), 0)
    assert.equal(clampStep('abc'), 0)
    assert.equal(clampStep(2.7), 2)
  })

  await test('order SN shape and masked recipient', () => {
    assert.ok(looksLikeOrderSn('241224ABCDEF12'))
    assert.ok(looksLikeOrderSn(' 241224abcdef12 '))
    assert.ok(!looksLikeOrderSn('amy_tan'))
    assert.ok(!looksLikeOrderSn('Crew socks'))
    assert.ok(isMasked('A****n', '******89', 'Jalan ****'))
    assert.ok(isMasked(null, null, null))
    assert.ok(isMasked('Amy Tan', '', 'Jalan 1'))
    assert.ok(!isMasked('Amy Tan', '60123456789', '1 Jalan Ampang, 50450 KL'))
    assert.equal(MASKED_NOTE, 'Shopee hides buyer details until our app is approved for them')
  })

  await test('cursor round trip', () => {
    assert.deepEqual(decodeCursor(encodeCursor({ s: 1, c: 'abc' })), { s: 1, c: 'abc' })
    assert.deepEqual(decodeCursor('not-base64-json'), { s: 0, c: '' })
    assert.deepEqual(decodeCursor(null), { s: 0, c: '' })
  })

  // A small fake shop for the list / order tests.
  const orders = Array.from({ length: 120 }, (_, i) => ({
    order_sn: `2412${String(i).padStart(2, '0')}ABCDE${String(i).padStart(3, '0')}`,
    order_status: i % 3 === 0 ? 'READY_TO_SHIP' : i % 3 === 1 ? 'SHIPPED' : 'PROCESSED',
    create_time: 1_766_500_000 - i * 600,
  }))
  const detailOf = (sn: string) => {
    const o = orders.find((x) => x.order_sn === sn)!
    return {
      ...o, buyer_username: `buyer${sn.slice(-3)}`, total_amount: 59.9, currency: 'MYR', pay_time: o.create_time + 60, payment_method: 'Online Banking', shipping_carrier: 'SPX Express',
      item_list: [{ item_name: 'Crew socks', model_name: 'Black, M', model_sku: 'CB-M', model_quantity_purchased: 2, model_discounted_price: 19.95 }, { item_name: 'Ankle socks', model_name: 'White', model_sku: 'AW', model_quantity_purchased: 1, model_discounted_price: 20 }],
      recipient_address: { name: 'A****n', phone: '******89', full_address: '****, Kuala Lumpur' },
    }
  }
  function shop() {
    const detailBatches: number[] = []
    const fake = fakeShopee({
      [PATHS.orderList]: (q) => {
        const st = q.get('order_status')
        const list = orders.filter((o) => !st || o.order_status === st)
        const start = Number(q.get('cursor') || 0)
        const size = Number(q.get('page_size'))
        const page = list.slice(start, start + size)
        assert.ok(Number(q.get('time_to')) - Number(q.get('time_from')) <= 15 * 86_400)
        assert.equal(q.get('time_range_field'), 'create_time')
        return { body: { error: '', response: { more: start + size < list.length, next_cursor: String(start + size), order_list: page.map((o) => ({ order_sn: o.order_sn, order_status: o.order_status })) } } }
      },
      [PATHS.orderDetail]: (q) => {
        const sns = q.get('order_sn_list')!.split(',')
        detailBatches.push(sns.length)
        return { body: { error: '', response: { order_list: sns.filter((s) => orders.some((o) => o.order_sn === s)).map(detailOf) } } }
      },
      [PATHS.trackingNumber]: (q) => ({ body: { error: '', response: { tracking_number: `SPXMY${q.get('order_sn')!.slice(-3)}` } } }),
      [PATHS.trackingInfo]: () => ({ body: { error: '', response: { logistics_status: 'LOGISTICS_DELIVERY_DONE', tracking_info: [
        { update_time: 1_766_510_000, description: 'Parcel picked up', logistics_status: 'LOGISTICS_PICKUP_DONE' },
        { update_time: 1_766_520_000, description: 'Delivered', logistics_status: 'LOGISTICS_DELIVERY_DONE' },
      ] } } }),
    })
    return { ...fake, detailBatches }
  }

  await test('list: page of 50, detail in ≤50 batches, Load more cursor, tracking only for shipped statuses', async () => {
    const s = shop()
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: s.f, now: () => NOW })
    const p1 = await listOrders(c, { tab: 'all', step: 0, anchor: 1_766_534_400 })
    assert.equal(p1.rows.length, 50)
    assert.ok(s.detailBatches.every((n) => n <= 50))
    assert.ok(p1.nextCursor)
    const first = p1.rows[0]
    assert.equal(first.items.length, 2)
    assert.equal(first.total, 59.9)
    assert.equal(first.status, 'READY_TO_SHIP')
    assert.equal(first.tracking_no, null)
    assert.equal(p1.rows[1].tracking_no, `SPXMY${p1.rows[1].order_sn.slice(-3)}`)
    const p2 = await listOrders(c, { tab: 'all', step: 0, anchor: 1_766_534_400, cursor: p1.nextCursor })
    const p3 = await listOrders(c, { tab: 'all', step: 0, anchor: 1_766_534_400, cursor: p2.nextCursor })
    assert.equal(p2.rows.length + p3.rows.length, 70)
    assert.equal(p3.nextCursor, null)
    assert.equal(new Set([...p1.rows, ...p2.rows, ...p3.rows].map((r) => r.order_sn)).size, 120)
  })

  await test('list: To ship tab reads READY_TO_SHIP then PROCESSED (and RETRY_SHIP) through one cursor', async () => {
    const s = shop()
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: s.f, now: () => NOW })
    const seen: string[] = []
    let cursor: string | null = null
    for (let i = 0; i < 10; i++) {
      const p = await listOrders(c, { tab: 'to_ship', step: 0, anchor: 1_766_534_400, cursor })
      seen.push(...p.rows.map((r) => r.status))
      cursor = p.nextCursor
      if (!cursor) break
    }
    assert.equal(seen.length, 80)
    assert.ok(seen.every((x) => x === 'READY_TO_SHIP' || x === 'PROCESSED'))
    const statuses = s.calls.filter((x) => x.path === PATHS.orderList).map((x) => x.q.get('order_status'))
    assert.deepEqual([...new Set(statuses)], ['READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP'])
  })

  await test('list: an empty first status moves on to the next in the same request (Cancelled = IN_CANCEL, CANCELLED)', async () => {
    const seen: (string | null)[] = []
    const { f } = fakeShopee({
      [PATHS.orderList]: (q) => {
        seen.push(q.get('order_status'))
        const list = q.get('order_status') === 'CANCELLED' ? [{ order_sn: orders[0].order_sn, order_status: 'CANCELLED' }] : []
        return { body: { error: '', response: { more: false, next_cursor: '', order_list: list } } }
      },
      [PATHS.orderDetail]: () => ({ body: { error: '', response: { order_list: [{ ...detailOf(orders[0].order_sn), order_status: 'CANCELLED' }] } } }),
    })
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: f, now: () => NOW })
    const p = await listOrders(c, { tab: 'cancelled', step: 0, anchor: 1_766_534_400 })
    assert.deepEqual(seen, ['IN_CANCEL', 'CANCELLED'])
    assert.equal(p.rows.length, 1)
    assert.equal(p.nextCursor, null)
    // Nothing in any status → one empty page, no Load more.
    const { f: f2, calls } = fakeShopee({ [PATHS.orderList]: () => ({ body: { error: '', response: { more: false, next_cursor: '', order_list: [] } } }) })
    const e = await listOrders(new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: f2, now: () => NOW }), { tab: 'to_ship', step: 0, anchor: 1_766_534_400 })
    assert.deepEqual([e.rows.length, e.nextCursor, calls.length], [0, null, 3])
  })

  await test('order page: items, totals, masked recipient flagged, tracking newest first', async () => {
    const s = shop()
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: s.f, now: () => NOW })
    const d = await orderPage(c, orders[1].order_sn.toLowerCase())
    assert.equal(d.order_sn, orders[1].order_sn)
    assert.equal(d.items_subtotal, 59.9)
    assert.equal(d.recipient.masked, true)
    assert.equal(d.tracking_events[0].description, 'Delivered')
    assert.equal(d.tracking_no, `SPXMY${orders[1].order_sn.slice(-3)}`)
    assert.equal(d.shipping_carrier, 'SPX Express')
    await assert.rejects(() => orderPage(c, '241299ZZZZZZ99'), (e: unknown) => (e as ShopeeError).kind === 'not_found')
  })

  await test('lookup: shopeeOrderStatus with a mocked Shopee (no address/phone in customer_line)', async () => {
    const s = shop()
    const c = new ShopeeClient({ cfg, store: memoryShopeeStore(conn()), fetch: s.f, now: () => NOW })
    const r = await shopeeOrderStatus(orders[1].order_sn, { client: c })
    assert.equal(r.status, 'SHIPPED')
    assert.equal(r.carrier, 'SPX Express')
    assert.equal(r.tracking_no, `SPXMY${orders[1].order_sn.slice(-3)}`)
    assert.equal(r.latest_event?.description, 'Delivered')
    assert.equal(r.paid_at, orders[1].create_time + 60)
    assert.equal(r.items.length, 2)
    assert.match(r.customer_line, /has been shipped with SPX Express, tracking number SPXMY/)
    assert.doesNotMatch(r.customer_line, /\*|Kuala Lumpur|89/)
    const r2 = await shopeeOrderStatus(orders[0].order_sn, { client: c })
    assert.match(r2.customer_line, /paid and being packed/)
    assert.equal(customerLine({ ...r2, status: 'CANCELLED' }), `Your order ${orders[0].order_sn} is cancelled.`)
    // Read-only: only allowed paths were called.
    assert.ok(s.calls.every((x) => Object.values(PATHS).includes(x.path as never)))
  })

  console.log(`\n${passed}/${groups.length} test groups passed`)
}

main()
