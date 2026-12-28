// A mock Shopee Open Platform v2 (test data only) for the Shopee orders E2E. It checks every sign
// with the fake partner key, answers only the read-only paths XCMS may call, and records any other
// path as a violation. Control endpoints under /ctl/*.
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'

const PORT = Number(process.env.MOCK_SHOPEE_PORT || 8602)
const PARTNER_ID = Number(process.env.MOCK_SHOPEE_PARTNER_ID || 1261005)
const KEY = process.env.MOCK_SHOPEE_PARTNER_KEY || 'mock-partner-key-not-real'
const SHOP_ID = 777001
const hmac = (s) => createHmac('sha256', KEY).update(s).digest('hex')
const P = {
  authPartner: '/api/v2/shop/auth_partner', token: '/api/v2/auth/token/get', refresh: '/api/v2/auth/access_token/get',
  shopInfo: '/api/v2/shop/get_shop_info', orderList: '/api/v2/order/get_order_list', orderDetail: '/api/v2/order/get_order_detail',
  trackingNumber: '/api/v2/logistics/get_tracking_number', trackingInfo: '/api/v2/logistics/get_tracking_info',
}
const ALLOWED = new Set(Object.values(P))

let st
function reset() {
  st = { calls: {}, violations: [], badSigns: 0, tokenN: 0, access: new Set(), refresh: new Set(), masked: true, rateLimit: 0, failRefresh: false, maxDetailBatch: 0, lastShopInfoToken: null, tracker: false }
}
reset()

// ── Fake shop: 62 orders in the last ~3 days, 3 orders ~20 days ago ──────────────────────────
const STATUSES = ['READY_TO_SHIP', 'PROCESSED', 'SHIPPED', 'COMPLETED', 'CANCELLED', 'TO_RETURN', 'UNPAID', 'TO_CONFIRM_RECEIVE', 'SOMETHING_NEW']
const now = () => Math.floor(Date.now() / 1000)
// The order tracker E2E (/ctl/set {tracker:true}): 2 orders — one Flexship refuses for its SKU,
// one shipped (Shopee's own tracking: picked up, in transit).
function trackerOrders(t) {
  return [
    { order_sn: '251226TRK0001', order_status: 'READY_TO_SHIP', create_time: t - 86400, ship_by: t + 2 * 86400, buyer_username: 'sara_refused', items: [['Gift socks', 'Red', 'GX-NOPE', 1, 15]] },
    { order_sn: '251226TRK0002', order_status: 'SHIPPED', create_time: t - 2 * 86400, ship_by: t - 86400 + 3600, buyer_username: 'sam_shipped', items: [['Crew socks', 'White', 'H6', 3, 12]] },
  ]
}
function orders() {
  const t = now()
  if (st.tracker) return trackerOrders(t)
  const list = []
  for (let i = 0; i < 62; i++) {
    list.push({
      order_sn: `251224MOCK${String(i + 1).padStart(4, '0')}`,
      order_status: i === 0 ? 'SHIPPED' : STATUSES[i % STATUSES.length],
      create_time: t - 600 - i * 3600,
      buyer_username: i === 0 ? 'zara_unique' : `buyer_${i + 1}`,
      items: i === 0 ? [['Bamboo No-show', 'Black, M', 'BN-M', 2, 19.9], ['Crew socks', 'White', 'CW', 1, 15], ['Gift box', null, 'GB', 1, 5]] : [[i % 2 ? 'Crew socks' : 'Ankle socks', 'Grey', 'X', 1, 12.5]],
    })
  }
  for (let i = 0; i < 3; i++) {
    list.push({ order_sn: `251204OLD${String(i + 1).padStart(4, '0')}`, order_status: 'COMPLETED', create_time: t - 20 * 86400 - i * 3600, buyer_username: `older_${i + 1}`, items: [['Older socks', null, 'OS', 1, 10]] })
  }
  return list
}
const total = (o) => Math.round(o.items.reduce((s, i) => s + i[3] * i[4], 0) * 100) / 100 + 4.9
function detail(o) {
  return {
    order_sn: o.order_sn, order_status: o.order_status, create_time: o.create_time, update_time: o.create_time + 60,
    buyer_user_id: 900000 + Number(o.order_sn.slice(-4)), buyer_username: o.buyer_username, currency: 'MYR', total_amount: total(o),
    pay_time: o.order_status === 'UNPAID' ? 0 : o.create_time + 120, payment_method: 'Online Banking', shipping_carrier: 'SPX Express (West Malaysia)',
    estimated_shipping_fee: 4.9, actual_shipping_fee: 4.9, ...(o.ship_by ? { ship_by_date: o.ship_by } : {}),
    item_list: o.items.map(([item_name, model_name, model_sku, q, p]) => ({ item_name, model_name: model_name ?? '', model_sku, model_quantity_purchased: q, model_discounted_price: p })),
    recipient_address: st.masked
      ? { name: 'Z****a', phone: '******44', full_address: '****, Kuala Lumpur', city: 'Kuala Lumpur' }
      : { name: 'Zara Lim', phone: '60123334444', full_address: '12 Jalan Ujian, 50450 Kuala Lumpur', city: 'Kuala Lumpur' },
    package_list: [{ package_number: `PKG${o.order_sn.slice(-4)}`, logistics_status: 'LOGISTICS_REQUEST_CREATED', shipping_carrier: 'SPX Express (West Malaysia)' }],
  }
}

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => { try { r(s ? JSON.parse(s) : {}) } catch { r({}) } }) })
function newTokens() {
  st.tokenN++
  const a = `mock-access-${st.tokenN}-${Math.random().toString(36).slice(2, 8)}`
  const r = `mock-refresh-${st.tokenN}-${Math.random().toString(36).slice(2, 8)}`
  st.access.add(a); st.refresh.add(r)
  return { access_token: a, refresh_token: r, expire_in: 14400 }
}

createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const p = u.pathname
  const q = u.searchParams
  // ── controls ──
  if (p.startsWith('/ctl/')) {
    const b = await readBody(req)
    if (p === '/ctl/reset') { reset(); return json(res, 200, { ok: true }) }
    if (p === '/ctl/state') return json(res, 200, { ...st, access: [...st.access], refresh: [...st.refresh] })
    if (p === '/ctl/set') { Object.assign(st, b); return json(res, 200, { ok: true }) }
    // A token pair as if the seller had connected (the order tracker E2E seeds hr_secrets with it).
    if (p === '/ctl/grant') return json(res, 200, newTokens())
    if (p === '/ctl/expire-access') { st.access.clear(); return json(res, 200, { ok: true }) }
    if (p === '/ctl/revoke') { st.access.clear(); st.refresh.clear(); return json(res, 200, { ok: true }) }
    return json(res, 404, {})
  }
  // Stand-in for Seller Centre (the "Open in Seller Centre" link), not part of the API.
  if (p.startsWith('/seller/')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>Seller Centre (mock)</title>') }
  st.calls[p] = (st.calls[p] ?? 0) + 1
  if (!ALLOWED.has(p)) { st.violations.push(`${req.method} ${p}`); return json(res, 404, { error: 'error_not_found', message: 'not in mock' }) }
  if (Number(q.get('partner_id')) !== PARTNER_ID) return json(res, 403, { error: 'error_param', message: 'Wrong partner_id' })
  const ts = Number(q.get('timestamp'))
  if (Math.abs(ts - now()) > 300) return json(res, 403, { error: 'error_param', message: 'timestamp expired' })

  // Public calls: sign = partner_id + path + timestamp.
  if (p === P.authPartner || p === P.token || p === P.refresh) {
    if (q.get('sign') !== hmac(`${PARTNER_ID}${p}${ts}`)) { st.badSigns++; return json(res, 403, { error: 'error_sign', message: 'Wrong sign' }) }
    if (p === P.authPartner) {
      const redirect = q.get('redirect')
      if (!redirect) return json(res, 400, { error: 'error_param', message: 'no redirect' })
      const back = new URL(redirect)
      if (st.denyConnect) { res.writeHead(302, { location: back.toString() }); return res.end() }
      back.searchParams.set('code', 'mock-code-123')
      back.searchParams.set('shop_id', String(SHOP_ID))
      res.writeHead(302, { location: back.toString() })
      return res.end()
    }
    const b = await readBody(req)
    if (p === P.token) {
      if (b.code !== 'mock-code-123' || Number(b.shop_id) !== SHOP_ID) return json(res, 400, { error: 'error_auth', message: 'Invalid code' })
      return json(res, 200, { error: '', message: '', request_id: 'r', ...newTokens() })
    }
    if (st.failRefresh || !st.refresh.has(b.refresh_token)) return json(res, 403, { error: 'error_auth', message: 'Invalid refresh_token' })
    st.refresh.delete(b.refresh_token)
    return json(res, 200, { error: '', message: '', request_id: 'r', partner_id: PARTNER_ID, shop_id: SHOP_ID, ...newTokens() })
  }

  // Shop calls: sign = partner_id + path + timestamp + access_token + shop_id.
  const token = q.get('access_token')
  const shop = Number(q.get('shop_id'))
  if (q.get('sign') !== hmac(`${PARTNER_ID}${p}${ts}${token}${shop}`)) { st.badSigns++; return json(res, 403, { error: 'error_sign', message: 'Wrong sign' }) }
  if (st.rateLimit > 0) { st.rateLimit--; return json(res, 429, { error: 'error_too_many_request', message: 'Too many requests' }) }
  if (shop !== SHOP_ID || !st.access.has(token)) return json(res, 403, { error: 'error_auth', message: 'Invalid access_token' })

  if (p === P.shopInfo) { st.lastShopInfoToken = token; return json(res, 200, { error: '', message: '', shop_name: 'Xocks Test Shop', region: 'MY', status: 'NORMAL' }) }
  if (p === P.orderList) {
    const from = Number(q.get('time_from')); const to = Number(q.get('time_to'))
    const field = q.get('time_range_field')
    if (!['create_time', 'update_time'].includes(field) || !(to > from) || to - from > 15 * 86400) return json(res, 400, { error: 'error_param', message: 'bad time range' })
    const status = q.get('order_status')
    const at = (o) => (field === 'update_time' ? o.create_time + 60 : o.create_time)
    const list = orders().filter((o) => at(o) >= from && at(o) <= to && (!status || o.order_status === status))
    const size = Math.min(100, Number(q.get('page_size')) || 20)
    const start = Number(q.get('cursor') || 0)
    const page = list.slice(start, start + size)
    return json(res, 200, { error: '', message: '', response: { more: start + size < list.length, next_cursor: start + size < list.length ? String(start + size) : '', order_list: page.map((o) => ({ order_sn: o.order_sn, order_status: o.order_status })) } })
  }
  if (p === P.orderDetail) {
    const sns = (q.get('order_sn_list') || '').split(',').filter(Boolean)
    st.maxDetailBatch = Math.max(st.maxDetailBatch, sns.length)
    if (sns.length > 50) return json(res, 400, { error: 'error_param', message: 'order_sn_list too long' })
    const all = orders()
    return json(res, 200, { error: '', message: '', response: { order_list: sns.map((s) => all.find((o) => o.order_sn === s)).filter(Boolean).map(detail) } })
  }
  const sn = q.get('order_sn')
  const o = orders().find((x) => x.order_sn === sn)
  if (!o) return json(res, 200, { error: 'logistics.order_not_found', message: 'order not found' })
  if (p === P.trackingNumber) return json(res, 200, { error: '', message: '', response: { tracking_number: `SPXMY0${sn.slice(-4)}` } })
  if (p === P.trackingInfo && st.tracker) {
    const info = o.order_status === 'SHIPPED' ? [
      { update_time: o.create_time + 3600, description: 'Parcel picked up by courier', logistics_status: 'LOGISTICS_PICKUP_DONE' },
      { update_time: o.create_time + 7200, description: 'Departed from sorting centre', logistics_status: 'LOGISTICS_DELIVERY_ON_GOING' },
    ] : []
    return json(res, 200, { error: '', message: '', response: { order_sn: sn, logistics_status: info.length ? 'LOGISTICS_DELIVERY_ON_GOING' : 'LOGISTICS_READY', tracking_info: info } })
  }
  if (p === P.trackingInfo) {
    return json(res, 200, { error: '', message: '', response: { order_sn: sn, logistics_status: 'LOGISTICS_DELIVERY_DONE', tracking_info: [
      { update_time: o.create_time + 3600, description: 'Parcel picked up by courier', logistics_status: 'LOGISTICS_PICKUP_DONE' },
      { update_time: o.create_time + 7200, description: 'Parcel delivered', logistics_status: 'LOGISTICS_DELIVERY_DONE' },
      { update_time: o.create_time + 5400, description: 'Out for delivery', logistics_status: 'LOGISTICS_DELIVERY_ON_GOING' },
    ] } })
  }
  return json(res, 404, {})
}).listen(PORT, '127.0.0.1', () => console.log(`mock shopee on :${PORT}`))
