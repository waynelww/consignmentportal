// LOCAL TEST ONLY: mock Shopify Admin GraphQL for the order tracker E2E (never real Shopify).
// HTTPS :8443 answers the tracker's read-only orders query with made-up orders; refuses any
// mutation. HTTP :8444 is the control port: GET /log, POST /set {"cancel":"#27801"},
// {"fulfil":{"#27804":"MY0000000004"}} (fulfilled with that tracking number, e.g. sent by hand), {"reset":true}.
import https from 'node:https'
import http from 'node:http'
import { readFileSync } from 'node:fs'

const dir = process.env.MOCK_CERT_DIR.replace(/\/?$/, '/')
const PAID = '2026-12-12T02:00:00Z' // Sat 12 Dec 2026, 10:00 MYT
const state = { log: [], cancelled: new Set(), fulfilled: {} }

function node(n, over = {}) {
  return {
    id: `gid://shopify/Order/90${n}`, name: `#${n}`, createdAt: PAID, processedAt: PAID, updatedAt: '2026-12-12T02:05:00Z',
    cancelledAt: null, test: false, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', sourceName: 'web',
    email: `buyer${n}@example.test`, phone: `+60 12-000 ${String(n).slice(-4)}`, customer: { displayName: `Test Buyer ${n}`, email: null, phone: null },
    shippingAddress: { name: `Test Buyer ${n}`, phone: null, province: 'Selangor', provinceCode: 'SGR' },
    fulfillments: [], transactions: [{ kind: 'SALE', status: 'SUCCESS', processedAt: PAID }],
    ...over,
  }
}
const FOODIE = ['FOODIE NASI LEMAK', 'FOODIE ROTI CANAI', 'FOODIE TEH TARIK', 'FOODIE SATAY', 'FOODIE CENDOL', 'FOODIE ROJAK', 'FOODIE KAYA TOAST']
function orders() {
  const list = [
    node(27801),
    node(27802, { displayFulfillmentStatus: 'FULFILLED', fulfillments: [{ createdAt: '2026-12-12T08:00:00Z', status: 'SUCCESS', trackingInfo: [] }] }),
    node(27803),
    node(27804),
    node(27805, { lineItems: { edges: [{ node: { sku: 'PKOLO MEE', name: 'Kolo Mee patch', quantity: 1 } }] } }),
    node(27806, { shippingAddress: { name: 'Test Buyer 27806', phone: null, province: 'Sabah', provinceCode: 'SBH' } }),
    node(27807, { sourceName: 'pos' }),
    node(27808, { displayFinancialStatus: 'PENDING', transactions: [] }),
    node(27809, { displayFinancialStatus: 'REFUNDED' }),
    node(27810, { cancelledAt: '2026-12-12T03:00:00Z', displayFinancialStatus: 'VOIDED' }),
    // #28083-like: refused by Flexship (7 Foodie SKUs with spaces not found), 11 items to pack.
    node(27812, { lineItems: { edges: [...FOODIE.map((sku) => ({ node: { sku, name: sku, quantity: 1 } })),
      { node: { sku: 'KB-8B', name: 'Socks', quantity: 2 } }, { node: { sku: 'C26', name: 'Socks', quantity: 1 } }, { node: { sku: 'H10', name: 'Socks', quantity: 1 } }, { node: { sku: 'GX', name: 'Socks', quantity: 1 } }] } }),
    // Not in Flexship; its error log only has a POS sale row (ignored: no refused case).
    node(27813),
  ]
  // 50 Shopify test orders (test: true): tracked but never read from Flexship, no cases; they
  // make the list long enough to page.
  for (let i = 0; i < 50; i++) list.push(node(28000 + i, { test: true, createdAt: `2026-12-1${i % 6}T0${i % 9}:00:00Z`, processedAt: `2026-12-1${i % 6}T0${i % 9}:00:00Z`, transactions: [] }))
  return list
    .map((o) => (state.fulfilled[o.name] ? { ...o, displayFulfillmentStatus: 'FULFILLED', updatedAt: '2026-12-15T05:00:00Z', fulfillments: [{ createdAt: '2026-11-18T07:00:00Z', status: 'SUCCESS', trackingInfo: [{ number: state.fulfilled[o.name], company: 'GDEX' }] }] } : o))
    .map((o) => (state.cancelled.has(o.name) ? { ...o, cancelledAt: '2026-12-15T04:00:00Z', updatedAt: '2026-12-15T04:00:00Z' } : o))
}

https.createServer({ key: readFileSync(dir + 'mock-key.pem'), cert: readFileSync(dir + 'mock-cert.pem') }, (req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    let parsed = {}
    try { parsed = JSON.parse(body) } catch {}
    const query = String(parsed.query ?? '')
    const mutation = /\bmutation\b/.test(query)
    state.log.push({ at: Date.now(), path: req.url, method: req.method, mutation, query: query.trim().slice(0, 40) })
    if (mutation) { res.writeHead(400); res.end('{"errors":[{"message":"mock refuses mutations"}]}'); return }
    if (/OrderTrackerShipTo/.test(query)) {
      // Ship-to for orders not in Flexship (Message Flexship / the chase): made-up address.
      const byId = new Map(orders().map((o) => [o.id, o]))
      const nodes = (parsed.variables?.ids ?? []).map((id) => {
        const o = byId.get(id)
        return o ? { id, phone: o.phone, customer: o.customer, shippingAddress: { ...o.shippingAddress, address1: `${String(o.name).slice(-2)} Jalan Ujian`, address2: 'Taman Contoh', zip: '43000', city: 'Kajang', country: 'Malaysia' } } : null
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: { nodes } }))
      return
    }
    if (!/\borders\s*\(/.test(query)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":{}}'); return }
    const all = orders()
    const start = parsed.variables?.after ? Number(parsed.variables.after) : 0
    const first = parsed.variables?.first ?? 50
    const slice = all.slice(start, start + first)
    const end = start + slice.length
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: { orders: { edges: slice.map((n, i) => ({ cursor: String(start + i + 1), node: n })), pageInfo: { hasNextPage: end < all.length, endCursor: String(end) } } } }))
  })
}).listen(8443, '127.0.0.1')

http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/log') return res.end(JSON.stringify({ log: state.log }))
    if (req.url === '/set') {
      const b = JSON.parse(body || '{}')
      if (b.cancel) state.cancelled.add(b.cancel)
      if (b.fulfil) Object.assign(state.fulfilled, b.fulfil)
      if (b.reset) { state.cancelled.clear(); state.fulfilled = {} }
      return res.end('{"ok":true}')
    }
    res.statusCode = 404
    res.end('{}')
  })
}).listen(8444, '127.0.0.1', () => console.log('mock Shopify on https://localhost:8443 (control :8444)'))
