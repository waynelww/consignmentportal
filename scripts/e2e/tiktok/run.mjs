// Full E2E for TikTok Shop orders (/admin/tiktok, /admin/tiktok/<orderId>, /admin/tiktok/settings), on
// the BUILT app, TEST DATA ONLY, NO REAL TIKTOK CALLS:
//   - local Postgres + PostgREST + gateway (scripts/e2e/order-tracker/local-stack.sh), invented users
//   - mock TikTok Shop (mock-tiktok.mjs, :8603) playing the authorize, token and Open API hosts; it
//     checks every sign and records any call outside the read-only list
//   - the app runs with a clean environment (fake app key/secret, TIKTOK_AUTH_BASE / TIKTOK_API_BASE
//     overrides → the mock on loopback http); Seller Center links are caught by the browser, never opened
// Every button on the three pages is pressed at desktop (1280) and phone (390): connect → callback,
// list, tabs, Load more, Older/Newer, search, order page with tracking and copy buttons, rate limit,
// scope not approved, no shop, disconnected + Reconnect, Test connection, Disconnect, missing secret
// (a second app on :3001 without TIKTOK_APP_SECRET), plus access (anon / store owner / event PT),
// console errors, 4xx/5xx, sideways scroll and taps ≥40 px.
//
// Run (after the local stack is up and `scripts/mobile/with-local-env.sh npx next build`):
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   node scripts/e2e/tiktok/run.mjs
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../..')
const require = createRequire(path.join(root, 'package.json'))
const { chromium } = require('playwright')
const { createServerClient } = require('@supabase/ssr')

const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_ANON_KEY
const SERVICE = process.env.LOCAL_SERVICE_KEY
if (!ANON || !SERVICE) { console.error('LOCAL_ANON_KEY / LOCAL_SERVICE_KEY required (local-stack.sh env)'); process.exit(1) }
const PASSWORD = 'local-test-only-123'
const MOCK = 'http://127.0.0.1:8603'
const APP = 'http://localhost:3000'
const APP2 = 'http://localhost:3001'
const APP_KEY = 'mock-app-key'
const APP_SECRET = 'mock-app-secret-not-real'
const SELLER = 'https://seller-my.tiktok.com'
const POS_SECRET = 'local-test-pos-secret-0123456789abcdef'
const idOf = (n) => `5764614130${String(n).padStart(8, '0')}`
const ID1 = idOf(1)
const OLD2 = idOf(901)
const UNKNOWN = '576461413099999999'
// The app's own constants (never typed here).
const consts = JSON.parse(execFileSync('npx', ['tsx', '-e', [
  "import { TABS, statusLabel, MASKED_NOTE } from './lib/tiktok/status'",
  "import { ALL_TIKTOK_KEYS } from './lib/tiktok/token'",
  "process.stdout.write(JSON.stringify({ tabs: TABS.map((t) => ({ key: t.key, label: t.label, labels: t.statuses.map(statusLabel) })), keys: ALL_TIKTOK_KEYS, masked: MASKED_NOTE, label: Object.fromEntries(['IN_TRANSIT','SOMETHING_NEW'].map((s) => [s, statusLabel(s)])) }))",
].join('; ')], { cwd: root, encoding: 'utf8' }))
// A valid event-POS (PT) cookie for an invented event: a PT has no Supabase sign-in.
const POS_EVENT = '11111111-2222-3333-4444-555555555555'
const posCookie = execFileSync('npx', ['tsx', '-e', `import { posToken, posCookieName } from './lib/pos/session'; process.stdout.write(posCookieName('${POS_EVENT}') + '=' + posToken('${POS_EVENT}', 'staff-1', 'hash'))`], { cwd: root, encoding: 'utf8', env: { ...process.env, POS_SESSION_SECRET: POS_SECRET } })

const results = []
const clicks = []
const record = (scope, name, pass, detail = '') => {
  results.push({ scope, name, pass: !!pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${scope} | ${name}${detail ? ` | ${detail}` : ''}`)
}
async function check(scope, name, fn) {
  try {
    const detail = await fn()
    record(scope, name, true, typeof detail === 'string' ? detail : '')
  } catch (e) {
    const lines = String(e?.message ?? e).split('\n')
    const why = lines.slice(1).reverse().find((l) => /intercepts pointer events|not visible|not enabled|not stable|outside of the viewport|waiting for/.test(l))
    record(scope, name, false, lines[0].slice(0, 220) + (why ? ` [${why.trim().slice(0, 200)}]` : ''))
  }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── Local database (service role, local only) ───────────────────────────────────────────────
const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' }
async function rest(p, init = {}) {
  const res = await fetch(`${SUPA}/rest/v1/${p}`, { ...init, headers: { ...svc, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json().catch(() => null)
}
const secrets = async () => Object.fromEntries(((await rest(`hr_secrets?select=key,value&key=in.(${consts.keys.join(',')})`)) ?? []).map((r) => [r.key, r.value]))
/** The two TikTok rows, parsed. */
const rows = async () => { const s = await secrets(); return { tokens: s.tiktok_tokens ? JSON.parse(s.tiktok_tokens) : null, shop: s.tiktok_shop ? JSON.parse(s.tiktok_shop) : null, n: Object.keys(s).length } }
const alerts = async () => (await rest('notifications?select=id,title&reference_type=eq.tiktok_settings')) ?? []
async function resetData() {
  await rest(`hr_secrets?key=in.(${consts.keys.join(',')})`, { method: 'DELETE' })
  // No order-tracker rows for this channel: the order page then shows no "Tracker: … · open in Orders"
  // link (the order tracker E2E covers that link).
  await rest('order_tracking?channel=eq.tiktok', { method: 'DELETE' })
  await rest('notifications?reference_type=eq.tiktok_settings', { method: 'DELETE' })
  await fetch(`${MOCK}/ctl/reset`, { method: 'POST' })
}
const ctl = async (p, body = {}) => (await fetch(`${MOCK}/ctl/${p}`, { method: 'POST', body: JSON.stringify(body) })).json()

async function cookiesFor(email) {
  const jar = new Map()
  const client = createServerClient(SUPA, ANON, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (list) => list.forEach((c) => jar.set(c.name, c.value)) },
  })
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD })
  if (error) throw error
  return [...jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }))
}
const cookieHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join('; ')
async function api(cookies, p, init = {}, base = APP) {
  const cookie = typeof cookies === 'string' ? cookies : cookies ? cookieHeader(cookies) : null
  const res = await fetch(`${base}${p}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) }, redirect: 'manual' })
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch {}
  return { status: res.status, body, text, location: res.headers.get('location') }
}

// ── Processes ───────────────────────────────────────────────────────────────────────────────
const procs = []
async function startApp(port, tiktokEnv) {
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    NEXT_PUBLIC_APP_URL: APP, CRON_SECRET: 'local-test-cron',
    POS_SESSION_SECRET: POS_SECRET, CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef', HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef',
    TIKTOK_APP_KEY: APP_KEY, TIKTOK_AUTH_BASE: MOCK, TIKTOK_API_BASE: MOCK,
    ...tiktokEnv,
  }
  const app = spawn('npx', ['next', 'start', '-p', String(port)], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let log = ''
  app.stdout.on('data', (d) => (log += d))
  app.stderr.on('data', (d) => (log += d))
  app.stop = () => { try { process.kill(-app.pid, 'SIGTERM') } catch {} }
  procs.push(app)
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://localhost:${port}/login`)).status < 500) break } catch {}
    await sleep(1000)
  }
  return () => log
}
function startMock() {
  procs.push(spawn('node', [path.join(here, 'mock-tiktok.mjs')], { env: { PATH: process.env.PATH, MOCK_TIKTOK_APP_KEY: APP_KEY, MOCK_TIKTOK_APP_SECRET: APP_SECRET, MOCK_TIKTOK_REDIRECT: `${APP}/api/tiktok/callback` }, stdio: 'inherit' }))
  return sleep(600)
}

// ── Page helpers ────────────────────────────────────────────────────────────────────────────
const LEAKS = /mock-access-|mock-refresh-|mock-app-secret|ROW_mockcipher/
function watch(page, scope) {
  const w = { console: [], bad: [], leaks: [], allowed: [], expected: [] }
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    const st = t.match(/Failed to load resource: the server responded with a status of (\d+)/)?.[1]
    const i = st ? w.expected.indexOf(Number(st)) : -1
    if (i >= 0) { w.expected.splice(i, 1); return }
    w.console.push(t.slice(0, 200))
  })
  page.on('pageerror', (e) => w.console.push(`pageerror: ${e.message.slice(0, 200)}`))
  trackRequests(page)
  page.on('response', async (r) => {
    const u = r.url()
    if (!u.startsWith(APP) && !u.startsWith(APP2)) return
    if (r.status() >= 400) {
      if (w.allowed.includes(r.status()) && /\/api\/admin\/tiktok\//.test(u)) w.expected.push(r.status())
      else w.bad.push(`${r.status()} ${r.request().method()} ${u.replace(APP, '')}`)
    }
    const type = r.headers()['content-type'] ?? ''
    if (/json|html|text\/x-component/.test(type) && r.status() < 300) {
      const body = await r.text().catch(() => '')
      if (LEAKS.test(body)) w.leaks.push(u.replace(APP, ''))
    }
  })
  /** TikTok errors this step shows on purpose (the page shows them in words). */
  w.allow = (...statuses) => { w.allowed = statuses }
  w.assertClean = async (label) => {
    await check(scope, `${label}: no console errors`, async () => { ok(!w.console.length, w.console.join(' | ')) })
    await check(scope, `${label}: no unexpected 4xx/5xx`, async () => { ok(!w.bad.length, w.bad.join(' | ')) })
    await check(scope, `${label}: no token, cipher or app secret reached the browser`, async () => { ok(!w.leaks.length, w.leaks.join(' | ')) })
    w.console.length = 0; w.bad.length = 0; w.leaks.length = 0; w.allowed = []; w.expected.length = 0
  }
  return w
}
const tid = (page, id) => page.locator(`[data-testid="${id}"]:visible`)
async function toast(page, re, timeout = 30_000) {
  const t = page.locator('[data-sonner-toast]:not([data-e2e-old])').filter({ hasText: re }).last()
  try { await t.waitFor({ state: 'visible', timeout }) } catch {
    const seen = await page.locator('[data-sonner-toast]:not([data-e2e-old])').allTextContents()
    throw new Error(`no toast ${re}; new toasts: ${JSON.stringify(seen)}`)
  }
  return ((await t.textContent()) ?? '').trim()
}
async function dismissToasts(page) {
  await page.evaluate(() => document.querySelectorAll('[data-sonner-toast]').forEach((t) => t.setAttribute('data-e2e-old', '1'))).catch(() => {})
}
// waitForLoadState('networkidle') returns at once after the first load, so count our own API calls.
const inflight = new WeakMap()
function trackRequests(page) {
  inflight.set(page, 0)
  const api = (r) => /\/api\//.test(r.url())
  page.on('request', (r) => { if (api(r)) inflight.set(page, inflight.get(page) + 1) })
  const done = (r) => { if (api(r)) inflight.set(page, Math.max(0, inflight.get(page) - 1)) }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
}
async function settle(page) {
  await page.waitForLoadState('load').catch(() => {})
  await sleep(150)
  for (let quiet = 0, i = 0; quiet < 3 && i < 400; i++) { quiet = (inflight.get(page) ?? 0) === 0 ? quiet + 1 : 0; await sleep(100) }
  await page.getByText('Loading from TikTok…').first().waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
  await page.getByText('Loading…', { exact: true }).first().waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
}
/** Click, record the click, optionally wait for a toast, then let the page settle. */
async function press(page, scope, id, label, re) {
  await dismissToasts(page)
  await tid(page, id).first().click()
  clicks.push(`${scope} · ${label}`)
  const text = re ? await toast(page, re) : ''
  await settle(page)
  return text
}
async function layoutChecks(page, scope, label) {
  await check(scope, `${label}: no sideways scroll`, async () => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    ok(o.sw <= o.iw + 1, `page is ${o.sw}px wide in a ${o.iw}px screen`)
  })
  await check(scope, `${label}: taps ≥40px`, async () => {
    const small = await page.evaluate(() => {
      const roots = [...document.querySelectorAll('div.max-w-6xl, div.max-w-4xl, [role="dialog"]')]
      const out = []
      for (const r of roots) {
        for (const el of r.querySelectorAll('button, a, summary, input, select')) {
          const b = el.getBoundingClientRect()
          if (!b.width || !b.height || getComputedStyle(el).visibility === 'hidden') continue
          if (b.height < 40) out.push(`${(el.textContent || el.getAttribute('data-testid') || el.tagName).trim().slice(0, 30)} ${Math.round(b.height)}px`)
        }
      }
      return out
    })
    ok(!small.length, small.slice(0, 6).join(' | '))
  })
}
const text = async (loc) => ((await loc.first().textContent()) ?? '').trim()
const rowSel = (phone) => (phone ? 'tiktok-card' : 'tiktok-row')
const rowCount = (page, phone) => tid(page, rowSel(phone)).count()
const chips = async (page) => (await tid(page, 'tiktok-status').allTextContents()).map((s) => s.trim())

// ── One full pass at one screen size ────────────────────────────────────────────────────────
const SEARCH = 'POST /order/202309/orders/search'
const DETAIL = 'GET /order/202309/orders'
const TRACKING = 'GET /fulfillment/202309/orders/{id}/tracking'
const REFRESH = 'GET /api/v2/token/refresh'
async function newContext(browser, viewport, phone, cookies) {
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addCookies(cookies)
  // Seller Center is TikTok's real site: the browser answers it locally, so the test never opens it.
  await ctx.route(`${SELLER}/**`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Seller Center (stand-in)</title>' }))
  return ctx
}
async function flow(browser, cookies, viewport, phone) {
  const S = phone ? 'phone 390' : 'desktop 1280'
  await resetData()
  const ctx = await newContext(browser, viewport, phone, cookies.admin)
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP })
  const page = await ctx.newPage()
  const w = watch(page, S)

  // ── Not connected yet ──
  w.allow(409)
  await page.goto(`${APP}/admin/tiktok`)
  await settle(page)
  await check(S, 'orders (not connected): plain error + Go to Settings', async () => {
    ok(/No TikTok shop is connected yet/.test(await text(tid(page, 'tiktok-error-text'))), await text(tid(page, 'tiktok-error-text')))
  })
  await check(S, 'nav: "TikTok orders" next to "Shopee orders"', async () => {
    if (phone) return 'menu is a drawer on phone (checked on desktop)'
    const labels = (await page.locator('nav a, aside a').allTextContents()).map((s) => s.trim())
    const i = labels.indexOf('Shopee orders')
    ok(i >= 0 && labels[i + 1] === 'TikTok orders', labels.slice(Math.max(0, i - 1), i + 3).join(' | '))
    ok(await page.locator('a[href="/admin/tiktok"]').filter({ hasText: 'TikTok orders' }).count() >= 1, 'no nav link')
  })
  await layoutChecks(page, S, 'orders (not connected)')
  await check(S, 'Go to Settings → settings page ("Live shop", redirect URL, no Test/Disconnect yet)', async () => {
    await press(page, S, 'tiktok-error-settings', 'Go to Settings (not connected)')
    await page.waitForURL(/\/admin\/tiktok\/settings/)
    ok(/Not connected/.test(await text(tid(page, 'tiktok-not-connected'))), 'not-connected line')
    ok(/MAIN TikTok Shop login \(not the 012 sub-account\)/.test(await text(tid(page, 'tiktok-not-connected'))), 'main-login hint')
    ok(/http:\/\/localhost:3000\/api\/tiktok\/callback/.test(await text(tid(page, 'tiktok-redirect'))), 'redirect URL shown')
    ok(await tid(page, 'tiktok-test').count() === 0 && await tid(page, 'tiktok-disconnect').count() === 0, 'test/disconnect hidden before connect')
  })
  await check(S, 'Settings says "Live shop" + the TikTok host in use (override → mock, name only)', async () => {
    const t = await text(tid(page, 'tiktok-host'))
    ok(t === 'Live shop · TikTok host: 127.0.0.1:8603', t)
  })
  await layoutChecks(page, S, 'settings (not connected)')
  await w.assertClean('not connected')

  // ── Connect flow (mock authorize → callback) ──
  await check(S, 'Connect TikTok Shop → callback checks state, saves tokens + shop, shows the shop', async () => {
    ok(/Connect TikTok Shop/.test(await text(tid(page, 'tiktok-connect'))), 'button label')
    await press(page, S, 'tiktok-connect', 'Connect TikTok Shop')
    await page.waitForURL(/\/admin\/tiktok\/settings\?tiktok=connected/)
    await settle(page)
    ok(/TikTok shop connected/.test(await text(tid(page, 'tiktok-result'))), 'result')
    const line = await text(tid(page, 'tiktok-connected'))
    ok(/^Connected to Xocks Mock Shop \(7494001122334455\) · since .+ · token renews automatically$/.test(line), line)
    const r = await rows()
    ok(r.n === 2, `rows ${r.n}`)
    ok(/^mock-access-/.test(r.tokens.access_token) && /^mock-refresh-/.test(r.tokens.refresh_token) && r.tokens.status === 'ok', 'tokens saved')
    ok(r.shop.shop_id === '7494001122334455' && r.shop.shop_cipher === 'ROW_mockcipher_MY' && r.shop.shop_name === 'Xocks Mock Shop' && r.shop.region === 'MY' && Date.parse(r.shop.connected_at) > Date.now() - 120_000, JSON.stringify({ ...r.shop, shop_cipher: '…' }))
    ok(Date.parse(r.tokens.access_expires_at) > Date.now() + 6.9 * 86_400_000, `access expiry ~7d (TikTok sends a timestamp): ${r.tokens.access_expires_at}`)
    ok(Date.parse(r.tokens.refresh_expires_at) > Date.now() + 59 * 86_400_000, `refresh expiry ~60d: ${r.tokens.refresh_expires_at}`)
    const s = await ctl('state')
    ok(s.badSigns === 0, 'mock saw a bad sign')
    ok(s.lastShopsToken === r.tokens.access_token, 'shops read with the new token')
  })
  await check(S, 'settings API sends no token, cipher or secret', async () => {
    const r = await api(cookies.admin, '/api/admin/tiktok/settings')
    ok(r.status === 200 && r.body.state === 'connected' && !LEAKS.test(r.text) && !/cipher|access_token|refresh_token/i.test(r.text), r.text.slice(0, 200))
  })
  await layoutChecks(page, S, 'settings (connected)')
  await check(S, 'Dismiss clears the result', async () => {
    await press(page, S, 'tiktok-dismiss', 'Dismiss (connected)')
    ok(await tid(page, 'tiktok-result').count() === 0 && !/tiktok=/.test(page.url()), page.url())
  })
  await check(S, 'Test connection (calls Shops) shows the shop name', async () => {
    const t = await press(page, S, 'tiktok-test', 'Test connection', /TikTok answered: Xocks Mock Shop/)
    ok(/Xocks Mock Shop \(7494001122334455\)/.test(await text(tid(page, 'tiktok-test-result'))), t)
  })
  await check(S, 'token expiring → refreshed automatically (token/refresh, both tokens saved)', async () => {
    const before = await rows()
    await rest('hr_secrets?key=eq.tiktok_tokens', { method: 'PATCH', body: JSON.stringify({ value: JSON.stringify({ ...before.tokens, access_expires_at: new Date(Date.now() + 5 * 60_000).toISOString() }) }) })
    await press(page, S, 'tiktok-test', 'Test connection (refresh)', /TikTok answered/)
    const after = await rows()
    ok(after.tokens.access_token !== before.tokens.access_token && after.tokens.refresh_token !== before.tokens.refresh_token, 'tokens not replaced')
    ok((await ctl('state')).calls[REFRESH] === 1, 'one refresh call')
  })
  await check(S, 'TikTok refuses the access token → one refresh + retry, still works', async () => {
    await ctl('expire-access')
    await press(page, S, 'tiktok-test', 'Test connection (token refused)', /TikTok answered/)
    ok((await ctl('state')).calls[REFRESH] === 2, 'second refresh')
  })
  await check(S, 'scope awaiting review → plain message, stays connected', async () => {
    w.allow(403)
    await ctl('set', { scope: true })
    const t = await press(page, S, 'tiktok-test', 'Test connection (scope not approved)', /not approved this permission/)
    ok(/awaiting review/.test(t), t)
    ok(/Connected to Xocks Mock Shop/.test(await text(tid(page, 'tiktok-connected'))), 'still connected')
    await ctl('set', { scope: false })
  })
  await check(S, 'bad state → plain message + Try again reconnects', async () => {
    await page.goto(`${APP}/api/tiktok/callback?state=forged.state&code=mock-code-x`)
    await page.waitForURL(/tiktok=bad-state/)
    await settle(page)
    ok(/connect link expired/.test(await text(tid(page, 'tiktok-result'))), 'message')
    await press(page, S, 'tiktok-try-again', 'Try again (bad state)')
    await page.waitForURL(/tiktok=connected/)
  })
  await check(S, 'seller denies at TikTok (code=null&error) → "cancelled" + Try again, still connected', async () => {
    await ctl('set', { denyConnect: true })
    await press(page, S, 'tiktok-connect', 'Reconnect (denied at TikTok)')
    await page.waitForURL(/tiktok=cancelled/)
    await settle(page)
    ok(/cancelled/.test(await text(tid(page, 'tiktok-result'))) && await tid(page, 'tiktok-try-again').count() === 1, 'message')
    ok(/Connected to Xocks Mock Shop/.test(await text(tid(page, 'tiktok-connected'))), 'still connected')
    await ctl('set', { denyConnect: false })
  })
  await check(S, 'sign-in lists no shop → "MAIN TikTok Shop login, not the 012 sub-account", nothing replaced', async () => {
    const before = await rows()
    await ctl('set', { noShop: true })
    await press(page, S, 'tiktok-connect', 'Reconnect (no shop for this sign-in)')
    await page.waitForURL(/tiktok=no-shop/)
    await settle(page)
    ok(/MAIN TikTok Shop login, not the 012 sub-account/.test(await text(tid(page, 'tiktok-result'))), await text(tid(page, 'tiktok-result')))
    ok((await rows()).tokens.access_token === before.tokens.access_token, 'tokens replaced')
    await ctl('set', { noShop: false })
  })
  await layoutChecks(page, S, 'settings (result + Try again)')
  await check(S, 'Dismiss (no shop) and Back to orders', async () => {
    await press(page, S, 'tiktok-dismiss', 'Dismiss (no shop)')
    await press(page, S, 'tiktok-back', 'Back to TikTok orders (settings)')
    await page.waitForURL(/\/admin\/tiktok$/)
  })
  await w.assertClean('connect')

  // ── List ──
  await settle(page)
  await check(S, 'list: first 50 orders of the last 15 days, columns right', async () => {
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
    ok(/Created .+ – .+ \(MYT\)/.test(await text(tid(page, 'tiktok-window'))), 'window')
    const t = (await tid(page, rowSel(phone)).first().textContent()) ?? ''
    ok(t.includes(ID1) && t.includes('Z***e') && t.includes('RM') && t.includes('JTMY00001') && t.includes(consts.label.IN_TRANSIT), t.slice(0, 200))
    if (!phone) ok(/Bamboo No-show \(Black, M\) ×2, Crew socks \(White\) ×1 \+1 more/.test(t), `items line: ${t.slice(0, 200)}`)
    ok((await chips(page)).includes(consts.label.SOMETHING_NEW), 'unknown status shown as-is')
    ok(await tid(page, 'tiktok-load-more').count() === 1, 'Load more')
    const b = (await ctl('state')).searchBodies.at(-1)
    ok(b.create_time_lt - b.create_time_ge <= 15 * 86400 + 1, `window ${b.create_time_lt - b.create_time_ge}s`)
  })
  await layoutChecks(page, S, 'orders list')
  await check(S, 'Load more → all 62', async () => {
    await press(page, S, 'tiktok-load-more', 'Load more')
    ok(await rowCount(page, phone) === 62, `rows ${await rowCount(page, phone)}`)
    ok(/All 62 orders/.test(await text(tid(page, 'tiktok-all-loaded'))), 'all loaded')
  })
  for (const t of consts.tabs.filter((x) => x.key !== 'all')) {
    await check(S, `tab ${t.label}: only its statuses`, async () => {
      await press(page, S, `tiktok-tab-${t.key}`, `Tab ${t.label}`)
      const c = await chips(page)
      ok(c.length > 0, 'no rows')
      ok(c.every((x) => t.labels.includes(x)), `${c.join(',')} not in ${t.labels.join(',')}`)
      ok((await tid(page, `tiktok-tab-${t.key}`).getAttribute('aria-selected')) === 'true', 'selected')
    })
  }
  await check(S, 'tab All: back to everything', async () => {
    await press(page, S, 'tiktok-tab-all', 'Tab All')
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
  })
  await check(S, 'Older → previous 15 days (3 orders), then empty, then stops at 90 days', async () => {
    const w0 = await text(tid(page, 'tiktok-window'))
    await press(page, S, 'tiktok-older', 'Older (15–30 days)')
    ok((await text(tid(page, 'tiktok-window'))) !== w0, 'window did not move')
    ok(await rowCount(page, phone) === 3 && new RegExp(idOf(900)).test(await text(tid(page, rowSel(phone)))), `rows ${await rowCount(page, phone)}`)
    await press(page, S, 'tiktok-older', 'Older (30–45 days)')
    ok((await text(tid(page, 'tiktok-empty'))) === 'No TikTok orders in this range.', 'empty state')
    for (let i = 3; i <= 5; i++) await press(page, S, 'tiktok-older', `Older (step ${i})`)
    ok(await tid(page, 'tiktok-older').isDisabled(), 'Older still enabled at 90 days')
    ok(await page.getByText('Goes back 90 days here.').count() === 1, 'note')
  })
  await layoutChecks(page, S, 'orders (empty range)')
  await check(S, 'Newer steps back to the last 15 days', async () => {
    for (let i = 4; i >= 0; i--) await press(page, S, 'tiktok-newer', `Newer (step ${i})`)
    ok(await tid(page, 'tiktok-newer').isDisabled(), 'Newer enabled at step 0')
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
  })
  await check(S, 'search text (buyer name as TikTok shows it / item): filters loaded rows only, says so', async () => {
    await tid(page, 'tiktok-search').fill('z***e')
    await press(page, S, 'tiktok-search-go', 'Search "z***e" (buyer name)')
    ok(await rowCount(page, phone) === 1, `rows ${await rowCount(page, phone)}`)
    ok(/Searching the 50 loaded orders only/.test(await text(tid(page, 'tiktok-search-note'))), await text(tid(page, 'tiktok-search-note')))
    await tid(page, 'tiktok-search').fill('Bamboo')
    await press(page, S, 'tiktok-search-go', 'Search "Bamboo" (item)')
    ok(await rowCount(page, phone) === 1, 'item search')
    await tid(page, 'tiktok-search').fill('nobody-like-this')
    await press(page, S, 'tiktok-search-go', 'Search (no match)')
    ok(/No loaded order matches/.test(await text(tid(page, 'tiktok-empty'))), 'no match')
    await press(page, S, 'tiktok-search-clear', 'Clear search')
    ok(await rowCount(page, phone) === 50, 'cleared')
  })
  await check(S, 'search exact order id → that order from TikTok (even outside the window)', async () => {
    const before = (await ctl('state')).calls[DETAIL] ?? 0
    await tid(page, 'tiktok-search').fill(` ${OLD2} `)
    await press(page, S, 'tiktok-search-go', 'Search exact order id (older order)')
    ok(await rowCount(page, phone) === 1 && new RegExp(OLD2).test(await text(tid(page, rowSel(phone)))), 'row')
    ok(new RegExp(`Order ${OLD2} from TikTok`).test(await text(tid(page, 'tiktok-search-note'))), 'note')
    ok((await ctl('state')).calls[DETAIL] === before + 1, 'detail call')
  })
  await check(S, 'search unknown order id → plain "No TikTok order" + Retry', async () => {
    w.allow(404, 404)
    await tid(page, 'tiktok-search').fill(UNKNOWN)
    await press(page, S, 'tiktok-search-go', 'Search unknown order id')
    ok((await text(tid(page, 'tiktok-error-text'))) === `No TikTok order ${UNKNOWN}`, await text(tid(page, 'tiktok-error-text')))
    await press(page, S, 'tiktok-error-retry', 'Retry (unknown order id)')
    ok(/No TikTok order/.test(await text(tid(page, 'tiktok-error-text'))), 'still')
    await layoutChecks(page, S, 'orders (search error)')
    await press(page, S, 'tiktok-search-clear', 'Clear search (after error)')
  })
  await w.assertClean('list + search')
  await check(S, 'rate limit once → wait + retry, page loads', async () => {
    await ctl('set', { rateLimit: 1 })
    await press(page, S, 'tiktok-tab-completed', 'Tab Completed (rate limited once)')
    ok(await rowCount(page, phone) > 0, 'no rows')
  })
  await check(S, 'rate limit twice → "TikTok is busy, try again in a minute" + Retry works', async () => {
    w.allow(503)
    await ctl('set', { rateLimit: 2 })
    await press(page, S, 'tiktok-tab-all', 'Tab All (rate limited twice)')
    ok((await text(tid(page, 'tiktok-error-text'))) === 'TikTok is busy, try again in a minute.', await text(tid(page, 'tiktok-error-text')))
    await layoutChecks(page, S, 'orders (busy)')
    await press(page, S, 'tiktok-error-retry', 'Retry (busy)')
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
  })
  await check(S, 'scope awaiting review on the list → plain message + Retry works after approval', async () => {
    w.allow(403)
    await ctl('set', { scope: true })
    await press(page, S, 'tiktok-tab-in_transit', 'Tab In transit (scope not approved)')
    ok(/not approved this permission .*awaiting review/.test(await text(tid(page, 'tiktok-error-text'))), await text(tid(page, 'tiktok-error-text')))
    await ctl('set', { scope: false })
    await press(page, S, 'tiktok-error-retry', 'Retry (scope approved)')
    ok(await rowCount(page, phone) > 0, 'rows')
    await press(page, S, 'tiktok-tab-all', 'Tab All (after scope)')
  })
  await w.assertClean('rate limit + scope')

  // ── Order page ──
  await check(S, 'open an order from the list', async () => {
    await tid(page, 'tiktok-open').first().click()
    clicks.push(`${S} · Open order (list)`)
    await page.waitForURL(new RegExp(`/admin/tiktok/${ID1}$`))
    await settle(page)
  })
  await check(S, 'order page: items (SKU, name, qty), totals, payment status, provider, tracking newest first, masked note', async () => {
    const items = await tid(page, 'tiktok-item').allTextContents()
    ok(items.length === 3, `items ${items.length}`)
    ok(/Bamboo No-show/.test(items[0]) && /BN-M/.test(items[0]) && /×2/.test(items[0]), items[0])
    ok(/RM\s?64\.70/.test(await text(tid(page, 'tiktok-total'))), await text(tid(page, 'tiktok-total')))
    ok((await text(tid(page, 'tiktok-payment-status'))) === 'Paid', await text(tid(page, 'tiktok-payment-status')))
    ok((await text(tid(page, 'tiktok-payment'))) === 'Online Banking', 'payment method')
    ok((await text(tid(page, 'tiktok-carrier'))) === 'J&T Express', 'provider')
    ok((await text(tid(page, 'tiktok-tracking-no'))) === 'JTMY00001', 'tracking no')
    const ev = await tid(page, 'tiktok-tracking-event').allTextContents()
    ok(ev.length === 3 && /Parcel delivered/.test(ev[0]) && /Out for delivery/.test(ev[1]) && /picked up/.test(ev[2]), ev.join(' | '))
    ok((await text(tid(page, 'tiktok-masked-note'))) === consts.masked, 'masked note')
    ok(/Z\*\*\*e/.test(await text(tid(page, 'tiktok-recipient'))), 'masked name shown as TikTok gives it')
    const buttons = (await page.locator('div.max-w-4xl button:visible, div.max-w-4xl a:visible').allTextContents()).map((s) => s.trim()).filter(Boolean)
    ok(buttons.join('|') === 'TikTok orders|Copy order id|Copy tracking no|Open in TikTok Seller Center', buttons.join('|'))
  })
  await layoutChecks(page, S, 'order page')
  await check(S, 'Copy order id', async () => {
    await press(page, S, 'tiktok-copy-id', 'Copy order id', /Order id copied/)
    ok((await page.evaluate(() => navigator.clipboard.readText())) === ID1, 'clipboard')
  })
  await check(S, 'Copy tracking no', async () => {
    await press(page, S, 'tiktok-copy-tracking', 'Copy tracking no', /Tracking no copied/)
    ok((await page.evaluate(() => navigator.clipboard.readText())) === 'JTMY00001', 'clipboard')
  })
  await check(S, 'Open in TikTok Seller Center (link only, new tab)', async () => {
    const a = tid(page, 'tiktok-seller-center')
    ok((await a.getAttribute('href')) === `${SELLER}/order/detail?order_no=${ID1}` && (await a.getAttribute('target')) === '_blank', await a.getAttribute('href'))
    const [popup] = await Promise.all([ctx.waitForEvent('page'), a.click()])
    clicks.push(`${S} · Open in TikTok Seller Center`)
    await popup.waitForLoadState().catch(() => {})
    ok(popup.url().startsWith(`${SELLER}/order/detail`), popup.url())
    await popup.close()
  })
  await check(S, 'recipient shown in full when TikTok sends it, no grey note', async () => {
    await ctl('set', { masked: false })
    await page.reload(); await settle(page)
    ok(/Zara Unique/.test(await text(tid(page, 'tiktok-recipient'))) && /Jalan Ujian/.test(await text(tid(page, 'tiktok-recipient'))), 'full')
    ok(await tid(page, 'tiktok-masked-note').count() === 0, 'note shown')
    await ctl('set', { masked: true })
  })
  await check(S, 'unpaid order: no tracking call, Copy tracking no disabled, "Unpaid", details hidden note', async () => {
    const before = (await ctl('state')).calls[TRACKING] ?? 0
    await page.goto(`${APP}/admin/tiktok/${idOf(7)}`); await settle(page)
    ok(await tid(page, 'tiktok-copy-tracking').isDisabled(), 'enabled')
    ok((await text(tid(page, 'tiktok-payment-status'))) === 'Unpaid', 'payment status')
    ok(await tid(page, 'tiktok-masked-note').count() === 1, 'note')
    ok(((await ctl('state')).calls[TRACKING] ?? 0) === before, 'tracking called')
  })
  await check(S, 'shipped order with no events yet → plain line, page still works', async () => {
    await ctl('set', { emptyTracking: true })
    await page.goto(`${APP}/admin/tiktok/${ID1}`); await settle(page)
    ok((await text(tid(page, 'tiktok-tracking-error'))) === 'TikTok has no tracking updates for this order yet.', await text(tid(page, 'tiktok-tracking-error')))
    await ctl('set', { emptyTracking: false })
  })
  await check(S, 'unknown order → plain error + Retry, never blank', async () => {
    w.allow(404, 404)
    await page.goto(`${APP}/admin/tiktok/${UNKNOWN}`); await settle(page)
    ok((await text(tid(page, 'tiktok-error-text'))) === `No TikTok order ${UNKNOWN}`, 'text')
    await press(page, S, 'tiktok-error-retry', 'Retry (order page, unknown)')
    ok(await tid(page, 'tiktok-error').count() === 1, 'error gone?')
  })
  await layoutChecks(page, S, 'order page (error)')
  await check(S, 'Back to TikTok orders (order page)', async () => {
    await press(page, S, 'tiktok-back', 'Back to TikTok orders (order page)')
    await page.waitForURL(/\/admin\/tiktok$/)
  })
  await w.assertClean('order page')

  // ── Disconnected ──
  await check(S, 'refresh token dead → "TikTok disconnected — reconnect" + ONE alert', async () => {
    w.allow(409, 409)
    await ctl('revoke')
    await page.reload(); await settle(page)
    ok(/TikTok disconnected — reconnect/.test(await text(tid(page, 'tiktok-error-text'))), await text(tid(page, 'tiktok-error-text')))
    ok(await tid(page, 'tiktok-error-reconnect').count() === 1, 'Reconnect button')
    const a1 = await alerts()
    const refreshes = (await ctl('state')).calls[REFRESH]
    await page.reload(); await settle(page)
    const a = await alerts()
    // One alert = one in-app notification per admin/ops person; a second page load adds none.
    ok(a.length > 0 && a.length === a1.length && a.every((x) => x.title === 'TikTok Shop disconnected'), `alerts ${a1.length} then ${a.length}`)
    ok((await ctl('state')).calls[REFRESH] === refreshes, 'called TikTok again after Disconnected')
    ok((await rows()).tokens.status === 'disconnected', 'status')
    return `${a.length} notifications (one per admin/ops person)`
  })
  await layoutChecks(page, S, 'orders (disconnected)')
  await check(S, 'settings shows Disconnected — reconnect', async () => {
    await press(page, S, 'tiktok-link-settings', 'Settings (from orders)')
    await page.waitForURL(/\/admin\/tiktok\/settings/)
    ok(/Disconnected — reconnect/.test(await text(tid(page, 'tiktok-disconnected'))), 'line')
    ok(/Reconnect/.test(await text(tid(page, 'tiktok-connect'))), 'button label')
  })
  await layoutChecks(page, S, 'settings (disconnected)')
  await check(S, 'Reconnect (from orders error) → connected again, orders load', async () => {
    await page.goto(`${APP}/admin/tiktok`); await settle(page)
    await press(page, S, 'tiktok-error-reconnect', 'Reconnect (orders error)')
    await page.waitForURL(/tiktok=connected/); await settle(page)
    ok(/Connected to Xocks Mock Shop/.test(await text(tid(page, 'tiktok-connected'))), 'connected')
    ok((await rows()).tokens.status === 'ok', 'status ok')
    await page.goto(`${APP}/admin/tiktok`); await settle(page)
    ok(await rowCount(page, phone) === 50, 'orders back')
  })
  await w.assertClean('disconnected')

  // ── Disconnect ──
  await check(S, 'Disconnect → Cancel keeps it', async () => {
    await page.goto(`${APP}/admin/tiktok/settings`); await settle(page)
    await press(page, S, 'tiktok-disconnect', 'Disconnect (open dialog)')
    ok(await page.locator('[role="dialog"]').count() === 1, 'dialog')
    await layoutChecks(page, S, 'disconnect dialog')
    await press(page, S, 'tiktok-disconnect-cancel', 'Cancel (disconnect)')
    ok(await page.locator('[role="dialog"]').count() === 0 && /Connected to/.test(await text(tid(page, 'tiktok-connected'))), 'still connected')
  })
  await check(S, 'Disconnect → deletes both hr_secrets rows', async () => {
    await press(page, S, 'tiktok-disconnect', 'Disconnect (open dialog again)')
    await press(page, S, 'tiktok-disconnect-confirm', 'Disconnect (confirm)', /TikTok disconnected/)
    ok(await tid(page, 'tiktok-not-connected').count() === 1, 'not connected')
    ok((await rows()).n === 0, 'rows left')
  })
  await w.assertClean('disconnect')
  await check(S, 'mock: only read-only TikTok calls were made, every sign valid, token only in the header', async () => {
    const s = await ctl('state')
    ok(!s.violations.length, s.violations.join(', '))
    ok(s.badSigns === 0, `bad signs ${s.badSigns}`)
    return Object.entries(s.calls).map(([k, v]) => `${k} ${v}`).join(', ')
  })
  await ctx.close()
}

// ── Missing secret (second app: no TIKTOK_APP_SECRET, like a Vercel preview) ─────────────────
async function missingEnvFlow(browser, cookies, viewport, phone) {
  const S = `${phone ? 'phone 390' : 'desktop 1280'} · missing secret`
  const ctx = await newContext(browser, viewport, phone, cookies.admin)
  const page = await ctx.newPage()
  const w = watch(page, S)
  w.allow(409)
  await page.goto(`${APP2}/admin/tiktok`); await settle(page)
  await check(S, 'orders: names the missing variable (never a value), Go to Settings, no crash', async () => {
    ok((await text(tid(page, 'tiktok-error-text'))) === 'TikTok Shop is not set up: TIKTOK_APP_SECRET not set in Vercel.', await text(tid(page, 'tiktok-error-text')))
    ok(await tid(page, 'tiktok-error-reconnect').count() === 0, 'reconnect offered')
  })
  await layoutChecks(page, S, 'orders (missing secret)')
  await check(S, 'Go to Settings → missing secret named, NO Connect / Test buttons', async () => {
    await press(page, S, 'tiktok-error-settings', 'Go to Settings (missing secret)')
    await page.waitForURL(/\/admin\/tiktok\/settings/)
    ok(/TIKTOK_APP_SECRET/.test(await text(tid(page, 'tiktok-missing-env'))), 'named')
    ok(await tid(page, 'tiktok-connect').count() === 0 && await tid(page, 'tiktok-test').count() === 0 && await tid(page, 'tiktok-disconnect').count() === 0, 'buttons shown')
    ok(!new RegExp(APP_KEY).test(await page.content()), 'app key value shown')
  })
  await check(S, 'http API override ignored → open-api.tiktokglobalshop.com', async () => {
    const t = await text(tid(page, 'tiktok-host'))
    ok(t === 'Live shop · TikTok host: open-api.tiktokglobalshop.com', t)
  })
  await layoutChecks(page, S, 'settings (missing secret)')
  await check(S, 'connect route → settings?tiktok=missing-env (no Try again)', async () => {
    const r = await api(cookies.admin, '/api/tiktok/connect', {}, APP2)
    ok(r.status >= 300 && r.status < 400 && /tiktok=missing-env/.test(r.location ?? ''), `${r.status} ${r.location}`)
    await page.goto(`${APP2}/admin/tiktok/settings?tiktok=missing-env`); await settle(page)
    ok(/env vars are missing/.test(await text(tid(page, 'tiktok-result'))) && await tid(page, 'tiktok-try-again').count() === 0, 'message')
    await press(page, S, 'tiktok-dismiss', 'Dismiss (missing secret)')
  })
  await check(S, 'order page: same plain message, Back works', async () => {
    w.allow(409)
    await page.goto(`${APP2}/admin/tiktok/${ID1}`); await settle(page)
    ok(/TIKTOK_APP_SECRET not set in Vercel/.test(await text(tid(page, 'tiktok-error-text'))), await text(tid(page, 'tiktok-error-text')))
    await press(page, S, 'tiktok-back', 'Back to TikTok orders (missing secret)')
    await page.waitForURL(/\/admin\/tiktok$/)
    await settle(page)
  })
  await check(S, 'other admin pages still work', async () => {
    const r = await page.goto(`${APP2}/admin/orders`); await settle(page)
    ok(r && r.status() === 200, String(r?.status()))
  })
  await w.assertClean('missing secret')
  await ctx.close()
}

async function accessChecks(cookies) {
  const S = 'access'
  const pages = ['/admin/tiktok', '/admin/tiktok/settings', `/admin/tiktok/${ID1}`]
  const apis = ['/api/admin/tiktok/orders', `/api/admin/tiktok/orders?id=${ID1}`, `/api/admin/tiktok/orders/${ID1}`, '/api/admin/tiktok/settings', '/api/tiktok/connect']
  for (const p of pages) {
    await check(S, `signed-out: ${p} → /login`, async () => { const r = await api(null, p); ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`) })
    await check(S, `event PT (POS cookie): ${p} → /login`, async () => { const r = await api(posCookie, p); ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`) })
    await check(S, `store owner: ${p} redirected away`, async () => { const r = await api(cookies.store, p); ok(r.status >= 300 && r.status < 400 && !/\/admin\/tiktok/.test(r.location ?? ''), `${r.status} ${r.location}`) })
  }
  for (const p of apis) {
    await check(S, `signed-out: ${p} is 401`, async () => { const r = await api(null, p); ok(r.status === 401, String(r.status)) })
    await check(S, `event PT: ${p} is 401`, async () => { const r = await api(posCookie, p); ok(r.status === 401, String(r.status)) })
    await check(S, `store owner: ${p} is 403`, async () => { const r = await api(cookies.store, p); ok(r.status === 403, String(r.status)) })
  }
  await check(S, 'POST settings (disconnect/test): signed-out 401, PT 401, store owner 403', async () => {
    for (const action of ['disconnect', 'test']) {
      const init = { method: 'POST', body: JSON.stringify({ action }), headers: { 'content-type': 'application/json' } }
      ok((await api(null, '/api/admin/tiktok/settings', init)).status === 401, 'anon')
      ok((await api(posCookie, '/api/admin/tiktok/settings', init)).status === 401, 'pt')
      ok((await api(cookies.store, '/api/admin/tiktok/settings', init)).status === 403, 'store')
    }
  })
  await check(S, 'callback without an admin saves nothing (→ not-admin)', async () => {
    for (const c of [null, posCookie, cookies.store]) {
      const r = await api(c, '/api/tiktok/callback?state=x.y&code=mock-code-123')
      ok(/tiktok=not-admin/.test(r.location ?? ''), `${r.status} ${r.location}`)
    }
    ok((await rows()).n === 0, 'saved')
  })
  await check(S, 'ops manager: settings API is 200', async () => { const r = await api(cookies.ops, '/api/admin/tiktok/settings'); ok(r.status === 200, String(r.status)) })
  await check(S, 'anon key reads no TikTok rows from hr_secrets', async () => {
    const res = await fetch(`${SUPA}/rest/v1/hr_secrets?select=*`, { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } })
    const body = await res.json().catch(() => null)
    ok(!res.ok || (Array.isArray(body) && body.length === 0), `${res.status}`)
  })
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const started = new Date()
  await startMock()
  await resetData()
  const appLog = await startApp(3000, { TIKTOK_APP_SECRET: APP_SECRET })
  const app2Log = await startApp(3001, { TIKTOK_API_BASE: 'http://not-https.example' })
  const cookies = {
    admin: await cookiesFor('tracker-admin@example.test'),
    ops: await cookiesFor('tracker-ops@example.test'),
    store: await cookiesFor('tracker-store@example.test'),
  }
  const browser = await chromium.launch()
  try {
    await accessChecks(cookies)
    // E2E_ONLY=desktop|phone runs one size (for fixing); a full run does both.
    const sizes = [['desktop', { width: 1280, height: 900 }, false], ['phone', { width: 390, height: 844 }, true]].filter(([k]) => !process.env.E2E_ONLY || process.env.E2E_ONLY === k)
    for (const [, vp, phone] of sizes) {
      await flow(browser, cookies, vp, phone)
      await missingEnvFlow(browser, cookies, vp, phone)
    }
    await check('logs', 'app logs hold no token, app secret, cipher, buyer name, phone or address', async () => {
      const log = appLog() + app2Log()
      const hit = log.match(/mock-access-|mock-refresh-|mock-app-secret|ROW_mockcipher|Zara Unique|123334444|Jalan Ujian|Z\*\*\*e|app_secret=/)
      ok(!hit, `found ${hit?.[0]}`)
      return `${log.split('\n').filter((l) => l.includes('[tiktok')).length} [tiktok] lines`
    })
  } finally {
    await browser.close()
    for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} }
    await resetData().catch(() => {})
  }
  const failed = results.filter((r) => !r.pass)
  const lines = [
    `TikTok orders E2E — ${started.toISOString()} — ${results.length - failed.length}/${results.length} passed, ${clicks.length} clicks`,
    ...results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} | ${r.scope} | ${r.name}${r.detail ? ` | ${r.detail}` : ''}`),
    '',
    'Clicks:',
    ...clicks,
  ]
  writeFileSync(path.join(here, 'last-run.txt'), lines.join('\n') + '\n')
  console.log(lines[0])
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} } process.exit(1) })
