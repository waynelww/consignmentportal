// LOCAL TEST ONLY: a stand-in for the Flexship portal, built from lib/flexship/fixtures/.
// Made-up orders. Listens on 127.0.0.1 only. Logs every request so the E2E can prove the tracker
// only signs in, searches, opens pages and signs out (no other POST, no clicks on anything else).
//   :8555  the "portal"      (FLEXSHIP_BASE_URL=http://127.0.0.1:8555)
//   :8556  control: POST /expire (forget every session, like Flexship timing one out), POST /mode {"mode":"ok"|"changed"|"captcha"|"bounce"}, GET /log, POST /clearlog,
//          POST /slow {"method":"GET","route":"account/order","ms":1500,"times":1} (answer late, like
//          the real portal on a bad day; times -1 = always; {} clears)
//          POST /shipped {"#27802":"630000000002"} (those orders show Stock Out with that J&T no; {} clears)
//          POST /tracking {"630000000002":"tracking-changed.html"|"http500"} (a parcel's tracking page; {} clears)
//          POST /errorlog {"9027812":"error-log-product-not-found.html"} (one order's filtered error log; {} = defaults)
//          POST /market {"576461413000007001":"#27801"} (a TikTok / Shopee order found by its Marketplace Order ID:
//          shown as a copy of that fixture row, with this Marketplace Order ID; {} clears)
// The Marketplace Order Error Log is read per order (filter_marketplace_order_id=<Shopify numeric id>):
// by default 7092302577972 and 9027812 (a #28083-like order) have 7 "Product not found" rows, 9027805 one
// (PKOLO MEE), 9027806 "Await payment status", 9027813/9027899/9027801 one POS "Location ID not match
// orders" row; any other order: "No results!".
// Shaped like the real portal (18 Dec 2026): route=account/login is only a Merchant / Supplier /
// Dropshipper chooser; the merchant form is at account/login/getForm&type=1&merchant=1 (email,
// password, hidden code + redirect, action="" → posts to the same address). The Delivery Order
// page (account/order) has no filter form: it is searched by GET with filter_reference_no, and
// only "#<no>" finds an order. "bounce" mode: the sign-in POST looks fine but the session is not
// kept, so the account page goes back to sign-in.
import http from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const FX = path.resolve(here, '../../../lib/flexship/fixtures')
const fx = (f) => readFileSync(path.join(FX, f), 'utf8')
const USER = process.env.MOCK_FLEXSHIP_USER
const PASS = process.env.MOCK_FLEXSHIP_PASS
if (!USER || !PASS) { console.error('MOCK_FLEXSHIP_USER / MOCK_FLEXSHIP_PASS required'); process.exit(1) }

let mode = 'ok'
let slow = null // { method, route, ms, times }
const sessions = new Set()
const log = []

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(body)
}
const cookieOf = (req) => (String(req.headers.cookie ?? '').match(/FLEXSID=([a-z0-9]+)/) ?? [])[1]

function orderList(ref) {
  if (mode === 'changed') return fx('order-list-changed.html')
  // Like the live portal (21 Dec): each order is two <tr>, the columns and then a one-cell detail
  // row with "Reference No: #…" and "Seller SKU - KB-8B (1)". #27804 (Insufficient Stock) has
  // KB-8B (1): the case and "Stuck on stock" must name it. The two rows travel together.
  const html = fx('order-list.html')
  if (!ref) return html
  const rows = html.match(/<tr data-ref="[^"]*">[\s\S]*?<\/tr>(?:\s*<tr><td colspan="8">[\s\S]*?<\/tr>)?/g) ?? []
  // Like the real portal: the reference no is stored WITH the "#", so "27801" finds nothing.
  const keep = rows.filter((r) => r.includes(`data-ref="${ref}"`))
  // Like the real portal: a search that finds nothing has NO results table, only a sentence.
  if (!keep.length) return fx('order-list-none.html')
  let out = html
  for (const r of rows) if (!keep.includes(r)) out = out.replace(r, '')
  const awb = shipped[ref]
  if (awb) {
    // Plain text-left cells (the status may sit in a <span class="order_status …">): AWB is the
    // 1st, the status the 6th. Show the order as handed to J&T.
    for (const r of keep) {
      let i = 0
      const moved = r.replace(/(<td class="text-left">)((?:<span class="order_status[^"]*">)?[^<]*(?:<\/span>)?)(<\/td>)/g, (m, a, v, b) => {
        i++
        if (i === 1) return a + awb + b
        if (i === 6) return a + 'Stock Out' + b
        return m
      })
      out = out.replace(r, moved)
    }
  }
  return out
}

/** The Delivery Order list searched by Marketplace Order ID (TikTok / Shopee orders): a copy of one
 *  fixture order's two rows, with its own DO number, reference and Marketplace Order ID. */
let market = {}
function marketOrderList(id) {
  const ref = market[id]
  if (!ref) return fx('order-list-none.html')
  const html = fx('order-list.html')
  const rows = html.match(/<tr data-ref="[^"]*">[\s\S]*?<\/tr>(?:\s*<tr><td colspan="8">[\s\S]*?<\/tr>)?/g) ?? []
  const mine = rows.find((r) => r.includes(`data-ref="${ref}"`))
  if (!mine) return fx('order-list-none.html')
  const tail = id.slice(-4)
  const moved = mine
    .replace(/DO-\d+/, `DO-7${tail}`)
    .replace(/Reference No: #\d+/, `Reference No: #MK${tail}`)
    .replace(/Marketplace Order ID: #\w+/, `Marketplace Order ID: #${id}`)
  let out = html
  for (const r of rows) out = out.replace(r, r === mine ? moved : '')
  return out
}

const NOT_FOUND = 'Product not found in the product management'
const ERRORLOG_DEFAULT = {
  '7092302577972': 'error-log-product-not-found.html',
  '9027812': 'error-log-product-not-found.html', // #27812, #28083-like: its 7 real SKUs not found
  '9027805': [['PKOLO MEE', NOT_FOUND]],
  '9027806': [['-', 'Await payment status']],
  '9027813': 'error-log-pos.html', // #27813: only a POS sale row ("Location ID not match orders")
  '9027899': 'error-log-pos.html',
  '9027801': 'error-log-pos.html',
}
let ERRORLOG = { ...ERRORLOG_DEFAULT }
/** One entry of the REAL filtered error log (two <tr>: the 5 cells, then "Comments : …"). */
function errorLogEntry(i, id, sku, comment) {
  const skuHtml = sku && sku !== '-' ? `<br><b><small>Affected by SKU</small></b><br><span class="label label-primary">${sku}</span>` : ''
  return `<tr><td class="text-left"><input type="checkbox" name="selected[]" value="${174300 + i}" /> ${174300 + i}</td>`
    + `<td class="text-left"><img src="image/catalog/marketplace/shopify.png" /> SHOPIFY <br> <span class="label label-danger">${id}</span></td>`
    + `<td class="text-left"><b><small>AGENT </small></b><br><span class="label label-default">Xocks Shopify</span>${skuHtml}</td>`
    + `<td class="text-left"><i class="fa fa-times" style="color:red;"></i> <i class="fa fa-question-circle"></i><br> Date Added <br><span class="label label-default">2026-12-19 14:${String(17 + i).padStart(2, '0')}:19</span></td>`
    + `<td class="text-right"><button type="button" class="btn btn-danger"><i class="fa fa-trash-o"></i></button></td></tr>`
    + `<tr><td class="text-left" colspan="5"><b><small>Comments : </small></b>${comment}</td></tr>`
}
/** One order's filtered error log: a fixture file, or rows [Affected by SKU, Comments] (all Fail). */
function errorLog(id) {
  const f = id && ERRORLOG[id]
  if (Array.isArray(f)) {
    const tr = f.map(([sku, c], i) => errorLogEntry(i, id, sku, c)).join('')
    return fx('error-log-empty.html').replace(/<tbody>[\s\S]*<\/tbody>/, `<tbody>${tr}</tbody>`)
  }
  // The fixtures carry 7092302577972 in their Marketplace Order ID column: show the asked id.
  return f ? fx(f).replaceAll('7092302577972', id) : fx('error-log-empty.html')
}

const TRACKING_DEFAULT = { '630000000003': 'tracking.html' }
let TRACKING = { ...TRACKING_DEFAULT }
let shipped = {}

const portal = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const route = url.searchParams.get('route') ?? ''
    // Log without the password.
    log.push({ method: req.method, route, ref: url.searchParams.get('filter_reference_no') ?? url.searchParams.get('filter_marketplace_order_id') ?? null, ua: req.headers['user-agent'] ?? '', cookie: !!cookieOf(req), at: Date.now() })
    if (slow && slow.times !== 0 && (!slow.method || slow.method === req.method) && (!slow.route || slow.route === route)) {
      if (slow.times > 0) slow.times--
      return setTimeout(() => { try { handle(req, res, url, route, body) } catch { /* client gave up */ } }, slow.ms)
    }
    handle(req, res, url, route, body)
  })
})

function handle(req, res, url, route, body) {
  {
    const sid = cookieOf(req)
    const signedIn = sid && sessions.has(sid)

    if (route === 'account/login') {
      // Only the account-type chooser (no form here).
      if (signedIn) return send(res, 302, '', { location: '/index.php?route=account/account' })
      return send(res, 200, fx('login-chooser.html'))
    }
    if (route === 'account/login/getForm') {
      if (req.method === 'POST') {
        const f = new URLSearchParams(body)
        if (url.searchParams.get('type') === '1' && f.get('email') === USER && f.get('password') === PASS && f.get('code') === 'mc-4821' && f.has('redirect')) {
          const id = Math.random().toString(36).slice(2)
          if (mode !== 'bounce') sessions.add(id) // bounce: cookie set, but the server forgets the session
          return send(res, 302, '', { location: '/index.php?route=account/account', 'set-cookie': `FLEXSID=${id}; Path=/; HttpOnly` })
        }
        return send(res, 200, fx('login-bad.html'))
      }
      if (signedIn) return send(res, 302, '', { location: '/index.php?route=account/account' })
      return send(res, 200, mode === 'captcha' ? fx('login-captcha.html') : fx('login.html'))
    }
    if (route === 'account/logout') {
      if (sid) sessions.delete(sid)
      return send(res, 302, '', { location: '/index.php?route=account/login', 'set-cookie': 'FLEXSID=; Path=/; Max-Age=0' })
    }
    if (route.startsWith('information/order_tracking')) {
      const no = url.searchParams.get('order_tracking_search') ?? ''
      if (TRACKING[no] === 'http500') return send(res, 500, 'Internal Server Error')
      // Like the real page, it hands out a fresh session cookie: a reader that kept it would lose its own.
      return send(res, 200, fx(TRACKING[no] ?? 'tracking-none.html'), { 'set-cookie': `FLEXSID=anon${Math.random().toString(36).slice(2)}; Path=/; HttpOnly` })
    }
    if (!signedIn) return send(res, 302, '', { location: '/index.php?route=account/login' })
    if (req.method !== 'GET') return send(res, 405, 'read-only mock: only GET after sign-in')
    if (route === 'account/account') return send(res, 200, fx('home.html'))
    if (route === 'account/order' && url.searchParams.get('filter_marketplace_order_id')) return send(res, 200, marketOrderList(url.searchParams.get('filter_marketplace_order_id')))
    if (route === 'account/order') return send(res, 200, orderList(url.searchParams.get('filter_reference_no')))
    if (route === 'account/marketplace_order_error_log') return send(res, 200, errorLog(url.searchParams.get('filter_marketplace_order_id')))
    return send(res, 404, 'not found')
  }
}

const control = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/mode') { mode = JSON.parse(body || '{}').mode ?? 'ok'; return res.end(JSON.stringify({ mode })) }
    if (req.url === '/slow') { const b = JSON.parse(body || '{}'); slow = b.ms ? { times: 1, ...b } : null; return res.end(JSON.stringify({ slow })) }
    if (req.url === '/market') { market = JSON.parse(body || '{}'); return res.end(JSON.stringify({ market })) }
    if (req.url === '/shipped') { shipped = JSON.parse(body || '{}'); return res.end(JSON.stringify({ shipped })) }
    if (req.url === '/tracking') { TRACKING = { ...TRACKING_DEFAULT, ...JSON.parse(body || '{}') }; return res.end(JSON.stringify({ tracking: TRACKING })) }
    if (req.url === '/errorlog') { ERRORLOG = { ...ERRORLOG_DEFAULT, ...JSON.parse(body || '{}') }; return res.end(JSON.stringify({ errorlog: ERRORLOG })) }
    if (req.url === '/expire') { const n = sessions.size; sessions.clear(); return res.end(JSON.stringify({ expired: n })) }
    if (req.url === '/log') return res.end(JSON.stringify({ log }))
    if (req.url === '/clearlog') { const l = log.splice(0); return res.end(JSON.stringify({ log: l })) }
    res.statusCode = 404
    res.end('{}')
  })
})

portal.listen(8555, '127.0.0.1')
control.listen(8556, '127.0.0.1', () => console.log('mock Flexship on http://127.0.0.1:8555 (control :8556)'))
