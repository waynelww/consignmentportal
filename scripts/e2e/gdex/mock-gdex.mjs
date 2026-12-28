// A fake GDEX myopenapi for local tests. Loopback only; nothing here talks to GDEX.
// Used by scripts/test-gdex-db.ts (in-process) and scripts/e2e/gdex/run.mjs.
//
//   node scripts/e2e/gdex/mock-gdex.mjs 8603     (standalone)
//
// The app reaches it through GDEX_BASE_URL=http://127.0.0.1:<port>/api/demo/prime (honoured only
// for localhost). Every request must carry the two GDEX headers with the expected FAKE values,
// (ApiToken + Subscription-Key), otherwise 401 (so a test proves they are sent). /ctl/* steers it:
//   GET  /ctl/state                → { calls, shipments, cfg }
//   POST /ctl/set  { createMode: 'ok'|'timeout'|'fail'|'ok_after_timeout', pdfMode: 'binary'|'base64'|'fail',
//                    status: { <CN>: 'Pending'|'Picked Up'|'In Transit'|'Delivered' }, today: 'YYYY-MM-DD',
//                    deny: { <op>: 'apim'|'gdex' }  → that op answers 401 the APIM way or the GDEX way,
//                    missing: [<op>] → that op answers APIM's 404 "Resource not found" (as the demo
//                    GetPostcodeValidity did live on 28 Dec 2026) }
//   POST /ctl/reset
import { createServer } from 'node:http'

export const MOCK_TOKEN = 'mock-gdex-token-FAKE'
export const MOCK_KEY = 'mock-gdex-subkey-FAKE'
export const MOCK_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% mock GDEX consignment note\ntrailer << /Root 1 0 R >>\n%%EOF\n')

// GDEX's real paths (developer portal, 28 Dec 2026). The old names (GetPostcodeValidity, CancelPickUp)
// are not here, so a client still calling them gets APIM's 404, as live.
const OPS = new Set(['GetPostCodeLocation', 'GetPickupDateListing', 'GetAvailablePickUpTimeSlots', 'CreateRCShipment', 'GetConsignmentNotePDF', 'GetShipmentStatusDetail', 'CancelConsignment', 'CancelPickup'])
// Postcode → [city, state] the mock knows; anything else 5-digit is valid with no city.
const POSTCODES = { '50450': ['Kuala Lumpur', 'Kuala Lumpur'], '47301': ['Petaling Jaya', 'Selangor'], '10200': ['George Town', 'Pulau Pinang'] }

export function startMockGdex(port = 0, opts = {}) {
  const token = opts.token ?? MOCK_TOKEN
  const key = opts.key ?? MOCK_KEY
  const fresh = () => ({ createMode: 'ok', pdfMode: 'binary', status: {}, today: opts.today ?? null, deny: {}, missing: [], cascade: true })
  let seq = 0 // never reset: a CN is never handed out twice (as at GDEX)
  let cfg = fresh()
  let calls = []
  let shipments = [] // { cn, orderID, pickupReferenceNo, pickupDate, cancelled, pickupCancelled, body }

  const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
  const ok = (res, r) => send(res, 200, { s: 'success', r, e: '' })
  const mytToday = () => cfg.today ?? new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
  const fail = (res, e) => send(res, 200, { s: 'fail', r: null, e })
  const days = () => {
    const base = cfg.today ? new Date(`${cfg.today}T00:00:00Z`) : new Date(Date.now() + 8 * 3600_000)
    return [1, 2, 3, 4, 5].map((d) => new Date(base.getTime() + d * 86_400_000).toISOString().slice(0, 10)).map((d) => `${d}T00:00:00`)
  }
  const find = (id) => shipments.find((s) => s.cn === id) ?? shipments.find((s) => s.orderID === id && !s.cancelled)

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString()
    const body = raw ? (() => { try { return JSON.parse(raw) } catch { return raw } })() : null

    if (url.pathname === '/ctl/state') return send(res, 200, { calls, shipments, cfg })
    if (url.pathname === '/ctl/reset') { cfg = fresh(); calls = []; shipments = []; return send(res, 200, { ok: true }) }
    if (url.pathname === '/ctl/set') { cfg = { ...cfg, ...body, status: { ...cfg.status, ...(body?.status ?? {}) }, deny: body?.deny ?? cfg.deny, missing: body?.missing ?? cfg.missing }; return send(res, 200, { ok: true, cfg }) }

    const m = url.pathname.match(/^\/api\/(demo\/)?prime\/(\w+)(?:\/([^/]+))?$/)
    const op = m?.[2]
    const seg = m?.[3] ? decodeURIComponent(m[3]) : null
    const headerOk = req.headers.apitoken === token && req.headers['subscription-key'] === key
    const rec = { op: op ?? url.pathname, seg, method: req.method, query: Object.fromEntries(url.searchParams), headersOk: headerOk, at: new Date().toISOString(), status: null }
    calls.push(rec)
    res.on('finish', () => { rec.status = res.statusCode })
    if (!headerOk) return send(res, 401, { statusCode: 401, message: 'Access denied due to invalid subscription key. Make sure to provide a valid key for an active subscription.' })
    if (!op || !OPS.has(op) || cfg.missing.includes(op)) return send(res, 404, { statusCode: 404, message: 'Resource not found' })
    if (cfg.deny[op] === 'apim') return send(res, 401, { statusCode: 401, message: 'Access denied due to invalid subscription key. Make sure to provide a valid key for an active subscription.' })
    if (cfg.deny[op] === 'gdex') return send(res, 401, { s: 'fail', r: null, e: '401 Access Denied' })
    const q = Object.fromEntries(url.searchParams)

    switch (op) {
      case 'GetPostCodeLocation': {
        if (!seg) return send(res, 404, { statusCode: 404, message: 'Resource not found' })
        if (!/^\d{5}$/.test(seg) || seg === '00000') return send(res, 200, { s: 'fail', r: { results: 'invalid', city: [], state: '', message: '' }, e: 'Invalid Postcode' })
        const [city, state] = POSTCODES[seg] ?? [null, null]
        return ok(res, { results: 'valid', city: city ? [city] : [], state: state ?? '', message: '' })
      }
      case 'GetPickupDateListing':
        return q.postcode === '00000' ? fail(res, 'Postcode not served') : ok(res, days())
      case 'GetAvailablePickUpTimeSlots':
        return ok(res, ['09:00 - 12:00', '13:00 - 17:00'])
      case 'CreateRCShipment': {
        if (req.method !== 'POST') return send(res, 405, { message: 'POST only' })
        if (cfg.createMode === 'fail') return fail(res, 'Sender postcode not served for pickup')
        const n = ++seq
        const cn = `MYMOCK${String(100000 + n)}`
        const rec = { cn, orderID: body?.orderID ?? null, pickupReferenceNo: `PU${n}`, pickupDate: body?.pickupDate ?? null, cancelled: false, pickupCancelled: false, body: { ...body, senderAddress1: body?.senderAddress1 ? '[seen]' : null } }
        if (cfg.createMode === 'timeout') return // never answers: the client times out
        if (cfg.createMode === 'ok_after_timeout') { shipments.push(rec); return } // booked at GDEX, but the answer never arrives
        shipments.push(rec)
        return ok(res, { ConsignmentNumber: cn, pickupReferenceNo: rec.pickupReferenceNo, pickupDate: `${rec.pickupDate}T00:00:00` })
      }
      case 'GetConsignmentNotePDF': {
        if (!find(q.consignmentNo)) return fail(res, 'Consignment not found')
        if (cfg.pdfMode === 'fail') return fail(res, 'PDF not ready')
        if (cfg.pdfMode === 'base64') return ok(res, MOCK_PDF.toString('base64'))
        res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(MOCK_PDF)
      }
      case 'GetShipmentStatusDetail': {
        const s = find(q.consignmentNumber)
        if (!s) return fail(res, 'No record found')
        const st = s.cancelled ? 'Cancelled' : cfg.status[s.cn] ?? 'Pending'
        return ok(res, { consignmentNumber: s.cn, latestEnumStatus: st.replace(/\s+/g, ''), latestConsignmentNoteStatus: st, cnDetailStatusList: [{ consignmentNoteStatus: st, dateScan: new Date().toISOString() }] })
      }
      case 'CancelConsignment': {
        if (req.method !== 'PUT') return send(res, 405, { message: 'PUT only' })
        const s = shipments.find((x) => x.cn === q.consignmentNumber)
        if (!s) return fail(res, 'Consignment not found')
        if ((cfg.status[s.cn] ?? 'Pending') !== 'Pending') return fail(res, 'Only Pending consignments can be cancelled')
        s.cancelled = true
        // As at GDEX (live sandbox 28 Dec 2026): cancelling the CN also cancels a pickup dated tomorrow
        // onward, and a CancelPickup after it answers 400 "Pick-up already cancelled.". cascade:false = old way.
        if (cfg.cascade && s.pickupDate && s.pickupDate > mytToday()) s.pickupCancelled = true
        return ok(res, 'Cancelled')
      }
      case 'CancelPickup': {
        if (req.method !== 'PUT') return send(res, 405, { message: 'PUT only' })
        const s = shipments.find((x) => x.pickupReferenceNo === q.pickupNumber)
        if (!s) return fail(res, 'Pickup not found')
        if (s.pickupCancelled) return send(res, 400, { s: 'fail', r: null, e: 'Pick-up already cancelled.' })
        if (!s.pickupDate || s.pickupDate <= mytToday()) return fail(res, 'Only pick-ups scheduled for tomorrow onward can be cancelled. Please contact GDEX customer service.')
        s.pickupCancelled = true
        return ok(res, 'Pickup cancelled')
      }
    }
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const p = server.address().port
    resolve({ port: p, base: `http://127.0.0.1:${p}/api/demo/prime`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }) })
  }))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startMockGdex(Number(process.argv[2] ?? 8603)).then((m) => console.log(`mock GDEX on ${m.base}`))
}
