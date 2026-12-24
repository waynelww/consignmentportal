// Unit tests for the TikTok Shop orders lookup (no database, no network: TikTok is a mocked fetch).
// Run: npx tsx scripts/test-tiktok.ts
import assert from 'node:assert/strict'
import { signBase, tiktokSign } from '../lib/tiktok/sign'
import { TIKTOK_DEFAULT_SERVICE_ID, tiktokConfig } from '../lib/tiktok/env'
import { PATHS, REFRESH_MARGIN_MS, ROUTES, TikTokClient, assertAllowed, authorizeUrl, isAllowed, pickShop, trackingPath, type FetchLike } from '../lib/tiktok/client'
import { expiryMs, memoryTikTokStore, parseShop, parseTokens, shopJson, tokensJson, type TikTokConn } from '../lib/tiktok/token'
import { TikTokError, tiktokErrorMessage, tiktokHttpStatus } from '../lib/tiktok/errors'
import { HAS_TRACKING, MASKED_NOTE, TABS, isMasked, looksLikeOrderId, statusLabel, tabOf } from '../lib/tiktok/status'
import { decodeCursor, encodeCursor, itemsOf, listOrders, orderPage, paymentStatus } from '../lib/tiktok/orders'
import { customerLine, tiktokOrderStatus } from '../lib/tiktok/lookup'
import { shopeeOrderStatus } from '../lib/shopee/lookup'

let passed = 0
const groups: string[] = []
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; groups.push(`PASS ${name}`); console.log(`PASS ${name}`) } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; groups.push(`FAIL ${name}`) }
}

const SECRET = 'tts_test_secret_0123456789'
const cfg = tiktokConfig({ TIKTOK_APP_KEY: 'appkey1', TIKTOK_APP_SECRET: SECRET, TIKTOK_AUTH_BASE: 'https://auth.mock', TIKTOK_API_BASE: 'https://api.mock' })
const NOW = 1_766_534_400_000 // 2025-12-24T00:00:00Z — any fixed time
const NOW_S = NOW / 1000

function conn(over: Partial<TikTokConn['tokens']> = {}): TikTokConn {
  return {
    tokens: { accessToken: 'acc-1', refreshToken: 'ref-1', accessExpiresAt: NOW + 3 * 86_400_000, refreshExpiresAt: NOW + 20 * 86_400_000, status: null, ...over },
    shop: { shopId: '7495001', shopCipher: 'ROW_cipher1', shopName: 'Xocks MY', region: 'MY', connectedAt: new Date(NOW - 86_400_000).toISOString() },
  }
}

type H = (q: URLSearchParams, body: Record<string, unknown>, headers: Headers) => { status?: number; body: unknown; headers?: Record<string, string> } | Promise<{ status?: number; body: unknown; headers?: Record<string, string> }>
/** A tiny fake TikTok: handlers by "METHOD path" (tracking matched by prefix); records every call. */
function fakeTikTok(handlers: Record<string, H>) {
  const calls: { method: string; path: string; host: string; q: URLSearchParams; raw: string; headers: Headers }[] = []
  const f: FetchLike = async (url, init) => {
    const u = new URL(url)
    const method = init?.method ?? 'GET'
    const raw = init?.body ? String(init.body) : ''
    const headers = new Headers(init?.headers)
    calls.push({ method, path: u.pathname, host: u.host, q: u.searchParams, raw, headers })
    const key = `${method} ${u.pathname}`
    const h = handlers[key] ?? (/\/tracking$/.test(u.pathname) ? handlers['GET tracking'] : undefined)
    if (!h) return new Response(JSON.stringify({ code: 36009009, message: 'Invalid path' }), { status: 404 })
    const r = await h(u.searchParams, raw ? JSON.parse(raw) : {}, headers)
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } })
  }
  return { f, calls }
}
const ok = (data: unknown) => ({ body: { code: 0, message: 'Success', request_id: 'r1', data } })
const tokenData = (n: number) => ({ access_token: `acc-${n}`, access_token_expire_in: NOW_S + 7 * 86_400, refresh_token: `ref-${n}`, refresh_token_expire_in: NOW_S + 60 * 86_400, open_id: 'o1', seller_name: 'Xocks', granted_scopes: ['seller.order.info'] })

function client(store: ReturnType<typeof memoryTikTokStore>, f: FetchLike, extra: Partial<ConstructorParameters<typeof TikTokClient>[0]> = {}) {
  return new TikTokClient({ cfg, store, fetch: f, now: () => NOW, sleep: async () => {}, ...extra })
}

// ── Fake orders ──────────────────────────────────────────────────────────────────────────────
function order(i: number, status: string, over: Record<string, unknown> = {}) {
  const id = `5764614130380${String(i).padStart(5, '0')}`
  return {
    id, status, create_time: NOW_S - i * 3600, update_time: NOW_S - i * 3600 + 60, paid_time: status === 'UNPAID' ? undefined : NOW_S - i * 3600 + 30,
    payment: { currency: 'MYR', sub_total: '59.80', shipping_fee: '4.90', seller_discount: '2.00', platform_discount: '1.00', total_amount: '61.70' },
    payment_method_name: 'Online banking', is_cod: false, shipping_provider: 'J&T Express', delivery_option_name: 'Standard shipping',
    tracking_number: HAS_TRACKING.has(status) ? `JTMY${i}` : '',
    recipient_address: { name: 'Z***a', phone_number: '(+60)12****44', full_address: 'Kuala Lumpur, *****' },
    line_items: [
      { id: `${id}1`, sku_id: 'sku-bn-m', product_name: 'Bamboo No-show', sku_name: 'Black, M', seller_sku: 'BN-M', sale_price: '19.90' },
      { id: `${id}2`, sku_id: 'sku-bn-m', product_name: 'Bamboo No-show', sku_name: 'Black, M', seller_sku: 'BN-M', sale_price: '19.90' },
      { id: `${id}3`, sku_id: 'sku-crew-w', product_name: 'Crew socks', sku_name: 'White', seller_sku: 'CR-W', sale_price: '20.00' },
    ],
    ...over,
  }
}

async function main() {
  await test("sign: TikTok's doc example (secret e59af819cc, GET /authorization/202309/shops)", () => {
    const q = { app_key: '29a39d', timestamp: '1623812664' }
    assert.equal(signBase('e59af819cc', '/authorization/202309/shops', q), 'e59af819cc/authorization/202309/shopsapp_key29a39dtimestamp1623812664e59af819cc')
    assert.equal(tiktokSign('e59af819cc', '/authorization/202309/shops', q), 'b596b73e0cc6de07ac26f036364178ab16b0a907af13d43f0a0cd2345f582dc8')
  })

  await test('sign: keys sorted, sign + access_token left out, body appended before the closing secret', () => {
    const q = { timestamp: '1700000000', shop_cipher: 'C1', app_key: 'k', page_size: '50', sign: 'x', access_token: 'y' }
    assert.equal(signBase('s', '/order/202309/orders/search', q, '{"a":1}'), 's/order/202309/orders/searchapp_keykpage_size50shop_cipherC1timestamp1700000000{"a":1}s')
    // order of the input keys does not matter
    const r = { app_key: 'k', page_size: '50', shop_cipher: 'C1', timestamp: '1700000000' }
    assert.equal(tiktokSign('s', '/p', q, 'b'), tiktokSign('s', '/p', r, 'b'))
    assert.notEqual(tiktokSign('s', '/p', r, 'b'), tiktokSign('s', '/p', r, 'c'))
  })

  await test('env: missing names only (never values); service id default; hosts', () => {
    const e = tiktokConfig({})
    assert.deepEqual(e.missing, ['TIKTOK_APP_KEY', 'TIKTOK_APP_SECRET'])
    assert.equal(e.serviceId, TIKTOK_DEFAULT_SERVICE_ID)
    assert.equal(TIKTOK_DEFAULT_SERVICE_ID, '7721475047118046997')
    assert.equal(e.authorizeBase, 'https://services.tiktokshop.com')
    assert.equal(e.tokenBase, 'https://auth.tiktok-shops.com')
    assert.equal(e.apiBase, 'https://open-api.tiktokglobalshop.com')
    assert.equal(e.host, 'open-api.tiktokglobalshop.com')
    // A preview without the secret: the secret is named, its value never appears.
    const p = tiktokConfig({ TIKTOK_APP_KEY: 'key-value-xyz' })
    assert.deepEqual(p.missing, ['TIKTOK_APP_SECRET'])
    assert.ok(!JSON.stringify(p.missing).includes('key-value-xyz'))
    assert.equal(tiktokConfig({ TIKTOK_APP_KEY: 'a', TIKTOK_APP_SECRET: 'b', TIKTOK_SERVICE_ID: '123' }).serviceId, '123')
    assert.deepEqual(tiktokConfig({ TIKTOK_APP_KEY: 'a', TIKTOK_APP_SECRET: 'b', TIKTOK_SERVICE_ID: 'abc' }).missing, ['TIKTOK_SERVICE_ID (must be digits)'])
  })

  await test('env overrides: https used (slash dropped); empty / http / junk ignored; http only on localhost', () => {
    const base = { TIKTOK_APP_KEY: 'a', TIKTOK_APP_SECRET: 'b' }
    const o = tiktokConfig({ ...base, TIKTOK_AUTH_BASE: 'https://auth.other.example/', TIKTOK_API_BASE: ' https://api.other.example// ' })
    assert.equal(o.authorizeBase, 'https://auth.other.example')
    assert.equal(o.tokenBase, 'https://auth.other.example')
    assert.equal(o.apiBase, 'https://api.other.example')
    assert.equal(o.host, 'api.other.example')
    for (const bad of ['', '   ', 'http://open-api.tiktokglobalshop.com', 'http://evil.example', 'ftp://x.example', 'not a url', 'open-api.tiktokglobalshop.com']) {
      const c = tiktokConfig({ ...base, TIKTOK_AUTH_BASE: bad, TIKTOK_API_BASE: bad })
      assert.equal(c.apiBase, 'https://open-api.tiktokglobalshop.com', `api kept for ${JSON.stringify(bad)}`)
      assert.equal(c.tokenBase, 'https://auth.tiktok-shops.com', `token kept for ${JSON.stringify(bad)}`)
      assert.equal(c.authorizeBase, 'https://services.tiktokshop.com', `authorize kept for ${JSON.stringify(bad)}`)
    }
    const m = tiktokConfig({ ...base, TIKTOK_AUTH_BASE: 'http://127.0.0.1:8603', TIKTOK_API_BASE: 'http://localhost:8603/' })
    assert.equal(m.tokenBase, 'http://127.0.0.1:8603')
    assert.equal(m.apiBase, 'http://localhost:8603')
  })

  await test('connect link: services.tiktokshop.com/open/authorize?service_id&state', () => {
    const u = new URL(authorizeUrl(tiktokConfig({ TIKTOK_APP_KEY: 'a', TIKTOK_APP_SECRET: 'b' }), 'nonce.mac'))
    assert.equal(`${u.origin}${u.pathname}`, 'https://services.tiktokshop.com/open/authorize')
    assert.equal(u.searchParams.get('service_id'), '7721475047118046997')
    assert.equal(u.searchParams.get('state'), 'nonce.mac')
    assert.ok(!u.search.includes('app_secret') && !u.search.includes('=b&'))
  })

  await test('allow-list: only the read-only calls; any other path or method throws before fetching', async () => {
    assert.equal(ROUTES.length, 7)
    for (const [m, p] of [['GET', PATHS.tokenGet], ['GET', PATHS.tokenRefresh], ['GET', PATHS.shops], ['POST', PATHS.orderSearch], ['GET', PATHS.orderDetail], ['GET', trackingPath('576461413038785752')], ['GET', PATHS.authorize]] as const) {
      assert.ok(isAllowed(m, p), `${m} ${p}`)
    }
    for (const [m, p] of [
      ['POST', '/fulfillment/202309/packages/ship'], ['POST', '/order/202309/orders/cancel'], ['POST', '/return_refund/202309/refunds'],
      ['POST', '/customer_service/202309/conversations/1/messages'], ['POST', '/product/202309/products/1/inventory/update'],
      ['POST', '/product/202309/products/1/prices/update'], ['GET', '/order/202309/orders/search'], ['POST', PATHS.orderDetail],
      ['POST', PATHS.shops], ['GET', '/fulfillment/202309/orders/abc/tracking'], ['GET', '/fulfillment/202309/orders/1/../../x/tracking'],
      ['GET', '/order/202507/orders'],
    ] as const) {
      assert.ok(!isAllowed(m, p), `${m} ${p} should be refused`)
      assert.throws(() => assertAllowed(m, p), /TikTok path not allowed \(read-only\)/)
    }
    // The client itself refuses too, without calling fetch.
    const t = fakeTikTok({})
    const c = client(memoryTikTokStore(conn()), t.f)
    await assert.rejects(c.shopCall('POST', '/fulfillment/202309/packages/ship', {}, {}), /not allowed/)
    await assert.rejects(c.shopCall('GET', '/order/202309/orders/search'), /not allowed/)
    assert.equal(t.calls.length, 0)
  })

  await test('shop call: query app_key/timestamp/sign/shop_cipher, x-tts-access-token header, sign checks out', async () => {
    const t = fakeTikTok({ 'POST /order/202309/orders/search': () => ok({ orders: [], total_count: 0 }) })
    const c = client(memoryTikTokStore(conn()), t.f)
    await c.shopCall('POST', PATHS.orderSearch, { page_size: '50' }, { order_status: 'IN_TRANSIT' })
    const call = t.calls[0]
    assert.equal(call.host, 'api.mock')
    assert.equal(call.headers.get('x-tts-access-token'), 'acc-1')
    assert.equal(call.q.get('app_key'), 'appkey1')
    assert.equal(call.q.get('shop_cipher'), 'ROW_cipher1')
    assert.equal(call.q.get('timestamp'), String(NOW_S))
    assert.equal(call.q.get('access_token'), null, 'token never in the query')
    assert.equal(call.raw, '{"order_status":"IN_TRANSIT"}')
    const q = Object.fromEntries([...call.q].filter(([k]) => k !== 'sign'))
    assert.equal(call.q.get('sign'), tiktokSign(SECRET, PATHS.orderSearch, q, call.raw))
  })

  await test('shops: no shop_cipher on Get Authorized Shops; field "cipher"; MY shop picked', async () => {
    const t = fakeTikTok({ 'GET /authorization/202309/shops': (q) => q.get('shop_cipher') ? { body: { code: 36009004, message: 'Unexpected identifier. The shop_cipher query parameter is not required' } } : ok({ shops: [{ id: '1', name: 'Xocks SG', region: 'SG', cipher: 'C-SG', code: 'SG1' }, { id: '7495001', name: 'Xocks MY', region: 'MY', cipher: 'C-MY', code: 'MY1', seller_type: 'LOCAL' }] }) })
    const c = client(memoryTikTokStore(conn()), t.f)
    const shops = await c.shops()
    assert.equal(shops.length, 2)
    assert.deepEqual({ ...pickShop(shops), connectedAt: '' }, { shopId: '7495001', shopCipher: 'C-MY', shopName: 'Xocks MY', region: 'MY', connectedAt: '' })
    const fresh = await c.shopsWithToken('new-token')
    assert.equal(t.calls.at(-1)?.headers.get('x-tts-access-token'), 'new-token')
    assert.equal(fresh.length, 2)
    assert.equal(pickShop([]), null)
  })

  await test('token get: GET auth host /api/v2/token/get?grant_type=authorized_code; *_expire_in are timestamps', async () => {
    const t = fakeTikTok({ 'GET /api/v2/token/get': (q) => (q.get('auth_code') === 'code-1' && q.get('grant_type') === 'authorized_code' && q.get('app_secret') === SECRET && q.get('app_key') === 'appkey1' ? ok(tokenData(9)) : { body: { code: 36004004, message: 'Invalid auth code' } }) })
    const c = client(memoryTikTokStore(null), t.f)
    const tok = await c.exchangeCode('code-1')
    assert.equal(t.calls[0].host, 'auth.mock')
    assert.equal(t.calls[0].method, 'GET')
    assert.equal(tok.accessToken, 'acc-9')
    assert.equal(tok.accessExpiresAt, (NOW_S + 7 * 86_400) * 1000)
    assert.equal(tok.refreshExpiresAt, (NOW_S + 60 * 86_400) * 1000)
    await assert.rejects(c.exchangeCode('used-code'), (e: unknown) => e instanceof TikTokError && e.code === '36004004')
    // A duration (small number) is read as seconds from now.
    assert.equal(expiryMs(3600, NOW, 1), NOW + 3_600_000)
    assert.equal(expiryMs(undefined, NOW, 10), NOW + 10_000)
  })

  await test('refresh: token within 10 min → /api/v2/token/refresh?grant_type=refresh_token first; both saved', async () => {
    const store = memoryTikTokStore(conn({ accessExpiresAt: NOW + REFRESH_MARGIN_MS - 1000 }))
    const t = fakeTikTok({
      'GET /api/v2/token/refresh': (q) => (q.get('refresh_token') === 'ref-1' && q.get('grant_type') === 'refresh_token' ? ok(tokenData(2)) : { body: { code: 1, message: 'bad' } }),
      'GET /order/202309/orders': (_q, _b, h) => ok({ orders: [], used: h.get('x-tts-access-token') }),
    })
    const c = client(store, t.f)
    await c.shopCall('GET', PATHS.orderDetail, { ids: '1' })
    assert.deepEqual(t.calls.map((x) => x.path), ['/api/v2/token/refresh', '/order/202309/orders'])
    assert.equal(t.calls[1].headers.get('x-tts-access-token'), 'acc-2')
    assert.equal(store.tokens?.accessToken, 'acc-2')
    assert.equal(store.tokens?.refreshToken, 'ref-2')
  })

  await test('refresh: single-flight — 5 calls at once make ONE refresh', async () => {
    const store = memoryTikTokStore(conn({ accessExpiresAt: NOW - 1000 }))
    let refreshes = 0
    const t = fakeTikTok({
      'GET /api/v2/token/refresh': async () => { refreshes++; await new Promise((r) => setTimeout(r, 20)); return ok(tokenData(3)) },
      'GET /order/202309/orders': () => ok({ orders: [] }),
    })
    const c = client(store, t.f)
    await Promise.all(Array.from({ length: 5 }, () => c.shopCall('GET', PATHS.orderDetail, { ids: '1' })))
    assert.equal(refreshes, 1)
    assert.equal(store.saves, 1)
    // A second client (another request in the same process) during a refresh also waits for it.
    store.tokens!.accessExpiresAt = NOW - 1
    const c2 = client(store, t.f)
    await Promise.all([c.connection(), c2.connection()])
    assert.equal(refreshes, 2)
  })

  await test('token refused (105002) → one refresh + retry, works', async () => {
    const store = memoryTikTokStore(conn())
    const t = fakeTikTok({
      'GET /api/v2/token/refresh': () => ok(tokenData(4)),
      'GET /order/202309/orders': (_q, _b, h) => (h.get('x-tts-access-token') === 'acc-1' ? { status: 200, body: { code: 105002, message: 'Expired credentials. The x-tts-access-token header has expired.' } } : ok({ orders: [] })),
    })
    await client(store, t.f).shopCall('GET', PATHS.orderDetail, { ids: '1' })
    assert.deepEqual(t.calls.map((x) => x.path), ['/order/202309/orders', '/api/v2/token/refresh', '/order/202309/orders'])
  })

  await test('refresh token dead → Disconnected, ONE admin alert, later calls do not call TikTok or alert again', async () => {
    const store = memoryTikTokStore(conn({ accessExpiresAt: NOW - 1 }))
    let alerts = 0
    const t = fakeTikTok({ 'GET /api/v2/token/refresh': () => ({ body: { code: 36004004, message: 'refresh token invalid' } }) })
    const c = client(store, t.f, { onDisconnected: async () => { alerts++ } })
    await assert.rejects(c.shopCall('GET', PATHS.orderDetail, { ids: '1' }), (e: unknown) => e instanceof TikTokError && e.kind === 'disconnected')
    await assert.rejects(c.shopCall('GET', PATHS.orderDetail, { ids: '1' }), (e: unknown) => e instanceof TikTokError && e.kind === 'disconnected')
    assert.equal(alerts, 1)
    assert.equal(t.calls.length, 1)
    assert.equal(store.tokens?.status, 'disconnected')
    // Refresh token past its expiry: disconnected without calling TikTok.
    const s2 = memoryTikTokStore(conn({ accessExpiresAt: NOW - 1, refreshExpiresAt: NOW - 1 }))
    const t2 = fakeTikTok({})
    await assert.rejects(client(s2, t2.f).connection(), /disconnected/)
    assert.equal(t2.calls.length, 0)
  })

  await test('refresh hit by a network error does NOT disconnect', async () => {
    const store = memoryTikTokStore(conn({ accessExpiresAt: NOW - 1 }))
    const c = client(store, async () => { throw new TypeError('fetch failed') })
    await assert.rejects(c.connection(), (e: unknown) => e instanceof TikTokError && e.kind === 'network')
    assert.equal(store.tokens?.status, null)
  })

  await test('rate limit (429 / 36009002): waits (Retry-After) and retries once; twice → busy', async () => {
    let n = 0
    const waits: number[] = []
    const t = fakeTikTok({ 'GET /order/202309/orders': () => (++n === 1 ? { status: 429, body: { code: 36009002, message: 'Too many requests' }, headers: { 'retry-after': '3' } } : ok({ orders: [] })) })
    await client(memoryTikTokStore(conn()), t.f, { sleep: async (ms) => { waits.push(ms) } }).shopCall('GET', PATHS.orderDetail, { ids: '1' })
    assert.equal(n, 2)
    assert.deepEqual(waits, [3000])
    const t2 = fakeTikTok({ 'GET /order/202309/orders': () => ({ body: { code: 36009002, message: 'Too many requests' } }) })
    await assert.rejects(client(memoryTikTokStore(conn()), t2.f).shopCall('GET', PATHS.orderDetail, { ids: '1' }), (e: unknown) => {
      assert.ok(e instanceof TikTokError && e.kind === 'busy')
      assert.equal(tiktokErrorMessage(e).text, 'TikTok is busy, try again in a minute.')
      return true
    })
    assert.equal(t2.calls.length, 2)
  })

  await test('scope not granted (105005) → plain "awaiting review" message, no disconnect', async () => {
    const store = memoryTikTokStore(conn())
    const t = fakeTikTok({ 'GET /order/202309/orders': () => ({ body: { code: 105005, message: 'Access denied.' } }) })
    await assert.rejects(client(store, t.f).shopCall('GET', PATHS.orderDetail, { ids: '1' }), (e: unknown) => {
      assert.ok(e instanceof TikTokError && e.kind === 'scope')
      assert.match(tiktokErrorMessage(e).text, /not approved this permission .*awaiting review/)
      assert.equal(tiktokHttpStatus(e), 403)
      return true
    })
    assert.equal(store.tokens?.status, null)
  })

  await test('not connected / missing env errors + message mapping', async () => {
    await assert.rejects(client(memoryTikTokStore(null), fakeTikTok({}).f).connection(), (e: unknown) => e instanceof TikTokError && e.kind === 'not_connected')
    const bare = new TikTokClient({ cfg: tiktokConfig({ TIKTOK_APP_KEY: 'k' }), store: memoryTikTokStore(conn()), fetch: fakeTikTok({}).f })
    await assert.rejects(bare.connection(), (e: unknown) => {
      const m = tiktokErrorMessage(e)
      assert.equal(m.text, 'TikTok Shop is not set up: TIKTOK_APP_SECRET not set in Vercel.')
      assert.equal(m.action, 'settings')
      return true
    })
    assert.equal(tiktokErrorMessage(new TikTokError('not_connected', '')).text, 'No TikTok shop is connected yet. Connect it in TikTok settings.')
    assert.equal(tiktokErrorMessage(new TikTokError('disconnected', '')).action, 'reconnect')
    assert.equal(tiktokErrorMessage(new TikTokError('network', '')).text, 'Could not reach TikTok. Check the connection and try again.')
    assert.equal(tiktokErrorMessage(new Error('x')).action, 'retry')
    assert.deepEqual(['missing_env', 'not_connected', 'disconnected', 'busy', 'not_found', 'api'].map((k) => tiktokHttpStatus(new TikTokError(k as never, ''))), [409, 409, 409, 503, 404, 502])
  })

  await test('token rows: JSON round trip, no token in the shop row, bad JSON → not connected', () => {
    const c = conn()
    assert.deepEqual(parseTokens(tokensJson(c.tokens)), c.tokens)
    assert.deepEqual(parseShop(shopJson(c.shop)), c.shop)
    assert.ok(!shopJson(c.shop).includes('acc-1'))
    assert.deepEqual(Object.keys(JSON.parse(shopJson(c.shop))), ['shop_id', 'shop_cipher', 'shop_name', 'region', 'connected_at'])
    assert.equal(parseTokens('not json'), null)
    assert.equal(parseShop('{}'), null)
  })

  await test('statuses: 7 tabs + All, labels, unknown shown as-is', () => {
    assert.deepEqual(TABS.map((t) => t.label), ['All', 'Unpaid', 'Awaiting shipment', 'Awaiting collection', 'In transit', 'Delivered', 'Completed', 'Cancelled'])
    for (const s of ['UNPAID', 'ON_HOLD', 'AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'CANCELLED']) assert.ok(tabOf(s), s)
    assert.equal(tabOf('SOMETHING_NEW'), null)
    assert.equal(statusLabel('SOMETHING_NEW'), 'SOMETHING_NEW')
    assert.equal(statusLabel('IN_TRANSIT'), 'In transit')
  })

  await test('order id shape and masked recipient', () => {
    assert.ok(looksLikeOrderId('576461413038785752'))
    assert.ok(!looksLikeOrderId('2412240ABCDEFG'))
    assert.ok(!looksLikeOrderId('zara'))
    assert.ok(isMasked('Z***a', '(+60)12****44'))
    assert.ok(isMasked(null, ''))
    assert.ok(!isMasked('Zara Lim', '60123334444', 'Jalan Ujian 1'))
    assert.match(MASKED_NOTE, /TikTok hides buyer details/)
  })

  await test('items: one line item per unit → grouped by SKU with qty; payment status', () => {
    const items = itemsOf(order(1, 'IN_TRANSIT'))
    assert.deepEqual(items, [
      { name: 'Bamboo No-show', variation: 'Black, M', sku: 'BN-M', qty: 2, price: 19.9 },
      { name: 'Crew socks', variation: 'White', sku: 'CR-W', qty: 1, price: 20 },
    ])
    assert.equal(paymentStatus(order(1, 'UNPAID')), 'Unpaid')
    assert.equal(paymentStatus(order(1, 'IN_TRANSIT')), 'Paid')
    assert.equal(paymentStatus(order(1, 'AWAITING_SHIPMENT', { is_cod: true, paid_time: undefined })), 'Cash on delivery — not collected yet')
    assert.equal(paymentStatus(order(1, 'CANCELLED', { paid_time: undefined })), 'Not paid (cancelled)')
  })

  await test('cursor round trip', () => {
    assert.deepEqual(decodeCursor(encodeCursor({ s: 2, c: 'tok' })), { s: 2, c: 'tok' })
    assert.deepEqual(decodeCursor('garbage!!'), { s: 0, c: '' })
    assert.deepEqual(decodeCursor(null), { s: 0, c: '' })
  })

  // A fake shop for list/order tests: 62 orders in the last 2.6 days, mixed statuses.
  const ST = ['AWAITING_SHIPMENT', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'UNPAID', 'CANCELLED', 'AWAITING_COLLECTION', 'ON_HOLD']
  const orders = Array.from({ length: 62 }, (_, i) => order(i + 1, ST[i % ST.length]))
  function shop() {
    return fakeTikTok({
      'POST /order/202309/orders/search': (q, b) => {
        const all = orders.filter((o) => o.create_time >= Number(b.create_time_ge) && o.create_time < Number(b.create_time_lt) && (!b.order_status || o.status === b.order_status))
        const size = Number(q.get('page_size'))
        const start = Number(q.get('page_token') || 0)
        const page = all.slice(start, start + size)
        return ok({ orders: page, total_count: all.length, next_page_token: start + size < all.length ? String(start + size) : '' })
      },
      'GET /order/202309/orders': (q) => ok({ orders: orders.filter((o) => q.get('ids')!.split(',').includes(o.id)) }),
      'GET tracking': () => ok({ tracking: [
        { description: 'Parcel picked up', update_time_millis: NOW - 3 * 3600_000, action_code: 'PICKED' },
        { description: 'Delivered', update_time_millis: NOW - 3600_000, action_code: 'DELIVERED' },
        { description: 'Out for delivery', update_time_millis: NOW - 2 * 3600_000, action_code: 'OUT' },
      ] }),
    })
  }

  await test('list: 50 newest first, window in the body, Load more cursor → the rest; no detail calls', async () => {
    const s = shop()
    const c = client(memoryTikTokStore(conn()), s.f)
    const p1 = await listOrders(c, { tab: 'all', step: 0, anchor: NOW_S })
    assert.equal(p1.rows.length, 50)
    const body = JSON.parse(s.calls[0].raw)
    assert.equal(body.create_time_ge, NOW_S - 15 * 86_400)
    assert.equal(body.create_time_lt, NOW_S + 1)
    assert.equal(s.calls[0].q.get('sort_field'), 'create_time')
    assert.equal(s.calls[0].q.get('sort_order'), 'DESC')
    assert.ok(p1.nextCursor)
    const p2 = await listOrders(c, { tab: 'all', step: 0, anchor: NOW_S, cursor: p1.nextCursor })
    assert.equal(p2.rows.length, 12)
    assert.equal(p2.nextCursor, null)
    assert.ok(s.calls.every((x) => x.path === PATHS.orderSearch))
    const r = p1.rows[0]
    assert.equal(r.total, 61.7)
    assert.equal(r.items[0].qty, 2)
  })

  await test('list: Awaiting shipment reads AWAITING_SHIPMENT, ON_HOLD, PARTIALLY_SHIPPING (empty one skipped in the same request)', async () => {
    const s = shop()
    const c = client(memoryTikTokStore(conn()), s.f)
    let cur: string | null = null
    const seen: string[] = []
    let pages = 0
    do {
      const p: Awaited<ReturnType<typeof listOrders>> = await listOrders(c, { tab: 'awaiting_shipment', step: 0, anchor: NOW_S, cursor: cur })
      seen.push(...p.rows.map((x) => x.status))
      cur = p.nextCursor
      pages++
    } while (cur && pages < 10)
    assert.deepEqual([...new Set(seen)].sort(), ['AWAITING_SHIPMENT', 'ON_HOLD'])
    assert.equal(seen.length, orders.filter((o) => o.status === 'AWAITING_SHIPMENT' || o.status === 'ON_HOLD').length)
    assert.deepEqual(s.calls.map((x) => JSON.parse(x.raw).order_status), ['AWAITING_SHIPMENT', 'ON_HOLD', 'PARTIALLY_SHIPPING'])
    // A tab whose first status is empty still shows the next one's orders on the first page.
    const s2 = fakeTikTok({ 'POST /order/202309/orders/search': (_q, b) => ok({ orders: b.order_status === 'ON_HOLD' ? [order(1, 'ON_HOLD')] : [], next_page_token: '' }) })
    const p = await listOrders(client(memoryTikTokStore(conn()), s2.f), { tab: 'awaiting_shipment', step: 0, anchor: NOW_S })
    assert.equal(p.rows.length, 1)
  })

  await test('order page: items, totals, payment, provider, masked recipient flagged, tracking newest first', async () => {
    const s = shop()
    const c = client(memoryTikTokStore(conn()), s.f)
    const d = await orderPage(c, orders[1].id) // IN_TRANSIT
    assert.equal(d.items.length, 2)
    assert.equal(d.items_subtotal, 59.8)
    assert.equal(d.discount, 3)
    assert.equal(d.total, 61.7)
    assert.equal(d.payment_status, 'Paid')
    assert.equal(d.shipping_provider, 'J&T Express')
    assert.equal(d.tracking_no, 'JTMY2')
    assert.deepEqual(d.tracking_events.map((e) => e.description), ['Delivered', 'Out for delivery', 'Parcel picked up'])
    assert.equal(d.tracking_events[0].time, Math.floor((NOW - 3600_000) / 1000))
    assert.ok(d.recipient.masked)
    assert.equal(s.calls.at(-1)?.path, trackingPath(orders[1].id))
    // Unpaid: no tracking call.
    const before = s.calls.length
    const u = await orderPage(c, orders[4].id)
    assert.equal(u.status, 'UNPAID')
    assert.equal(s.calls.length, before + 1)
    await assert.rejects(orderPage(c, '576461413038999999'), (e: unknown) => e instanceof TikTokError && e.kind === 'not_found')
  })

  await test('lookup: tiktokOrderStatus has the shopeeOrderStatus shape (id field aside), no address/phone in customer_line', async () => {
    const s = shop()
    const c = client(memoryTikTokStore(conn()), s.f)
    const r = await tiktokOrderStatus(orders[1].id, { client: c })
    assert.deepEqual(Object.keys(r), ['order_id', 'status', 'status_label', 'items', 'paid_at', 'tracking_no', 'carrier', 'latest_event', 'customer_line'])
    // Same keys as Shopee's (order_sn ↔ order_id).
    type ShopeeKeys = keyof Awaited<ReturnType<typeof shopeeOrderStatus>>
    const shopeeKeys: ShopeeKeys[] = ['order_sn', 'status', 'status_label', 'items', 'paid_at', 'tracking_no', 'carrier', 'latest_event', 'customer_line']
    assert.deepEqual(Object.keys(r).map((k) => (k === 'order_id' ? 'order_sn' : k)), shopeeKeys)
    assert.equal(r.status, 'IN_TRANSIT')
    assert.equal(r.carrier, 'J&T Express')
    assert.equal(r.tracking_no, 'JTMY2')
    assert.equal(r.latest_event?.description, 'Delivered')
    assert.match(r.customer_line, /is on the way with J&T Express, tracking number JTMY2/)
    assert.doesNotMatch(r.customer_line, /\*|Kuala Lumpur|\+60/)
    assert.equal(customerLine({ ...r, status: 'CANCELLED' }), `Your order ${orders[1].id} is cancelled.`)
    assert.match((await tiktokOrderStatus(orders[0].id, { client: c })).customer_line, /paid and being packed/)
    // Read-only: only allowed calls were made.
    assert.ok(s.calls.every((x) => isAllowed(x.method, x.path)))
  })

  console.log(`\n${passed}/${groups.length} test groups passed`)
}

main()
