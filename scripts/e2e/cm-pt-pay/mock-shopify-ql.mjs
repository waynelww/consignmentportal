// LOCAL TEST ONLY: mock Shopify Admin GraphQL answering the PT pay ShopifyQL query (never real Shopify).
// HTTPS :8463 (self-signed cert from MOCK_CERT_DIR) answers shopifyqlQuery with INVENTED hourly sales and
// refuses any mutation. HTTP :8464 is the control port: GET /log, POST /mode {"mode":"ok"|"parse_error"|"forbidden"}.
import https from 'node:https'
import http from 'node:http'
import { readFileSync } from 'node:fs'

const dir = process.env.MOCK_CERT_DIR.replace(/\/?$/, '/')
const state = { log: [], mode: 'ok' }
const TOKEN = 'mock-token-not-real'
/** MYT hour on a day → the UTC hour stamp Shopify would return. */
const utc = (day, h) => new Date(Date.parse(`${day}T00:00:00Z`) + (h - 8) * 3600_000).toISOString().replace('.000Z', 'Z')
// Invented sales (RM) by MYT day and hour; mixed row shapes on purpose.
const SALES = {
  '2026-12-17': { 11: 250, 14: 150 }, // Thu morning RM400 → +20
  '2026-12-18': { 17: 300.5 }, // Fri evening
  '2026-12-19': { 11: 500, 15: 120, 16: 180, 20: 1100 }, // Sat: overlap RM300 split
  '2026-12-21': { 12: 77.7 }, // Mon morning: nobody rostered
  '2026-12-31': { 11: 600 }, '2027-01-02': { 21: 1200 },
}
function rowsFor(since) {
  const start = Date.parse(`${since}T00:00:00Z`)
  const out = []
  for (const [day, hours] of Object.entries(SALES)) {
    const t = Date.parse(`${day}T00:00:00Z`)
    if (t < start || t > start + 6 * 86400_000) continue
    for (const [h, s] of Object.entries(hours)) out.push({ hour: utc(day, Number(h)), total_sales: s.toFixed(2) })
  }
  return out
}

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
    if (!/shopifyqlQuery/.test(q.query ?? '')) return send(200, { errors: [{ message: 'mock only answers shopifyqlQuery' }] })
    if (state.mode === 'forbidden') return send(403, { errors: [{ message: 'Access denied for shopifyqlQuery field. Required access: `read_reports` access scope.' }] })
    if (state.mode === 'parse_error') return send(200, { data: { shopifyqlQuery: { parseErrors: ["Unexpected token 'SHOW' (mock)"], tableData: null } } })
    const m = /^FROM sales SHOW total_sales WHERE pos_location_name = 'Central Market \(Kiosk\)' TIMESERIES hour SINCE (\d{4}-\d{2}-\d{2}) UNTIL (\d{4}-\d{2}-\d{2})$/.exec(entry.query ?? '')
    if (!m) return send(200, { data: { shopifyqlQuery: { parseErrors: [`mock: unexpected query ${entry.query}`], tableData: null } } })
    return send(200, { data: { shopifyqlQuery: { parseErrors: [], tableData: { columns: [{ name: 'hour', dataType: 'HOUR_TIMESTAMP' }, { name: 'total_sales', dataType: 'MONEY' }], rows: rowsFor(m[1]) } } } })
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
console.log('mock shopify-ql on https://localhost:8463 (control :8464)')
