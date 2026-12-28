// Full E2E for Shopee orders (/admin/shopee, /admin/shopee/<orderSn>, /admin/shopee/settings), on the
// BUILT app, TEST DATA ONLY, NO REAL SHOPEE CALLS:
//   - local Postgres + PostgREST + gateway (scripts/e2e/order-tracker/local-stack.sh), invented users
//   - mock Shopee Open Platform (mock-shopee.mjs, :8602) that checks every sign and records any
//     path outside the read-only list
//   - the app runs with a clean environment (fake partner key, SHOPEE_BASE_URL override → the mock on loopback http)
// Every button on the three pages is pressed at desktop (1280) and phone (390): connect flow, list,
// tabs, Load more, Older/Newer, search, order page with tracking and copy buttons, rate limit,
// disconnected + Reconnect, Disconnect, missing env (a second app on :3001), test banner, plus
// access (anon / store owner / event PT), console errors, 4xx/5xx, sideways scroll and taps ≥40 px.
//
// Run (after the local stack is up and `scripts/mobile/with-local-env.sh npx next build`):
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   node scripts/e2e/shopee/run.mjs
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
const MOCK = 'http://127.0.0.1:8602'
const APP = 'http://localhost:3000'
const APP2 = 'http://localhost:3001'
const PARTNER_KEY = 'mock-partner-key-not-real'
const POS_SECRET = 'local-test-pos-secret-0123456789abcdef'
// The app's own constants (never typed here).
const consts = JSON.parse(execFileSync('npx', ['tsx', '-e', [
  "import { TABS, statusLabel, MASKED_NOTE } from './lib/shopee/status'",
  "import { ALL_SHOPEE_KEYS } from './lib/shopee/store'",
  "process.stdout.write(JSON.stringify({ tabs: TABS.map((t) => ({ key: t.key, label: t.label, labels: t.statuses.map(statusLabel) })), keys: ALL_SHOPEE_KEYS, masked: MASKED_NOTE, label: Object.fromEntries(['SHIPPED','SOMETHING_NEW'].map((s) => [s, statusLabel(s)])) }))",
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
const alerts = async () => (await rest('notifications?select=id,title&reference_type=eq.shopee_settings')) ?? []
async function resetData() {
  await rest(`hr_secrets?key=in.(${consts.keys.join(',')})`, { method: 'DELETE' })
  // No order-tracker rows for this channel: the order page then shows no "Tracker: … · open in Orders"
  // link (the order tracker E2E covers that link).
  await rest('order_tracking?channel=eq.shopee', { method: 'DELETE' })
  await rest('notifications?reference_type=eq.shopee_settings', { method: 'DELETE' })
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
async function startApp(port, shopeeEnv) {
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    NEXT_PUBLIC_APP_URL: APP, CRON_SECRET: 'local-test-cron',
    POS_SESSION_SECRET: POS_SECRET, CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef', HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef',
    SHOPEE_BASE_URL: MOCK, SHOPEE_SELLER_URL: `${MOCK}/seller`,
    ...shopeeEnv,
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
  procs.push(spawn('node', [path.join(here, 'mock-shopee.mjs')], { env: { PATH: process.env.PATH, MOCK_SHOPEE_PARTNER_KEY: PARTNER_KEY }, stdio: 'inherit' }))
  return sleep(600)
}

// ── Page helpers ────────────────────────────────────────────────────────────────────────────
const LEAKS = /mock-access-|mock-refresh-|mock-partner-key/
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
      if (w.allowed.includes(r.status()) && /\/api\/admin\/shopee\//.test(u)) w.expected.push(r.status())
      else w.bad.push(`${r.status()} ${r.request().method()} ${u.replace(APP, '')}`)
    }
    const type = r.headers()['content-type'] ?? ''
    if (/json|html|text\/x-component/.test(type) && r.status() < 300) {
      const body = await r.text().catch(() => '')
      if (LEAKS.test(body)) w.leaks.push(u.replace(APP, ''))
    }
  })
  /** Shopee errors this step shows on purpose (the page shows them in words). */
  w.allow = (...statuses) => { w.allowed = statuses }
  w.assertClean = async (label) => {
    await check(scope, `${label}: no console errors`, async () => { ok(!w.console.length, w.console.join(' | ')) })
    await check(scope, `${label}: no unexpected 4xx/5xx`, async () => { ok(!w.bad.length, w.bad.join(' | ')) })
    await check(scope, `${label}: no token or partner key reached the browser`, async () => { ok(!w.leaks.length, w.leaks.join(' | ')) })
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
  await page.getByText('Loading from Shopee…').first().waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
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
const rowSel = (phone) => (phone ? 'shopee-card' : 'shopee-row')
const rowCount = (page, phone) => tid(page, rowSel(phone)).count()
const chips = async (page) => (await tid(page, 'shopee-status').allTextContents()).map((s) => s.trim())

// ── One full pass at one screen size ────────────────────────────────────────────────────────
async function flow(browser, cookies, viewport, phone) {
  const S = phone ? 'phone 390' : 'desktop 1280'
  await resetData()
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addCookies(cookies.admin)
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP })
  const page = await ctx.newPage()
  const w = watch(page, S)

  // ── Not connected yet ──
  w.allow(409)
  await page.goto(`${APP}/admin/shopee`)
  await settle(page)
  await check(S, 'orders (not connected): plain error + Go to Settings, test banner', async () => {
    ok(/No Shopee shop is connected/.test(await text(tid(page, 'shopee-error-text'))), await text(tid(page, 'shopee-error-text')))
    ok(await tid(page, 'shopee-test-banner').count() === 1, 'no test banner')
    ok((await text(tid(page, 'shopee-test-banner'))) === "Showing Shopee's test shop, not real orders.", 'banner text')
  })
  await check(S, 'nav: "Shopee orders" in the admin menu', async () => {
    if (phone) return 'menu is a drawer on phone (checked on desktop)'
    ok(await page.locator('a[href="/admin/shopee"]').filter({ hasText: 'Shopee orders' }).count() >= 1, 'no nav link')
  })
  await layoutChecks(page, S, 'orders (not connected)')
  await check(S, 'Go to Settings → settings page', async () => {
    await press(page, S, 'shopee-error-settings', 'Go to Settings (not connected)')
    await page.waitForURL(/\/admin\/shopee\/settings/)
    ok(/Not connected/.test(await text(tid(page, 'shopee-not-connected'))), 'not-connected line')
    ok(/http:\/\/localhost:3000\/api\/shopee\/callback/.test(await text(tid(page, 'shopee-redirect'))), 'redirect URL shown')
    ok(await tid(page, 'shopee-test-banner').count() === 1, 'banner')
    ok(await tid(page, 'shopee-test').count() === 0 && await tid(page, 'shopee-disconnect').count() === 0, 'test/disconnect hidden before connect')
  })
  await check(S, 'Settings shows the Shopee host in use (override → mock, name only)', async () => {
    const t = await text(tid(page, 'shopee-host'))
    ok(t === 'Test (Sandbox) · Shopee host: 127.0.0.1:8602', t)
  })
  await layoutChecks(page, S, 'settings (not connected)')
  await w.assertClean('not connected')

  // ── Connect flow (mock auth_partner → callback) ──
  await check(S, 'Connect Shopee shop → callback saves tokens, shows shop name', async () => {
    ok(/Connect Shopee shop/.test(await text(tid(page, 'shopee-connect'))), 'button label')
    await press(page, S, 'shopee-connect', 'Connect Shopee shop')
    await page.waitForURL(/\/admin\/shopee\/settings\?shopee=connected/)
    await settle(page)
    ok(/Shopee shop connected/.test(await text(tid(page, 'shopee-result'))), 'result')
    const line = await text(tid(page, 'shopee-connected'))
    ok(/Connected to Xocks Test Shop \(777001\) · Test · since .+ · token renews automatically/.test(line), line)
    const s = await secrets()
    ok(/^mock-access-/.test(s.shopee_access_token ?? '') && /^mock-refresh-/.test(s.shopee_refresh_token ?? ''), 'tokens saved')
    ok(s.shopee_shop_id === '777001' && s.shopee_shop_name === 'Xocks Test Shop' && s.shopee_env === 'test', JSON.stringify({ id: s.shopee_shop_id, n: s.shopee_shop_name, e: s.shopee_env }))
    ok(Date.parse(s.shopee_access_expires_at) > Date.now() + 3.5 * 3600_000, `access expiry ~4h: ${s.shopee_access_expires_at}`)
    ok(Date.parse(s.shopee_refresh_expires_at) > Date.now() + 29 * 86_400_000, `refresh expiry ~30d: ${s.shopee_refresh_expires_at}`)
    ok((await ctl('state')).badSigns === 0, 'mock saw a bad sign')
  })
  await check(S, 'settings API sends no token', async () => {
    const r = await api(cookies.admin, '/api/admin/shopee/settings')
    ok(r.status === 200 && r.body.state === 'connected' && !LEAKS.test(r.text), r.text.slice(0, 200))
  })
  await layoutChecks(page, S, 'settings (connected)')
  await check(S, 'Dismiss clears the result', async () => {
    await press(page, S, 'shopee-dismiss', 'Dismiss (connected)')
    ok(await tid(page, 'shopee-result').count() === 0 && !/shopee=/.test(page.url()), page.url())
  })
  await check(S, 'Test connection shows the shop name', async () => {
    const t = await press(page, S, 'shopee-test', 'Test connection', /Shopee answered: Xocks Test Shop/)
    ok(/Xocks Test Shop/.test(await text(tid(page, 'shopee-test-result'))), t)
  })
  await check(S, 'token expiring → refreshed automatically (both tokens saved)', async () => {
    const before = await secrets()
    await rest(`hr_secrets?key=eq.shopee_access_expires_at`, { method: 'PATCH', body: JSON.stringify({ value: new Date(Date.now() + 5 * 60_000).toISOString() }) })
    await press(page, S, 'shopee-test', 'Test connection (refresh)', /Shopee answered/)
    const after = await secrets()
    ok(after.shopee_access_token !== before.shopee_access_token && after.shopee_refresh_token !== before.shopee_refresh_token, 'tokens not replaced')
    ok((await ctl('state')).calls['/api/v2/auth/access_token/get'] === 1, 'one refresh call')
  })
  await check(S, 'Shopee refuses the access token → one refresh + retry, still works', async () => {
    await ctl('expire-access')
    await press(page, S, 'shopee-test', 'Test connection (token refused)', /Shopee answered/)
    ok((await ctl('state')).calls['/api/v2/auth/access_token/get'] === 2, 'second refresh')
  })
  await check(S, 'bad state → plain message + Try again reconnects', async () => {
    await page.goto(`${APP}/api/shopee/callback?state=forged.state&code=mock-code-123&shop_id=777001`)
    await page.waitForURL(/shopee=bad-state/)
    await settle(page)
    ok(/connect link expired/.test(await text(tid(page, 'shopee-result'))), 'message')
    await press(page, S, 'shopee-try-again', 'Try again (bad state)')
    await page.waitForURL(/shopee=connected/)
  })
  await check(S, 'Shopee sends no shop back → "cancelled" + Try again shown', async () => {
    await ctl('set', { denyConnect: true })
    await press(page, S, 'shopee-connect', 'Reconnect (cancelled at Shopee)')
    await page.waitForURL(/shopee=cancelled/)
    await settle(page)
    ok(/cancelled/.test(await text(tid(page, 'shopee-result'))) && await tid(page, 'shopee-try-again').count() === 1, 'message')
    ok(/Connected to Xocks Test Shop/.test(await text(tid(page, 'shopee-connected'))), 'still connected')
    await ctl('set', { denyConnect: false })
  })
  await layoutChecks(page, S, 'settings (result + Try again)')
  await check(S, 'Dismiss (cancelled) and Back to orders', async () => {
    await press(page, S, 'shopee-dismiss', 'Dismiss (cancelled)')
    await press(page, S, 'shopee-back', 'Back to Shopee orders (settings)')
    await page.waitForURL(/\/admin\/shopee$/)
  })
  await w.assertClean('connect')

  // ── List ──
  await settle(page)
  await check(S, 'list: first 50 orders of the last 15 days, columns right', async () => {
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
    ok(/Created .+ – .+ \(MYT\)/.test(await text(tid(page, 'shopee-window'))), 'window')
    const first = tid(page, rowSel(phone)).first()
    const t = (await first.textContent()) ?? ''
    ok(t.includes('251224MOCK0001') && t.includes('zara_unique') && t.includes('RM') && t.includes('SPXMY00001') && t.includes(consts.label.SHIPPED), t.slice(0, 200))
    if (!phone) ok(/Bamboo No-show \(Black, M\) ×2, Crew socks \(White\) ×1 \+1 more/.test(t), 'items line')
    ok((await chips(page)).includes(consts.label.SOMETHING_NEW), 'unknown status shown as-is')
    ok(await tid(page, 'shopee-load-more').count() === 1, 'Load more')
  })
  await layoutChecks(page, S, 'orders list')
  await check(S, 'Load more → all 62, detail batches ≤50', async () => {
    await press(page, S, 'shopee-load-more', 'Load more')
    ok(await rowCount(page, phone) === 62, `rows ${await rowCount(page, phone)}`)
    ok(/All 62 orders/.test(await text(tid(page, 'shopee-all-loaded'))), 'all loaded')
    ok((await ctl('state')).maxDetailBatch <= 50, 'batch > 50')
  })
  for (const t of consts.tabs.filter((x) => x.key !== 'all')) {
    await check(S, `tab ${t.label}: only its statuses`, async () => {
      await press(page, S, `shopee-tab-${t.key}`, `Tab ${t.label}`)
      const c = await chips(page)
      ok(c.length > 0, 'no rows')
      ok(c.every((x) => t.labels.includes(x)), `${c.join(',')} not in ${t.labels.join(',')}`)
      ok((await tid(page, `shopee-tab-${t.key}`).getAttribute('aria-selected')) === 'true', 'selected')
    })
  }
  await check(S, 'tab All: back to everything', async () => {
    await press(page, S, 'shopee-tab-all', 'Tab All')
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
  })
  await check(S, 'Older → previous 15 days (3 orders), then empty, then stops at 90 days', async () => {
    const w0 = await text(tid(page, 'shopee-window'))
    await press(page, S, 'shopee-older', 'Older (15–30 days)')
    ok((await text(tid(page, 'shopee-window'))) !== w0, 'window did not move')
    ok(await rowCount(page, phone) === 3 && /older_1/.test(await text(tid(page, rowSel(phone)))), `rows ${await rowCount(page, phone)}`)
    await press(page, S, 'shopee-older', 'Older (30–45 days)')
    ok(/No Shopee orders in this range/.test(await text(tid(page, 'shopee-empty'))), 'empty state')
    for (let i = 3; i <= 5; i++) await press(page, S, 'shopee-older', `Older (step ${i})`)
    ok(await tid(page, 'shopee-older').isDisabled(), 'Older still enabled at 90 days')
    ok(await page.getByText('Shopee keeps 90 days here.').count() === 1, 'note')
    const calls = (await ctl('state')).calls['/api/v2/order/get_order_list']
    ok(calls >= 8, `list calls ${calls}`)
  })
  await layoutChecks(page, S, 'orders (empty range)')
  await check(S, 'Newer steps back to the last 15 days', async () => {
    for (let i = 4; i >= 0; i--) await press(page, S, 'shopee-newer', `Newer (step ${i})`)
    ok(await tid(page, 'shopee-newer').isDisabled(), 'Newer enabled at step 0')
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
  })
  await check(S, 'search text: filters loaded rows only, says so', async () => {
    await tid(page, 'shopee-search').fill('zara')
    await press(page, S, 'shopee-search-go', 'Search "zara"')
    ok(await rowCount(page, phone) === 1, `rows ${await rowCount(page, phone)}`)
    ok(/Searching the 50 loaded orders only/.test(await text(tid(page, 'shopee-search-note'))), await text(tid(page, 'shopee-search-note')))
    await tid(page, 'shopee-search').fill('Bamboo')
    await press(page, S, 'shopee-search-go', 'Search "Bamboo" (item)')
    ok(await rowCount(page, phone) === 1, 'item search')
    await tid(page, 'shopee-search').fill('nobody-like-this')
    await press(page, S, 'shopee-search-go', 'Search (no match)')
    ok(/No loaded order matches/.test(await text(tid(page, 'shopee-empty'))), 'no match')
    await press(page, S, 'shopee-search-clear', 'Clear search')
    ok(await rowCount(page, phone) === 50, 'cleared')
  })
  await check(S, 'search exact SN → that order from Shopee', async () => {
    const before = (await ctl('state')).calls['/api/v2/order/get_order_detail']
    await tid(page, 'shopee-search').fill('251204old0002')
    await press(page, S, 'shopee-search-go', 'Search exact SN (older order)')
    ok(await rowCount(page, phone) === 1 && /251204OLD0002/.test(await text(tid(page, rowSel(phone)))), 'row')
    ok(/Order 251204OLD0002 from Shopee/.test(await text(tid(page, 'shopee-search-note'))), 'note')
    ok((await ctl('state')).calls['/api/v2/order/get_order_detail'] === before + 1, 'detail call')
  })
  await check(S, 'search unknown SN → plain "No Shopee order" + Retry', async () => {
    w.allow(404)
    await tid(page, 'shopee-search').fill('251224ZZZZ9999')
    await press(page, S, 'shopee-search-go', 'Search unknown SN')
    ok(/No Shopee order 251224ZZZZ9999/.test(await text(tid(page, 'shopee-error-text'))), await text(tid(page, 'shopee-error-text')))
    await press(page, S, 'shopee-error-retry', 'Retry (unknown SN)')
    ok(/No Shopee order/.test(await text(tid(page, 'shopee-error-text'))), 'still')
    await layoutChecks(page, S, 'orders (search error)')
    await press(page, S, 'shopee-search-clear', 'Clear search (after error)')
  })
  await w.assertClean('list + search')
  await check(S, 'rate limit once → wait + retry, page loads', async () => {
    await ctl('set', { rateLimit: 1 })
    await press(page, S, 'shopee-tab-completed', 'Tab Completed (rate limited once)')
    ok(await rowCount(page, phone) > 0, 'no rows')
  })
  await check(S, 'rate limit twice → "Shopee is busy, try again in a minute" + Retry works', async () => {
    w.allow(503)
    await ctl('set', { rateLimit: 2 })
    await press(page, S, 'shopee-tab-all', 'Tab All (rate limited twice)')
    ok((await text(tid(page, 'shopee-error-text'))) === 'Shopee is busy, try again in a minute.', await text(tid(page, 'shopee-error-text')))
    await layoutChecks(page, S, 'orders (busy)')
    await press(page, S, 'shopee-error-retry', 'Retry (busy)')
    ok(await rowCount(page, phone) === 50, `rows ${await rowCount(page, phone)}`)
  })
  await w.assertClean('rate limit')

  // ── Order page ──
  await check(S, 'open an order from the list', async () => {
    await tid(page, 'shopee-open').first().click()
    clicks.push(`${S} · Open order (list)`)
    await page.waitForURL(/\/admin\/shopee\/251224MOCK0001$/)
    await settle(page)
  })
  await check(S, 'order page: items, totals, payment, carrier, tracking newest first, masked note', async () => {
    ok(await tid(page, 'shopee-item').count() === 3, 'items')
    ok(/Bamboo No-show/.test(await text(tid(page, 'shopee-items'))) && /BN-M/.test(await text(tid(page, 'shopee-items'))), 'item name + SKU')
    ok(/RM\s?64\.70/.test(await text(tid(page, 'shopee-total'))), await text(tid(page, 'shopee-total')))
    ok((await text(tid(page, 'shopee-payment'))) === 'Online Banking', 'payment')
    ok(/SPX Express/.test(await text(tid(page, 'shopee-carrier'))), 'carrier')
    ok((await text(tid(page, 'shopee-tracking-no'))) === 'SPXMY00001', 'tracking no')
    const ev = await tid(page, 'shopee-tracking-event').allTextContents()
    ok(ev.length === 3 && /Parcel delivered/.test(ev[0]) && /Out for delivery/.test(ev[1]) && /picked up/.test(ev[2]), ev.join(' | '))
    ok((await text(tid(page, 'shopee-masked-note'))) === consts.masked, 'masked note')
    ok(/Z\*\*\*\*a/.test(await text(tid(page, 'shopee-recipient'))), 'masked name shown as Shopee gives it')
    ok(await tid(page, 'shopee-test-banner').count() === 1, 'banner')
    const buttons = (await page.locator('div.max-w-4xl button:visible, div.max-w-4xl a:visible').allTextContents()).map((s) => s.trim()).filter(Boolean)
    ok(buttons.join('|') === 'Shopee orders|Copy order SN|Copy tracking no|Open in Seller Centre', buttons.join('|'))
  })
  await layoutChecks(page, S, 'order page')
  await check(S, 'Copy order SN', async () => {
    await press(page, S, 'shopee-copy-sn', 'Copy order SN', /Order SN copied/)
    ok((await page.evaluate(() => navigator.clipboard.readText())) === '251224MOCK0001', 'clipboard')
  })
  await check(S, 'Copy tracking no', async () => {
    await press(page, S, 'shopee-copy-tracking', 'Copy tracking no', /Tracking no copied/)
    ok((await page.evaluate(() => navigator.clipboard.readText())) === 'SPXMY00001', 'clipboard')
  })
  await check(S, 'Open in Seller Centre (link only, new tab)', async () => {
    const a = tid(page, 'shopee-seller-centre')
    ok((await a.getAttribute('href')) === `${MOCK}/seller/portal/sale/order?search=251224MOCK0001` && (await a.getAttribute('target')) === '_blank', await a.getAttribute('href'))
    const [popup] = await Promise.all([ctx.waitForEvent('page'), a.click()])
    clicks.push(`${S} · Open in Seller Centre`)
    await popup.waitForLoadState().catch(() => {})
    ok(popup.url().startsWith(`${MOCK}/seller/portal/sale/order`), popup.url())
    await popup.close()
  })
  await check(S, 'recipient shown in full when Shopee unmasks it, no grey note', async () => {
    await ctl('set', { masked: false })
    await page.reload(); await settle(page)
    ok(/Zara Lim/.test(await text(tid(page, 'shopee-recipient'))) && /Jalan Ujian/.test(await text(tid(page, 'shopee-recipient'))), 'full')
    ok(await tid(page, 'shopee-masked-note').count() === 0, 'note shown')
    await ctl('set', { masked: true })
  })
  await check(S, 'unpaid order: no tracking calls, Copy tracking no disabled', async () => {
    const before = (await ctl('state')).calls['/api/v2/logistics/get_tracking_info'] ?? 0
    await page.goto(`${APP}/admin/shopee/251224MOCK0007`); await settle(page)
    ok(await tid(page, 'shopee-copy-tracking').isDisabled(), 'enabled')
    ok(((await ctl('state')).calls['/api/v2/logistics/get_tracking_info'] ?? 0) === before, 'tracking called')
  })
  await check(S, 'unknown order → plain error + Retry, never blank', async () => {
    w.allow(404, 404)
    await page.goto(`${APP}/admin/shopee/251224ZZZZ9999`); await settle(page)
    ok(/No Shopee order 251224ZZZZ9999/.test(await text(tid(page, 'shopee-error-text'))), 'text')
    await press(page, S, 'shopee-error-retry', 'Retry (order page, unknown)')
    ok(await tid(page, 'shopee-error').count() === 1, 'error gone?')
  })
  await layoutChecks(page, S, 'order page (error)')
  await check(S, 'Back to Shopee orders (order page)', async () => {
    await press(page, S, 'shopee-back', 'Back to Shopee orders (order page)')
    await page.waitForURL(/\/admin\/shopee$/)
  })
  await w.assertClean('order page')

  // ── Disconnected ──
  await check(S, 'refresh refused → "Disconnected — reconnect" + ONE alert', async () => {
    w.allow(409, 409)
    await ctl('revoke')
    await page.reload(); await settle(page)
    ok(/Shopee disconnected — reconnect/.test(await text(tid(page, 'shopee-error-text'))), await text(tid(page, 'shopee-error-text')))
    ok(await tid(page, 'shopee-error-reconnect').count() === 1, 'Reconnect button')
    const a1 = await alerts()
    await page.reload(); await settle(page)
    const a = await alerts()
    // One alert = one in-app notification per admin/ops person; a second page load adds none.
    ok(a.length > 0 && a.length === a1.length && a.every((x) => x.title === 'Shopee disconnected'), `alerts ${a1.length} then ${a.length}`)
    return `${a.length} notifications (one per admin/ops person)`
    ok((await secrets()).shopee_status === 'disconnected', 'status')
  })
  await layoutChecks(page, S, 'orders (disconnected)')
  await check(S, 'settings shows Disconnected — reconnect', async () => {
    await press(page, S, 'shopee-link-settings', 'Settings (from orders)')
    await page.waitForURL(/\/admin\/shopee\/settings/)
    ok(/Disconnected — reconnect/.test(await text(tid(page, 'shopee-disconnected'))), 'line')
    ok(/Reconnect/.test(await text(tid(page, 'shopee-connect'))), 'button label')
  })
  await layoutChecks(page, S, 'settings (disconnected)')
  await check(S, 'Reconnect (from orders error) → connected again, orders load', async () => {
    await page.goto(`${APP}/admin/shopee`); await settle(page)
    await press(page, S, 'shopee-error-reconnect', 'Reconnect (orders error)')
    await page.waitForURL(/shopee=connected/); await settle(page)
    ok(/Connected to Xocks Test Shop/.test(await text(tid(page, 'shopee-connected'))), 'connected')
    ok((await secrets()).shopee_status === 'ok', 'status ok')
    await page.goto(`${APP}/admin/shopee`); await settle(page)
    ok(await rowCount(page, phone) === 50, 'orders back')
  })
  await w.assertClean('disconnected')

  // ── Disconnect ──
  await check(S, 'Disconnect → Cancel keeps it', async () => {
    await page.goto(`${APP}/admin/shopee/settings`); await settle(page)
    await press(page, S, 'shopee-disconnect', 'Disconnect (open dialog)')
    ok(await page.locator('[role="dialog"]').count() === 1, 'dialog')
    await layoutChecks(page, S, 'disconnect dialog')
    await press(page, S, 'shopee-disconnect-cancel', 'Cancel (disconnect)')
    ok(await page.locator('[role="dialog"]').count() === 0 && /Connected to/.test(await text(tid(page, 'shopee-connected'))), 'still connected')
  })
  await check(S, 'Disconnect → clears the hr_secrets rows', async () => {
    await press(page, S, 'shopee-disconnect', 'Disconnect (open dialog again)')
    await press(page, S, 'shopee-disconnect-confirm', 'Disconnect (confirm)', /Shopee disconnected/)
    ok(await tid(page, 'shopee-not-connected').count() === 1, 'not connected')
    ok(Object.keys(await secrets()).length === 0, 'rows left')
  })
  await w.assertClean('disconnect')
  await check(S, 'mock: only read-only Shopee paths were called, every sign valid', async () => {
    const s = await ctl('state')
    ok(!s.violations.length, s.violations.join(', '))
    ok(s.badSigns === 0, `bad signs ${s.badSigns}`)
    return Object.entries(s.calls).map(([k, v]) => `${k.replace('/api/v2/', '')} ${v}`).join(', ')
  })
  await ctx.close()
}

// ── Missing env (second app: SHOPEE_ENV=live, no SHOPEE_PARTNER_KEY) ─────────────────────────
async function missingEnvFlow(browser, cookies, viewport, phone) {
  const S = `${phone ? 'phone 390' : 'desktop 1280'} · missing env`
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addCookies(cookies.admin)
  const page = await ctx.newPage()
  const w = watch(page, S)
  w.allow(409)
  await page.goto(`${APP2}/admin/shopee`); await settle(page)
  await check(S, 'orders: names the missing variable (never a value), Go to Settings', async () => {
    ok((await text(tid(page, 'shopee-error-text'))) === 'Shopee is not set up: SHOPEE_PARTNER_KEY not set in Vercel.', await text(tid(page, 'shopee-error-text')))
    ok(await tid(page, 'shopee-test-banner').count() === 0, 'test banner shown in live')
  })
  await layoutChecks(page, S, 'orders (missing env)')
  await check(S, 'Go to Settings → missing env named, Connect disabled', async () => {
    await press(page, S, 'shopee-error-settings', 'Go to Settings (missing env)')
    await page.waitForURL(/\/admin\/shopee\/settings/)
    ok(/SHOPEE_PARTNER_KEY/.test(await text(tid(page, 'shopee-missing-env'))), 'named')
    ok((await tid(page, 'shopee-connect').getAttribute('aria-disabled')) === 'true', 'connect enabled')
    ok(!/1261005/.test(await page.content()), 'partner id value shown')
  })
  await check(S, 'Live: Shopee host partner.shopeemobile.com (http override ignored)', async () => {
    const t = await text(tid(page, 'shopee-host'))
    ok(t === 'Live · Shopee host: partner.shopeemobile.com', t)
  })
  await layoutChecks(page, S, 'settings (missing env)')
  await check(S, 'connect route → settings?shopee=missing-env', async () => {
    const r = await api(cookies.admin, '/api/shopee/connect', {}, APP2)
    ok(r.status >= 300 && r.status < 400 && /shopee=missing-env/.test(r.location ?? ''), `${r.status} ${r.location}`)
    await page.goto(`${APP2}/admin/shopee/settings?shopee=missing-env`); await settle(page)
    ok(/env vars are missing/.test(await text(tid(page, 'shopee-result'))) && await tid(page, 'shopee-try-again').count() === 0, 'message')
    await press(page, S, 'shopee-dismiss', 'Dismiss (missing env)')
  })
  await check(S, 'other admin pages still work', async () => {
    const r = await page.goto(`${APP2}/admin/orders`); await settle(page)
    ok(r && r.status() === 200, String(r?.status()))
  })
  await w.assertClean('missing env')
  await ctx.close()
}

async function accessChecks(cookies) {
  const S = 'access'
  const pages = ['/admin/shopee', '/admin/shopee/settings', '/admin/shopee/251224MOCK0001']
  const apis = ['/api/admin/shopee/orders', '/api/admin/shopee/orders?sn=251224MOCK0001', '/api/admin/shopee/orders/251224MOCK0001', '/api/admin/shopee/settings', '/api/shopee/connect']
  for (const p of pages) {
    await check(S, `signed-out: ${p} → /login`, async () => { const r = await api(null, p); ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`) })
    await check(S, `event PT (POS cookie): ${p} → /login`, async () => { const r = await api(posCookie, p); ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`) })
    await check(S, `store owner: ${p} redirected away`, async () => { const r = await api(cookies.store, p); ok(r.status >= 300 && r.status < 400 && !/\/admin\/shopee/.test(r.location ?? ''), `${r.status} ${r.location}`) })
  }
  for (const p of apis) {
    await check(S, `signed-out: ${p} is 401`, async () => { const r = await api(null, p); ok(r.status === 401, String(r.status)) })
    await check(S, `event PT: ${p} is 401`, async () => { const r = await api(posCookie, p); ok(r.status === 401, String(r.status)) })
    await check(S, `store owner: ${p} is 403`, async () => { const r = await api(cookies.store, p); ok(r.status === 403, String(r.status)) })
  }
  await check(S, 'POST settings (disconnect/test): signed-out 401, PT 401, store owner 403', async () => {
    for (const action of ['disconnect', 'test']) {
      const init = { method: 'POST', body: JSON.stringify({ action }), headers: { 'content-type': 'application/json' } }
      ok((await api(null, '/api/admin/shopee/settings', init)).status === 401, 'anon')
      ok((await api(posCookie, '/api/admin/shopee/settings', init)).status === 401, 'pt')
      ok((await api(cookies.store, '/api/admin/shopee/settings', init)).status === 403, 'store')
    }
  })
  await check(S, 'callback without an admin saves nothing (→ not-admin)', async () => {
    for (const c of [null, posCookie, cookies.store]) {
      const r = await api(c, '/api/shopee/callback?state=x.y&code=mock-code-123&shop_id=777001')
      ok(/shopee=not-admin/.test(r.location ?? ''), `${r.status} ${r.location}`)
    }
    ok(Object.keys(await secrets()).length === 0, 'saved')
  })
  await check(S, 'ops manager: settings API is 200', async () => { const r = await api(cookies.ops, '/api/admin/shopee/settings'); ok(r.status === 200, String(r.status)) })
  await check(S, 'anon key reads no Shopee rows from hr_secrets', async () => {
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
  const appLog = await startApp(3000, { SHOPEE_PARTNER_ID: '1261005', SHOPEE_PARTNER_KEY: PARTNER_KEY, SHOPEE_ENV: 'test' })
  const app2Log = await startApp(3001, { SHOPEE_PARTNER_ID: '1261005', SHOPEE_ENV: 'live', SHOPEE_BASE_URL: 'http://not-https.example', SHOPEE_SELLER_URL: '' })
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
    await check('logs', 'app logs hold no token, partner key, buyer name, phone or address', async () => {
      const log = appLog() + app2Log()
      const hit = log.match(/mock-access-|mock-refresh-|mock-partner-key|Zara Lim|60123334444|Jalan Ujian|zara_unique|Z\*\*\*\*a/)
      ok(!hit, `found ${hit?.[0]}`)
      return `${log.split('\n').filter((l) => l.includes('[shopee')).length} [shopee] lines`
    })
  } finally {
    await browser.close()
    for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} }
    await resetData().catch(() => {})
  }
  const failed = results.filter((r) => !r.pass)
  const lines = [
    `Shopee orders E2E — ${started.toISOString()} — ${results.length - failed.length}/${results.length} passed, ${clicks.length} clicks`,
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
