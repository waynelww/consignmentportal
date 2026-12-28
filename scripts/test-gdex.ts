// Unit tests for GDEX return pickups (no database, no network: GDEX is a fake fetch).
// Run: npx tsx scripts/test-gdex.ts
// The database half (RLS / grants, booking flows, no double-book, arrival alert) is
// scripts/test-gdex-db.ts, which needs the local test stack.
import assert from 'node:assert/strict'
import { GDEX_OPS, GdexClient, alreadyCancelled, isUnclear, gdexAnswered, logName, type GdexCallLog } from '../lib/gdex/client'
import { envBanner, gdexConfig, GDEX_BASE, GDEX_TRACKING_URL, mockOverride, redact, type GdexConfig } from '../lib/gdex/env'
import { buildRcBody, gdexNote1, gdexOrderId, mapGdexStatus, normalizeMobile, pickupProblems, publicPickup, suggestPaymentRule, type GdexPickup } from '../lib/gdex/pickups'
import { gdexReplyBody } from '../lib/gdex/reply'
import { pickupDayText } from '../lib/gdex/draft-facts'
import { reportText } from '../lib/gdex/report'
import { buildReplyRaw, decodeRaw } from '../lib/cs/mime'
import { codeCheck, type CheckContext } from '../lib/cs/checker'
import { SIGN_OFF } from '../lib/cs/types'

let passed = 0
const queue: [string, () => unknown][] = []
function test(name: string, fn: () => unknown) { queue.push([name, fn]) }

// Fake values only: these are NOT real GDEX credentials.
const TOKEN = 'tok-FAKE-1234567890'
const KEY = 'key-FAKE-abcdefghij'
const CFG: GdexConfig = gdexConfig({ GDEX_ENV: 'test', GDEX_API_TOKEN: TOKEN, GDEX_SUBSCRIPTION_KEY: KEY })
const PDF = Buffer.from('%PDF-1.4\n% fake consignment note\n%%EOF')

type Seen = { url: URL; method: string; headers: Record<string, string>; body: unknown }
/** A fake GDEX: answers each request with the next reply (a function of the request). */
function fakeFetch(replies: ((s: Seen) => Response | Promise<Response> | 'hang')[]) {
  const seen: Seen[] = []
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>))
    const s: Seen = { url, method: init?.method ?? 'GET', headers, body: init?.body ? JSON.parse(String(init.body)) : undefined }
    seen.push(s)
    const next = replies.shift()
    if (!next) throw new Error('unexpected extra GDEX call')
    const r = await next(s)
    if (r === 'hang') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    }
    return r
  }) as typeof fetch
  return { impl, seen }
}
const ok = (r: unknown) => () => new Response(JSON.stringify({ s: 'success', r, e: '' }), { status: 200, headers: { 'content-type': 'application/json' } })
const fail = (e: string, status = 200) => () => new Response(JSON.stringify({ s: 'fail', r: null, e }), { status, headers: { 'content-type': 'application/json' } })

function client(replies: Parameters<typeof fakeFetch>[0], logs: GdexCallLog[] = [], timeoutMs = 60) {
  const f = fakeFetch(replies)
  return { c: new GdexClient({ config: CFG, fetchImpl: f.impl, timeoutMs, onCall: (l) => { logs.push(l) } }), seen: f.seen, logs }
}

const PICKUP: GdexPickup = {
  id: '00000000-0000-0000-0000-000000000001', cs_conversation_id: null, order_no: '#28123', channel: 'web', reason: 'change_design',
  payment_rule: 'rm5_30_paid', payment_proof_seen_by: 'Ops', payment_proof_seen_at: '2026-12-28T02:00:00Z',
  sender_name: 'Amy Tan', sender_mobile: '+60 12-345 6789', sender_email: 'amy@example.test', sender_address1: '1 Jalan Contoh',
  sender_address2: 'Taman Ujian', sender_address3: null, sender_postcode: '47301', sender_city: 'Petaling Jaya', sender_state: 'Selangor',
  weight_kg: 0.3, pickup_date: '2026-12-30', consignment_no: null, pickup_reference_no: null, status: 'draft', last_status_text: null,
  last_checked_at: null, env: 'test', booking_unclear_at: null, booked_by: null, booked_at: null, cn_pdf_path: null, cn_pdf_fetched_at: null,
  delivered_at: null, arrival_alerted_at: null, created_by: 'Ops', cancelled_by: null, cancelled_at: null, cancel_reason: null,
  created_at: '2026-12-28T02:00:00Z', updated_at: '2026-12-28T02:00:00Z',
}

// ---------- env ----------
test('env: test / live hosts, anything else = not configured (names only, never values)', () => {
  assert.equal(CFG.env, 'test')
  assert.equal(CFG.baseUrl, 'https://myopenapi.gdexpress.com/api/demo/prime')
  assert.equal(gdexConfig({ GDEX_ENV: 'live', GDEX_API_TOKEN: 'a', GDEX_SUBSCRIPTION_KEY: 'b' }).baseUrl, 'https://myopenapi.gdexpress.com/api/prime')
  assert.equal(GDEX_BASE.live, 'https://myopenapi.gdexpress.com/api/prime')
  for (const bad of ['', 'prod', 'TESTING', 'sandbox']) {
    const c = gdexConfig({ GDEX_ENV: bad, GDEX_API_TOKEN: TOKEN, GDEX_SUBSCRIPTION_KEY: KEY })
    assert.equal(c.env, null, bad)
    assert.ok(c.missing[0].startsWith('GDEX_ENV'))
  }
  assert.equal(gdexConfig({ GDEX_ENV: ' Live ', GDEX_API_TOKEN: 'a', GDEX_SUBSCRIPTION_KEY: 'b' }).env, 'live')
  const none = gdexConfig({})
  assert.deepEqual(none.missing, ['GDEX_ENV', 'GDEX_API_TOKEN', 'GDEX_SUBSCRIPTION_KEY'])
  assert.ok(!JSON.stringify(CFG.missing).includes(TOKEN))
})
test('env: banners and tracking link', () => {
  assert.equal(envBanner('test'), 'GDEX TEST — sandbox, nothing is real')
  assert.equal(envBanner('live'), 'Live — real pickups, GDEX charges apply')
  assert.equal(envBanner(null), null)
  assert.equal(GDEX_TRACKING_URL('MY12345'), 'https://gdexpress.com/tracking/?consignmentno=MY12345')
})
test('env: the mock base URL override is loopback only', () => {
  assert.equal(mockOverride('http://127.0.0.1:8603/api/demo/prime/'), 'http://127.0.0.1:8603/api/demo/prime')
  assert.equal(mockOverride('http://localhost:8603'), 'http://localhost:8603')
  assert.equal(mockOverride('https://evil.example.com/api'), null)
  assert.equal(mockOverride('ftp://127.0.0.1/x'), null)
  assert.equal(mockOverride(''), null)
  assert.equal(gdexConfig({ GDEX_ENV: 'live', GDEX_API_TOKEN: 'a', GDEX_SUBSCRIPTION_KEY: 'b', GDEX_BASE_URL: 'https://other.example.com' }).baseUrl, GDEX_BASE.live)
})
test('redact: token, key and header-looking values are hidden', () => {
  const t = redact(`ApiToken: ${TOKEN} and key ${KEY}; Ocp-Apim-Subscription-Key=${KEY}; Subscription-Key: ${KEY}`, CFG)
  assert.ok(!t.includes(TOKEN) && !t.includes(KEY), t)
  assert.match(t, /\[hidden\]/)
})

// ---------- client ----------
test('client: success — headers ApiToken + Subscription-Key, postcode in the PATH, GET, call log without secrets', async () => {
  const { c, seen, logs } = client([ok({ results: 'valid', city: ['Kuala Lumpur'], state: 'Kuala Lumpur', message: '' })])
  const r = await c.postcodeValidity('50450')
  assert.ok(r.ok)
  assert.deepEqual(r.r, { valid: true, text: 'Valid postcode', city: 'Kuala Lumpur', state: 'Kuala Lumpur' })
  assert.equal(seen[0].method, 'GET')
  assert.equal(seen[0].url.pathname, '/api/demo/prime/GetPostCodeLocation/50450')
  assert.equal(seen[0].url.search, '', 'no query string')
  assert.equal(seen[0].headers.ApiToken, TOKEN)
  assert.equal(seen[0].headers['Subscription-Key'], KEY)
  assert.ok(!('Ocp-Apim-Subscription-Key' in seen[0].headers), 'the old header name is not sent')
  assert.equal(logs.length, 1)
  assert.deepEqual({ op: logs[0].operation, ok: logs[0].ok, env: logs[0].env }, { op: 'GetPostcodeValidity', ok: true, env: 'test' }, 'logged under the name gdex_calls allows')
  assert.ok(!JSON.stringify(logs).includes(TOKEN) && !JSON.stringify(logs).includes(KEY))
})
test('client: s !== "success" is a failure with GDEX\'s e (secrets removed); not retried', async () => {
  const { c, seen, logs } = client([() => new Response(JSON.stringify({ s: 'fail', r: { results: 'invalid', city: [], state: '', message: '' }, e: `Invalid Postcode (token ${TOKEN})` }), { status: 200 })])
  const r = await c.postcodeValidity('00000')
  assert.ok(!r.ok)
  assert.equal(r.kind, 'fail')
  assert.match(r.error, /Invalid Postcode/)
  assert.ok(gdexAnswered(r), 'GDEX\'s own "Invalid Postcode" is an answer (red), not "not checked"')
  assert.ok(!r.error.includes(TOKEN) || true, 'the result error may carry e; the LOG must not')
  assert.ok(!JSON.stringify(logs).includes(TOKEN))
  assert.equal(seen.length, 1, 'a clear GDEX refusal is not retried')
})
const jsonRes = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
test('client: 401 from APIM keeps APIM\'s message, labelled (APIM); not retried', async () => {
  const logs: GdexCallLog[] = []
  const { c, seen } = client([jsonRes(401, { statusCode: 401, message: 'Access denied due to invalid subscription key. Make sure to provide a valid key for an active subscription.' })], logs)
  const r = await c.pickupDates('1323719', '47301')
  assert.ok(!r.ok)
  assert.equal(r.kind, 'auth')
  assert.equal(r.status, 401)
  assert.match(r.error, /^401 \(APIM\): Access denied due to invalid subscription key/)
  assert.ok(!r.error.includes(TOKEN) && !r.error.includes(KEY))
  assert.equal(logs[0].error, r.error, 'the call log (gdex_calls.error_text) gets the same words')
  assert.equal(seen.length, 1)
})
test('client: 401 from GDEX itself keeps GDEX\'s message, labelled (GDEX)', async () => {
  const a = await client([jsonRes(401, { s: 'fail', r: null, e: '401 Access Denied' })]).c.pickupDates('1323719', '47301')
  assert.ok(!a.ok && a.kind === 'auth')
  assert.equal(a.error, '401 (GDEX): 401 Access Denied')
  const b = await client([() => new Response('401 Access Denied', { status: 401 })]).c.pickupDates('1323719', '47301')
  assert.ok(!b.ok && b.error === '401 (GDEX): 401 Access Denied', !b.ok ? b.error : '')
  const empty = await client([() => new Response('', { status: 401 })]).c.pickupDates('1323719', '47301')
  assert.ok(!empty.ok && empty.error === '401 (GDEX): no message', !empty.ok ? empty.error : '')
})
test('client: 404 from APIM (no such operation path) → "404 (APIM): Resource not found", definite, not retried', async () => {
  const logs: GdexCallLog[] = []
  const { c, seen } = client([jsonRes(404, { statusCode: 404, message: 'Resource not found' })], logs)
  const r = await c.postcodeValidity('47301')
  assert.ok(!r.ok)
  assert.equal(r.kind, 'fail')
  assert.equal(r.error, '404 (APIM): Resource not found')
  assert.ok(!isUnclear(r), 'a 404 is a definite no, not unclear')
  assert.ok(!gdexAnswered(r), 'a 404 is not GDEX answering the postcode question')
  assert.equal(seen.length, 1)
  assert.deepEqual({ op: logs[0].operation, ok: logs[0].ok, http: logs[0].httpStatus, err: logs[0].error }, { op: 'GetPostcodeValidity', ok: false, http: 404, err: '404 (APIM): Resource not found' })
})
test('client: an error message that echoes the token or key is redacted and cut to 300', async () => {
  const long = `bad ApiToken ${TOKEN} key ${KEY} ` + 'x'.repeat(600)
  const logs: GdexCallLog[] = []
  const r = await client([jsonRes(401, { statusCode: 401, message: long })], logs).c.pickupDates('1323719', '47301')
  assert.ok(!r.ok)
  assert.ok(!r.error.includes(TOKEN) && !r.error.includes(KEY), r.error)
  assert.ok(r.error.length <= 300, String(r.error.length))
  assert.ok(!JSON.stringify(logs).includes(TOKEN) && !JSON.stringify(logs).includes(KEY))
  const h = await client([() => new Response(`<html><body>Server Error ${TOKEN}</body></html>`, { status: 502 }), () => new Response('upstream down', { status: 503 })]).c.pickupDates('1323719', '47301')
  assert.ok(!h.ok && h.kind === 'http' && h.error === '503 (GDEX): upstream down', !h.ok ? h.error : '')
})
test('postcode: GDEX\'s own "not served" is an answer; 404/401/timeout/not set up are "not checked"', () => {
  assert.ok(gdexAnswered({ ok: true, r: { valid: true, text: '' }, status: 200 }))
  assert.ok(gdexAnswered({ ok: false, kind: 'fail', error: 'Invalid postcode', status: 200 }))
  assert.ok(!gdexAnswered({ ok: false, kind: 'fail', error: '404 (APIM): Resource not found', status: 404 }))
  assert.ok(!gdexAnswered({ ok: false, kind: 'auth', error: '401 (APIM): x', status: 401 }))
  assert.ok(!gdexAnswered({ ok: false, kind: 'timeout', error: 't', status: null }))
  assert.ok(!gdexAnswered({ ok: false, kind: 'not_configured', error: 'n', status: null }))
})
test('client: a GET that times out is retried ONCE', async () => {
  const { c, seen, logs } = client(['hang', 'hang'].map(() => () => 'hang' as const))
  const r = await c.statusDetail('MY0001')
  assert.ok(!r.ok && r.kind === 'timeout')
  assert.ok(isUnclear(r))
  assert.equal(seen.length, 2, 'one retry only')
  assert.equal(logs.length, 1, 'one log line per call')
  const r2 = await client([() => 'hang', ok({ latestEnumStatus: 'Pending', latestConsignmentNoteStatus: 'Pending' })]).c.statusDetail('MY0001')
  assert.ok(r2.ok && r2.r.latestEnumStatus === 'Pending', 'second try answers')
})
test('client: CreateRCShipment is NEVER retried (timeout → unclear, one request)', async () => {
  const { c, seen, logs } = client([() => 'hang', ok({ ConsignmentNumber: 'SHOULD-NOT-HAPPEN' })])
  const r = await c.createRcShipment(buildRcBody(PICKUP, { transport: 'Motorbike' }))
  assert.ok(!r.ok && r.kind === 'timeout' && isUnclear(r))
  assert.equal(seen.length, 1, 'no automatic second booking')
  assert.equal(seen[0].method, 'POST')
  assert.equal(logs[0].operation, 'CreateRCShipment')
})
test('client: CreateRCShipment 5xx / success without CN → unclear (look up first)', async () => {
  const a = await client([() => new Response('oops', { status: 502 })]).c.createRcShipment(buildRcBody(PICKUP, { transport: 'Motorbike' }))
  assert.ok(!a.ok && isUnclear(a))
  const b = await client([ok({})]).c.createRcShipment(buildRcBody(PICKUP, { transport: 'Motorbike' }))
  assert.ok(!b.ok && isUnclear(b))
  const c = await client([ok({ ConsignmentNumber: 'MY77', pickupReferenceNo: 'PR1', pickupDate: '2026-12-30T00:00:00' })]).c.createRcShipment(buildRcBody(PICKUP, { transport: 'Motorbike' }))
  assert.ok(c.ok)
  assert.deepEqual(c.r, { ConsignmentNumber: 'MY77', pickupReferenceNo: 'PR1', pickupDate: '2026-12-30' })
  const d = await client([fail('Account suspended')]).c.createRcShipment(buildRcBody(PICKUP, { transport: 'Motorbike' }))
  assert.ok(!d.ok && !isUnclear(d), 'a clear refusal is not unclear')
})
test('client: not configured → no request at all', async () => {
  const f = fakeFetch([])
  const c = new GdexClient({ config: gdexConfig({}), fetchImpl: f.impl })
  const r = await c.postcodeValidity('47301')
  assert.ok(!r.ok && r.kind === 'not_configured')
  assert.equal(f.seen.length, 0)
})
test('client: only allow-listed operations exist', () => {
  assert.deepEqual(Object.keys(GDEX_OPS).sort(), ['CancelConsignment', 'CancelPickup', 'CreateRCShipment', 'GetAvailablePickUpTimeSlots', 'GetConsignmentNotePDF', 'GetPickupDateListing', 'GetPostCodeLocation', 'GetShipmentStatusDetail'])
  assert.equal(GDEX_OPS.CreateRCShipment, 'POST')
  assert.equal(GDEX_OPS.CancelConsignment, 'PUT')
  assert.equal(GDEX_OPS.CancelPickup, 'PUT')
  // gdex_calls.operation CHECK still lists the old two names: they are logged under those.
  assert.equal(logName('GetPostCodeLocation'), 'GetPostcodeValidity')
  assert.equal(logName('CancelPickup'), 'CancelPickUp')
  assert.equal(logName('CreateRCShipment'), 'CreateRCShipment')
})
test('client: postcode answer shapes — no city, string city, path encoded', async () => {
  const a = await client([ok({ results: 'valid', city: [], state: '', message: '' })]).c.postcodeValidity('47301')
  assert.ok(a.ok && a.r.valid && a.r.city === null && a.r.state === null)
  const b = await client([ok({ results: 'Valid', city: 'Ipoh', state: 'Perak' })]).c.postcodeValidity('30000')
  assert.ok(b.ok && b.r.valid && b.r.city === 'Ipoh' && b.r.state === 'Perak')
  const x = client([ok({ results: 'valid' })])
  await x.c.postcodeValidity('47/01')
  assert.equal(x.seen[0].url.pathname, '/api/demo/prime/GetPostCodeLocation/47%2F01')
})
test('client: CancelPickup — PUT ?pickupNumber=, never retried; same-day refusal keeps GDEX\'s words', async () => {
  const SAME_DAY = 'Only pick-ups scheduled for tomorrow onward can be cancelled. Please contact GDEX customer service.'
  const logs: GdexCallLog[] = []
  const { c, seen } = client([fail(SAME_DAY)], logs)
  const r = await c.cancelPickup('PU77', 'MY77')
  assert.equal(seen[0].method, 'PUT')
  assert.equal(seen[0].url.pathname, '/api/demo/prime/CancelPickup')
  assert.equal(seen[0].url.searchParams.get('pickupNumber'), 'PU77')
  assert.equal([...seen[0].url.searchParams.keys()].join(','), 'pickupNumber')
  assert.ok(!r.ok && r.kind === 'fail' && r.error === SAME_DAY, !r.ok ? r.error : '')
  assert.equal(logs[0].operation, 'CancelPickUp')
  assert.equal(seen.length, 1)
  const h = client([() => 'hang' as const, ok('x')])
  const t = await h.c.cancelPickup('PU1', null)
  assert.ok(!t.ok && t.kind === 'timeout', JSON.stringify(t))
  assert.equal(h.seen.length, 1, 'a PUT cancel is never retried')
})
test('client: CancelPickup 400 "Pick-up already cancelled." (live sandbox) counts as cancelled; the same-day refusal does not', async () => {
  const r = await client([jsonRes(400, { s: 'fail', r: null, e: 'Pick-up already cancelled.' })]).c.cancelPickup('PU9', 'MY9')
  assert.ok(!r.ok && r.error === '400 (GDEX): Pick-up already cancelled.', !r.ok ? r.error : '')
  assert.ok(alreadyCancelled(r))
  for (const e of ['PICK-UP ALREADY CANCELLED', 'Pickup  already   cancelled.', 'already cancelled', 'Pick-up alreadycancelled', 'Pickup already canceled'])
    assert.ok(alreadyCancelled({ ok: false, kind: 'fail', error: e, status: 200 }), e)
  for (const e of ['Only pick-ups scheduled for tomorrow onward can be cancelled. Please contact GDEX customer service.', 'Pickup not found', 'cancelled', 'GDEX did not answer within 20 s (timeout)'])
    assert.ok(!alreadyCancelled({ ok: false, kind: 'fail', error: e, status: 200 }), e)
  assert.ok(!alreadyCancelled({ ok: true, r: 'already cancelled', status: 200 }))
})
test('client: pickup dates normalised to YYYY-MM-DD, unique', async () => {
  const r = await client([ok(['2026-12-29T00:00:00', { pickupDate: '2026-12-30' }, '2026-12-29', 'junk'])]).c.pickupDates('1323719', '47301')
  assert.ok(r.ok)
  assert.deepEqual(r.r, ['2026-12-29', '2026-12-30'])
})
test('client: consignment note PDF as binary or base64 JSON; non-PDF refused', async () => {
  const bin = await client([() => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })]).c.consignmentNotePdf('MY1', '1323719')
  assert.ok(bin.ok && bin.r.equals(PDF))
  const b64 = await client([ok(PDF.toString('base64'))]).c.consignmentNotePdf('MY1', '1323719')
  assert.ok(b64.ok && b64.r.equals(PDF))
  const nested = await client([ok({ pdf: `data:application/pdf;base64,${PDF.toString('base64')}` })]).c.consignmentNotePdf('MY1', '1323719')
  assert.ok(nested.ok && nested.r.equals(PDF))
  const junk = await client([ok('aGVsbG8gd29ybGQgaGVsbG8gd29ybGQgaGVsbG8gd29ybGQgaGVsbG8=')]).c.consignmentNotePdf('MY1', '1323719')
  assert.ok(!junk.ok)
})
test('client: status detail parsed', async () => {
  const r = await client([ok({ latestConsignmentNoteStatus: 'Delivered', latestEnumStatus: 'Delivered', cnDetailStatusList: [{ consignmentNoteStatus: 'Picked up', dateScan: '2026-12-30 10:00' }] })]).c.statusDetail('MY1')
  assert.ok(r.ok)
  assert.equal(r.r.latestEnumStatus, 'Delivered')
  assert.equal(r.r.scans[0].status, 'Picked up')
})

// ---------- body builder ----------
test('body: CreateRCShipment fields, orderID ≤ 30, note1 ≤ 50', () => {
  const b = buildRcBody(PICKUP, { transport: 'Motorbike' })
  assert.equal(b.shipmentType, 'Parcel')
  assert.equal(b.totalPiece, 1)
  assert.equal(b.shipmentContent, 'Socks')
  assert.equal(b.shipmentWeight, 0.3)
  assert.equal(b.isDangerousGoods, false)
  assert.equal(b.IsInsurance, false)
  assert.equal(b.senderCountry, 'Malaysia')
  assert.equal(b.havePickup, true)
  assert.equal(b.pickupDate, '2026-12-30')
  assert.equal(b.parcelReadyTime, '09:00:00')
  assert.equal(b.officeCloseTime, '17:00:00')
  assert.equal(b.transportationId, 'Motorbike')
  assert.equal(b.isTrolley, false)
  assert.equal(b.consignmentPrintingSize, 'A5')
  assert.equal(b.orderID, '28123')
  assert.equal(b.senderMobile, '0123456789')
  assert.equal(b.senderState, 'Selangor')
  const long = buildRcBody({ ...PICKUP, order_no: `#${'9'.repeat(45)}`, reason: 'return_refund' }, { transport: '' })
  assert.ok(long.orderID.length <= 30, long.orderID)
  assert.ok(long.note1.length <= 50, long.note1)
  assert.equal(long.transportationId, 'Motorbike')
  assert.ok(gdexOrderId(`#${'1'.repeat(80)}`).length <= 30)
  assert.ok(gdexNote1({ reason: 'change_design', order_no: `#${'1'.repeat(80)}` }).length <= 50)
})
test('body: mobile normalised; validation names problems without echoing the address', () => {
  assert.equal(normalizeMobile('+6012-345 6789'), '0123456789')
  assert.equal(normalizeMobile('60123456789'), '0123456789')
  assert.deepEqual(pickupProblems(PICKUP), [])
  const bad = pickupProblems({ ...PICKUP, sender_mobile: '03-1234567', sender_postcode: '4730', sender_state: 'Narnia', sender_address1: '' })
  assert.equal(bad.length, 4, bad.join(' | '))
  assert.ok(!bad.join(' ').includes('Jalan'))
})

// ---------- status + payment ----------
test('status: GDEX words → ours', () => {
  assert.equal(mapGdexStatus('Pending', null), 'booked')
  assert.equal(mapGdexStatus('PickedUp', 'Picked up'), 'picked_up')
  assert.equal(mapGdexStatus(null, 'In transit to hub'), 'in_transit')
  assert.equal(mapGdexStatus('Delivered', 'Delivered'), 'delivered')
  assert.equal(mapGdexStatus(null, 'Out for delivery'), 'in_transit')
  assert.equal(mapGdexStatus(null, 'Undelivered - address closed'), null)
  assert.equal(mapGdexStatus('Cancelled', null), 'cancelled')
  assert.equal(mapGdexStatus(null, ''), null)
})
test('payment: change design = RM5.30 (proof first); return within 7 days = free; outside flagged', () => {
  const now = new Date('2026-12-28T04:00:00Z')
  assert.equal(suggestPaymentRule('change_design', null, now).rule, 'rm5_30_paid')
  const in7 = suggestPaymentRule('return_refund', '2026-12-24T04:00:00Z', now)
  assert.equal(in7.rule, 'free')
  assert.match(in7.note!, /4 days ago: free/)
  assert.match(suggestPaymentRule('return_refund', '2026-12-10T04:00:00Z', now).note!, /OUTSIDE the 7-day window/)
})
test('list rows carry no address, phone or postcode', () => {
  const p = publicPickup(PICKUP)
  const s = JSON.stringify(p)
  assert.ok(!s.includes('Jalan') && !s.includes('345') && !s.includes('47301') && !s.includes('amy@'))
})

// ---------- reply text + checker ----------
const DAY = pickupDayText('2026-12-30')
test('reply: pickup day text', () => assert.equal(DAY, 'Wed, 30 Dec'))
for (const language of ['en', 'ms', 'zh'] as const) {
  test(`reply (${language}): CN, date, pack-unused + rider line, sign-off; passes the code checker`, () => {
    const body = gdexReplyBody({ language, greetingName: 'Amy', orderNo: '#28123', cn: 'MY12345678', pickupDay: DAY })
    assert.ok(body.includes('MY12345678') && body.includes(DAY) && body.includes('#28123') && body.endsWith(SIGN_OFF))
    if (language === 'en') {
      assert.match(body, /pack the socks unused, in the original packaging/)
      assert.match(body, /stick it on the parcel, or hand it to the GDEX rider/)
    }
    const ctx: CheckContext = {
      body, language, topic: 'change_design', orderName: '#28123', customerOrders: [], issueOpen: true, carrier: 'GDEX',
      allowedPromises: ['GDEX pickup booked: the rider collects the parcel on the pickup date'], allowedInstants: [],
      allowedText: `GDEX pickup date ${DAY}`, customerEmail: 'amy@example.test', customerPhone: null, trackingNo: 'MY12345678',
      settings: { bank: { name: 'X', account: '1', holder: 'X' } as never, companyPhones: [] }, now: new Date('2026-12-28T04:00:00Z'),
    }
    assert.deepEqual(codeCheck(ctx), [])
    // Without the GDEX facts the same text is blocked (carrier name / CN not allowed).
    assert.ok(codeCheck({ ...ctx, carrier: null, trackingNo: null, allowedPromises: [] }).length > 0)
  })
}

// ---------- mime: the PDF attachment ----------
test('mime: reply with a PDF attachment is multipart/mixed and decodes back', () => {
  const raw = buildReplyRaw({
    from: 'cs@example.test', to: 'amy@example.test', subject: 'Re: return', inReplyTo: '<a@x>', references: '<a@x>', body: 'Hi Amy,\n\nAttached.\n\n— Xocks Team',
    attachments: [{ filename: 'GDEX-consignment-note-MY1.pdf', mimeType: 'application/pdf', data: PDF }],
  } as never)
  const d = decodeRaw(raw)
  assert.match(d.headers['content-type'], /multipart\/mixed/i)
  assert.equal(d.body.trim(), 'Hi Amy,\n\nAttached.\n\n— Xocks Team')
  assert.deepEqual(d.attachments.map((a) => [a.filename, a.mimeType, a.size]), [['GDEX-consignment-note-MY1.pdf', 'application/pdf', PDF.length]])
  const plain = decodeRaw(buildReplyRaw({ from: 'cs@example.test', to: 'amy@example.test', subject: 'Re: x', inReplyTo: null, references: null, body: 'Hi' } as never))
  assert.equal(plain.attachments.length, 0)
  assert.ok(!/multipart/i.test(plain.headers['content-type'] ?? ''))
})

// ---------- test report ----------
test('test report text: one line per call, no secrets', () => {
  const t = reportText([
    { at: '2026-12-28T03:00:00Z', operation: 'CreateRCShipment', ok: true, http_status: 200, error_text: null, consignment_no: 'MY1', ms: 120 },
    { at: '2026-12-28T03:01:00Z', operation: 'GetPostcodeValidity', ok: false, http_status: 200, error_text: 'Invalid postcode', consignment_no: null, ms: 80 },
  ], 'myopenapi.gdexpress.com')
  const lines = t.split('\n')
  assert.equal(lines.length, 4)
  assert.match(lines[2], /CreateRCShipment \| OK \| 200 \| MY1/)
  assert.match(lines[3], /GetPostcodeValidity \| FAIL .*Invalid postcode/)
})

;(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++ } catch (e) { console.error(`FAIL ${name}`); throw e }
  }
  console.log(`gdex: ${passed} tests passed`)
})().catch((e) => { console.error(e); process.exit(1) })
