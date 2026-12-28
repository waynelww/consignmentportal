// LOCAL TEST ONLY: mock Shopify Admin GraphQL for PT pay (never real Shopify). INVENTED data only.
// HTTPS :8463 (self-signed cert from MOCK_CERT_DIR) answers:
//   - `orders` (read_orders): invented POS orders, paged 4 at a time, incl. a refund, a returned item,
//     and cancelled / test / other-location / no-location orders that PT pay must skip;
//   - `shopifyqlQuery` (read_reports): by default REFUSED, like the live token (no read_reports);
//   - `currentAppInstallation.accessScopes`: read_orders (like live), + read_all_orders in mode all_orders.
// Any mutation is refused and logged. HTTP :8464 is the control port: GET /log, POST /reset,
// POST /mode {"mode": "ok" | "orders_error" | "orders_denied" | "orders_denied_reports_ok" | "parse_error"}:
//   ok                        orders work, ShopifyQL refused (the live setup)
//   all_orders                as ok, and the token also has read_all_orders (older than 60 days)
//   orders_error              orders return a GraphQL error (not an access problem: no fallback)
//   orders_denied             no read_orders and no read_reports
//   orders_denied_reports_ok  no read_orders; ShopifyQL works (fallback path)
//   parse_error               no read_orders; ShopifyQL answers with parseErrors
import https from 'node:https'
import http from 'node:http'
import { readFileSync } from 'node:fs'

const dir = process.env.MOCK_CERT_DIR.replace(/\/?$/, '/')
const state = { log: [], mode: 'ok' }
const TOKEN = 'mock-token-not-real'
const KIOSK = 'Central Market (Kiosk)'
/** MYT time on a day → ISO UTC. */
const at = (day, h, m = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + ((h - 8) * 60 + m) * 60_000).toISOString().replace('.000Z', 'Z')
// Invented counted sales (RM) at the kiosk by MYT day and hour.
const SALES = {
  '2026-12-17': { 11: 250, 14: 150 }, // Thu morning RM400 → +20
  '2026-12-18': { 17: 300.5 }, // Fri evening
  '2026-12-19': { 11: 500, 15: 120, 16: 180, 20: 1100 }, // Sat: overlap RM300 split
  '2026-12-21': { 12: 77.7 }, // Mon morning: nobody rostered
  '2026-12-24': { 11: 200 }, // spanning week, Shopify day
  '2026-12-27': { 20: 90 }, // Sun evening: nobody rostered
  '2026-12-29': { 12: 45 }, // AFTER the till switch (29 Dec): must be flagged, not paid
}
const money = (v) => ({ shopMoney: { amount: v.toFixed(2), currencyCode: 'MYR' } })
let seq = 0
const order = (day, h, m, cur, o = {}) => ({
  id: `gid://shopify/Order/${9000000 + ++seq}`, processedAt: at(day, h, m), cancelledAt: o.cancelled ? at(day, h, m + 5) : null, test: Boolean(o.test),
  retailLocation: o.loc === null ? null : { name: o.loc ?? KIOSK },
  currentTotalPriceSet: money(cur), totalPriceSet: money(o.orig ?? cur), totalRefundedSet: money(o.ref ?? 0),
})
// Each hour's sale is split into orders whose counted value adds up to it.
const ORDERS = []
for (const [day, hours] of Object.entries(SALES)) {
  let first = true
  for (const [hs, v] of Object.entries(hours)) {
    const h = Number(hs)
    if (v > 60) {
      ORDERS.push(order(day, h, 5, v - 40))
      ORDERS.push(order(day, h, 25, 35, { orig: 35, ref: 15 })) // money-only refund → 20
      ORDERS.push(order(day, h, 40, 20, { orig: 45, ref: 25 })) // returned item → 20
    } else ORDERS.push(order(day, h, 10, v))
    if (first) { // noise PT pay must skip
      ORDERS.push(order(day, h, 15, 999, { cancelled: true }))
      ORDERS.push(order(day, h, 16, 888, { test: true }))
      ORDERS.push(order(day, h, 17, 777, { loc: 'Online Store HQ' }))
      ORDERS.push(order(day, h, 18, 666, { loc: null }))
      first = false
    }
  }
}
ORDERS.sort((a, b) => a.processedAt.localeCompare(b.processedAt))
const PAGE = 4

function qlRows(since) {
  const start = Date.parse(`${since}T00:00:00Z`)
  const out = []
  for (const [day, hours] of Object.entries(SALES)) {
    const t = Date.parse(`${day}T00:00:00Z`)
    if (t < start || t > start + 6 * 86400_000) continue
    for (const [h, s] of Object.entries(hours)) out.push({ hour: at(day, Number(h)), total_sales: s.toFixed(2) })
  }
  return out
}
const denied = (field, scope) => ({ errors: [{ message: `Access denied for ${field} field. Required access: \`${scope}\` access scope.`, extensions: { code: 'ACCESS_DENIED' } }] })

const server = https.createServer({ key: readFileSync(dir + 'mock-key.pem'), cert: readFileSync(dir + 'mock-cert.pem') }, (req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    const entry = { at: new Date().toISOString(), path: req.url, token_ok: req.headers['x-shopify-access-token'] === TOKEN }
    state.log.push(entry)
    if (!entry.token_ok) return send(401, { errors: 'bad token' })
    if (!/^\/admin\/api\/2025-10\/graphql\.json$/.test(req.url)) return send(404, { errors: 'not found' })
    let q
    try { q = JSON.parse(body) } catch { return send(400, { errors: 'bad json' }) }
    entry.query = q.variables?.q
    if (/^\s*mutation/i.test(q.query ?? '')) { entry.mutation = true; return send(200, { errors: [{ message: 'mock refuses mutations' }] }) }
    const mode = state.mode
    if (/currentAppInstallation/.test(q.query ?? '')) {
      entry.kind = 'scopes'
      const handles = ['read_orders', 'read_products', ...(mode === 'all_orders' ? ['read_all_orders'] : [])]
      return send(200, { data: { currentAppInstallation: { accessScopes: handles.map((handle) => ({ handle })) } } })
    }
    if (/\borders\s*\(/.test(q.query ?? '')) {
      entry.kind = 'orders'
      entry.after = q.variables?.after ?? null
      if (mode === 'orders_error') return send(200, { errors: [{ message: 'Throttled (mock)', extensions: { code: 'THROTTLED' } }] })
      if (mode !== 'ok' && mode !== 'all_orders') return send(200, denied('orders', 'read_orders'))
      const m = /^processed_at:>='([^']+)' processed_at:<'([^']+)' test:false -status:cancelled$/.exec(entry.query ?? '')
      if (!m) return send(200, { errors: [{ message: `mock: unexpected orders search ${entry.query}` }] })
      const inRange = ORDERS.filter((o) => o.processedAt >= m[1] && o.processedAt < m[2])
      const from = entry.after ? Number(entry.after) : 0
      const nodes = inRange.slice(from, from + PAGE)
      const more = from + PAGE < inRange.length
      return send(200, { data: { orders: { pageInfo: { hasNextPage: more, endCursor: more ? String(from + PAGE) : null }, nodes } } })
    }
    if (/shopifyqlQuery/.test(q.query ?? '')) {
      entry.kind = 'shopifyql'
      if (mode === 'ok' || mode === 'all_orders' || mode === 'orders_error' || mode === 'orders_denied') return send(200, denied('shopifyqlQuery', 'read_reports'))
      if (mode === 'parse_error') return send(200, { data: { shopifyqlQuery: { parseErrors: ["Unexpected token 'SHOW' (mock)"], tableData: null } } })
      const m = /^FROM sales SHOW total_sales WHERE pos_location_name = 'Central Market \(Kiosk\)' TIMESERIES hour SINCE (\d{4}-\d{2}-\d{2}) UNTIL (\d{4}-\d{2}-\d{2})$/.exec(entry.query ?? '')
      if (!m) return send(200, { data: { shopifyqlQuery: { parseErrors: [`mock: unexpected query ${entry.query}`], tableData: null } } })
      return send(200, { data: { shopifyqlQuery: { parseErrors: [], tableData: { columns: [{ name: 'hour', dataType: 'HOUR_TIMESTAMP' }, { name: 'total_sales', dataType: 'MONEY' }], rows: qlRows(m[1]) } } } })
    }
    return send(200, { errors: [{ message: 'mock only answers orders and shopifyqlQuery' }] })
  })
})
server.listen(8463, '127.0.0.1')

http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/log') return res.end(JSON.stringify({ log: state.log }))
    if (req.url === '/mode') { state.mode = JSON.parse(body || '{}').mode ?? 'ok'; return res.end('{}') }
    if (req.url === '/reset') { state.log = []; state.mode = 'ok'; return res.end('{}') }
    res.end('{}')
  })
}).listen(8464, '127.0.0.1')
console.log('mock shopify (orders + shopifyql) on https://localhost:8463 (control :8464)')
