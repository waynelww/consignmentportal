// A mock TikTok Shop Open API (test data only) for the TikTok orders E2E. It plays all three hosts
// (services.tiktokshop.com authorize, auth.tiktok-shops.com tokens, open-api.tiktokglobalshop.com),
// checks every sign with the fake app secret, answers only the read-only calls XCMS may make, and
// records any other call as a violation. Control endpoints under /ctl/*.
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'

const PORT = Number(process.env.MOCK_TIKTOK_PORT || 8603)
const APP_KEY = process.env.MOCK_TIKTOK_APP_KEY || 'mock-app-key'
const SECRET = process.env.MOCK_TIKTOK_APP_SECRET || 'mock-app-secret-not-real'
const SERVICE_ID = process.env.MOCK_TIKTOK_SERVICE_ID || '7721475047118046997'
// TikTok sends the seller back to the redirect URL registered on the app (no redirect param).
const REDIRECT = process.env.MOCK_TIKTOK_REDIRECT || 'http://localhost:3000/api/tiktok/callback'
const SHOP = { id: '7494001122334455', name: 'Xocks Mock Shop', region: 'MY', cipher: 'ROW_mockcipher_MY', code: 'MYLC0001', seller_type: 'LOCAL' }
const P = { authorize: '/open/authorize', tokenGet: '/api/v2/token/get', tokenRefresh: '/api/v2/token/refresh', shops: '/authorization/202309/shops', search: '/order/202309/orders/search', detail: '/order/202309/orders' }
const TRACK = /^\/fulfillment\/202309\/orders\/(\d{6,25})\/tracking$/
const ALLOWED = (m, p) => (m === 'GET' && [P.authorize, P.tokenGet, P.tokenRefresh, P.shops, P.detail].includes(p)) || (m === 'POST' && p === P.search) || (m === 'GET' && TRACK.test(p))

let st
function reset() {
  st = { calls: {}, violations: [], badSigns: 0, tokenN: 0, access: new Set(), refresh: new Set(), masked: true, rateLimit: 0, failRefresh: false, denyConnect: false, scope: false, noShop: false, emptyTracking: false, tracker: false, codes: new Set(), lastShopsToken: null, searchBodies: [] }
}
reset()

// ── Fake shop: 62 orders in the last ~3 days, 3 orders ~20 days ago ──────────────────────────
const STATUSES = ['AWAITING_SHIPMENT', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'UNPAID', 'ON_HOLD', 'SOMETHING_NEW']
const SHIPPED = new Set(['AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'PARTIALLY_SHIPPING'])
const now = () => Math.floor(Date.now() / 1000)
const idOf = (n) => `5764614130${String(n).padStart(8, '0')}`
// The order tracker E2E (/ctl/set {tracker:true}): 3 orders only — one past its ship-by time,
// one delivered (TikTok's own tracking), one unpaid.
function trackerOrders(t) {
  return [
    { id: idOf(7001), status: 'AWAITING_SHIPMENT', create_time: t - 2 * 86400, ship_by: t - 86400, buyer: 'Tina Tracker', items: [['Crew socks', 'White', 'H6', 'skuA', 2, 12]] },
    { id: idOf(7002), status: 'DELIVERED', create_time: t - 3 * 86400, buyer: 'Dina Delivered', items: [['Ankle socks', 'Grey', 'KB-8B', 'skuB', 1, 12]] },
    { id: idOf(7003), status: 'UNPAID', create_time: t - 86400, buyer: 'Una Unpaid', items: [['Ankle socks', 'Grey', 'KB-8B', 'skuB', 1, 12]] },
  ]
}
function orders() {
  const t = now()
  if (st.tracker) return trackerOrders(t)
  const list = []
  for (let i = 0; i < 62; i++) {
    list.push({
      id: idOf(i + 1), status: i === 0 ? 'IN_TRANSIT' : STATUSES[i % STATUSES.length], create_time: t - 600 - i * 3600,
      buyer: i === 0 ? 'Zara Unique' : `Buyer ${i + 1}`,
      // [product, variation, seller_sku, sku_id, qty, price] — TikTok sends one line item per unit.
      items: i === 0 ? [['Bamboo No-show', 'Black, M', 'BN-M', 'sku1', 2, 19.9], ['Crew socks', 'White', 'CW', 'sku2', 1, 15], ['Gift box', '', 'GB', 'sku3', 1, 5]] : [[i % 2 ? 'Crew socks' : 'Ankle socks', 'Grey', 'X', 'sku9', 1, 12.5]],
    })
  }
  for (let i = 0; i < 3; i++) list.push({ id: idOf(900 + i), status: 'COMPLETED', create_time: t - 20 * 86400 - i * 3600, buyer: `Older ${i + 1}`, items: [['Older socks', '', 'OS', 'sku8', 1, 10]] })
  return list
}
const money = (n) => n.toFixed(2)
function detail(o) {
  const sub = o.items.reduce((s, i) => s + i[4] * i[5], 0)
  const lineItems = o.items.flatMap(([product_name, sku_name, seller_sku, sku_id, q, p], k) => Array.from({ length: q }, (_, n) => ({
    id: `${o.id}${k}${n}`, sku_id, product_name, sku_name, seller_sku, sale_price: money(p), original_price: money(p), currency: 'MYR',
    display_status: o.status, tracking_number: SHIPPED.has(o.status) ? `JTMY0${o.id.slice(-4)}` : '', shipping_provider_name: 'J&T Express',
  })))
  const hidden = ['UNPAID', 'ON_HOLD', 'CANCELLED'].includes(o.status)
  return {
    id: o.id, status: o.status, create_time: o.create_time, update_time: o.create_time + 60, paid_time: o.status === 'UNPAID' ? undefined : o.create_time + 120,
    ...(o.ship_by ? { rts_sla_time: o.ship_by } : {}),
    buyer_message: o.id === idOf(1) ? 'Please pack nicely' : '', cancel_reason: o.status === 'CANCELLED' ? 'Buyer changed mind' : undefined,
    payment: { currency: 'MYR', sub_total: money(sub), shipping_fee: '4.90', seller_discount: '0.00', platform_discount: '0.00', total_amount: money(sub + 4.9) },
    payment_method_name: 'Online Banking', is_cod: false, shipping_provider: 'J&T Express', delivery_option_name: 'Standard Shipping', shipping_type: 'TIKTOK',
    tracking_number: SHIPPED.has(o.status) ? `JTMY0${o.id.slice(-4)}` : '', user_id: `u${o.id.slice(-4)}`,
    recipient_address: hidden ? { name: '', phone_number: '', full_address: '' } : st.masked
      ? { name: `${o.buyer[0]}***${o.buyer.at(-1)}`, phone_number: '(+60)12******44', full_address: 'Kuala Lumpur, Wilayah Persekutuan, ****' }
      : { name: o.buyer, phone_number: '(+60)123334444', full_address: '12 Jalan Ujian, 50450 Kuala Lumpur' },
    line_items: lineItems,
  }
}

const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }
const ok = (res, data) => json(res, 200, { code: 0, message: 'Success', request_id: 'mock', data })
const fail = (res, code, message, status = 200) => json(res, status, { code, message, request_id: 'mock', data: null })
const readRaw = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => r(s)) })
function newTokens() {
  st.tokenN++
  const a = `mock-access-${st.tokenN}-${Math.random().toString(36).slice(2, 8)}`
  const r = `mock-refresh-${st.tokenN}-${Math.random().toString(36).slice(2, 8)}`
  st.access.add(a); st.refresh.add(r)
  // TikTok returns *_expire_in as unix timestamps (seconds).
  return { access_token: a, access_token_expire_in: now() + 7 * 86400, refresh_token: r, refresh_token_expire_in: now() + 60 * 86400, open_id: 'mock-open', seller_name: SHOP.name, seller_base_region: 'MY', user_type: 0, granted_scopes: ['seller.order.info', 'seller.fulfillment.basic', 'seller.logistics', 'seller.shop.info', 'seller.authorization.info'] }
}
function signOf(path, q, raw) {
  const keys = [...q.keys()].filter((k) => k !== 'sign' && k !== 'access_token').sort()
  const base = `${SECRET}${path}${keys.map((k) => `${k}${q.get(k)}`).join('')}${raw}${SECRET}`
  return createHmac('sha256', SECRET).update(base).digest('hex')
}

createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const p = u.pathname
  const q = u.searchParams
  const m = req.method
  if (p.startsWith('/ctl/')) {
    const raw = await readRaw(req)
    const b = raw ? JSON.parse(raw) : {}
    if (p === '/ctl/reset') { reset(); return json(res, 200, { ok: true }) }
    if (p === '/ctl/state') return json(res, 200, { ...st, access: [...st.access], refresh: [...st.refresh], codes: [...st.codes] })
    if (p === '/ctl/set') { Object.assign(st, b); return json(res, 200, { ok: true }) }
    // A token pair as if the seller had connected (the order tracker E2E seeds hr_secrets with it).
    if (p === '/ctl/grant') return json(res, 200, newTokens())
    if (p === '/ctl/expire-access') { st.access.clear(); return json(res, 200, { ok: true }) }
    if (p === '/ctl/revoke') { st.access.clear(); st.refresh.clear(); return json(res, 200, { ok: true }) }
    return json(res, 404, {})
  }
  const key = `${m} ${TRACK.test(p) ? '/fulfillment/202309/orders/{id}/tracking' : p}`
  st.calls[key] = (st.calls[key] ?? 0) + 1
  if (!ALLOWED(m, p)) { st.violations.push(`${m} ${p}`); return fail(res, 36009009, 'Invalid path (not in mock)', 404) }

  // ── services.tiktokshop.com/open/authorize ──
  if (p === P.authorize) {
    if (q.get('service_id') !== SERVICE_ID) return json(res, 400, { error: 'bad service_id' })
    const back = new URL(REDIRECT)
    if (st.denyConnect) { back.searchParams.set('code', 'null'); back.searchParams.set('error', 'auth_denied') } else {
      const code = `mock-code-${Math.random().toString(36).slice(2, 10)}`
      st.codes.add(code)
      back.searchParams.set('app_key', APP_KEY); back.searchParams.set('code', code); back.searchParams.set('locale', 'en')
    }
    back.searchParams.set('state', q.get('state') ?? '')
    res.writeHead(302, { location: back.toString() })
    return res.end()
  }
  // ── auth.tiktok-shops.com token calls (app_key + app_secret in the query, no sign) ──
  if (p === P.tokenGet || p === P.tokenRefresh) {
    if (q.get('app_key') !== APP_KEY || q.get('app_secret') !== SECRET) return fail(res, 36004003, 'Invalid app_key or app_secret')
    if (p === P.tokenGet) {
      const code = q.get('auth_code')
      if (q.get('grant_type') !== 'authorized_code' || !st.codes.has(code)) return fail(res, 36004004, 'Invalid auth code')
      st.codes.delete(code) // single use
      return ok(res, newTokens())
    }
    if (q.get('grant_type') !== 'refresh_token' || st.failRefresh || !st.refresh.has(q.get('refresh_token'))) return fail(res, 36004004, 'Invalid refresh token')
    st.refresh.delete(q.get('refresh_token'))
    return ok(res, newTokens())
  }

  // ── open-api.tiktokglobalshop.com: signed, x-tts-access-token header ──
  const raw = m === 'POST' ? await readRaw(req) : ''
  if (q.get('app_key') !== APP_KEY) return fail(res, 106002, 'Invalid app_key')
  if (Math.abs(Number(q.get('timestamp')) - now()) > 300) return fail(res, 106002, 'Timestamp expired')
  if (q.get('sign') !== signOf(p, q, raw)) { st.badSigns++; return fail(res, 106001, 'Invalid credentials. The sign is invalid.') }
  if (q.get('access_token')) st.violations.push(`access_token in query: ${p}`)
  if (st.rateLimit > 0) { st.rateLimit--; return fail(res, 36009002, 'Too many requests', 429) }
  const token = req.headers['x-tts-access-token']
  if (!st.access.has(token)) return fail(res, 105002, 'Expired credentials. The x-tts-access-token header has expired.', 401)
  if (st.scope) return fail(res, 105005, 'Access denied. Scope not granted.')

  if (p === P.shops) {
    if (q.get('shop_cipher')) return fail(res, 36009004, 'Unexpected identifier. shop_cipher is not required.')
    st.lastShopsToken = token
    return ok(res, { shops: st.noShop ? [] : [SHOP] })
  }
  if (q.get('shop_cipher') !== SHOP.cipher) return fail(res, 106013, 'shop_cipher is missing or wrong')
  if (p === P.search) {
    const b = raw ? JSON.parse(raw) : {}
    st.searchBodies.push(b)
    // Created in [create_time_ge, create_time_lt), or updated in [update_time_ge, update_time_lt) (update_time = create + 60).
    const byUpdate = b.update_time_ge != null
    const from = Number(byUpdate ? b.update_time_ge : b.create_time_ge); const to = Number(byUpdate ? b.update_time_lt : b.create_time_lt)
    if (!(to > from) || to - from > 16 * 86400) return fail(res, 36009003, 'bad time range')
    const at = (o) => (byUpdate ? o.create_time + 60 : o.create_time)
    const list = orders().filter((o) => at(o) >= from && at(o) < to && (!b.order_status || o.status === b.order_status))
    list.sort((a, c) => c.create_time - a.create_time)
    const size = Math.min(100, Number(q.get('page_size')) || 20)
    const start = Number(q.get('page_token') || 0)
    const page = list.slice(start, start + size)
    return ok(res, { total_count: list.length, next_page_token: start + size < list.length ? String(start + size) : '', orders: page.map(detail) })
  }
  if (p === P.detail) {
    const ids = (q.get('ids') || '').split(',').filter(Boolean)
    if (ids.length > 50) return fail(res, 36009003, 'too many ids')
    const all = orders()
    return ok(res, { orders: ids.map((id) => all.find((o) => o.id === id)).filter(Boolean).map(detail) })
  }
  const id = p.match(TRACK)[1]
  const o = orders().find((x) => x.id === id)
  if (!o) return fail(res, 21011001, 'order not exist')
  if (st.emptyTracking || (st.tracker && !SHIPPED.has(o.status))) return ok(res, { tracking: [] })
  return ok(res, { tracking: [
    { description: 'Parcel picked up by courier', update_time_millis: (o.create_time + 3600) * 1000 },
    { description: 'Parcel delivered', update_time_millis: (o.create_time + 7200) * 1000 },
    { description: 'Out for delivery', update_time_millis: (o.create_time + 5400) * 1000 },
  ] })
}).listen(PORT, '127.0.0.1', () => console.log(`mock tiktok on :${PORT}`))
