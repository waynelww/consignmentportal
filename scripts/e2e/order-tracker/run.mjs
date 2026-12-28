// Full E2E for the order tracker (/admin/orders), on the BUILT app, TEST DATA ONLY:
//   - local Postgres + PostgREST + gateway (local-stack.sh), invented users and orders
//   - mock Shopify (mock-shopify.mjs, HTTPS :8443) and mock Flexship (mock-flexship.mjs, :8555)
//   - the app runs with a clean environment (no live key can be read), see startApp()
// Every button, link, toggle, filter, form and dialog is used at desktop (1280) and phone (390),
// with result checks, reload persistence, console errors, 4xx/5xx and phone overflow.
//
// Run (after the local stack is up and `scripts/mobile/with-local-env.sh npx next build`):
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   node scripts/e2e/order-tracker/run.mjs [outDir]
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../..')
const require = createRequire(path.join(root, 'package.json'))
const { chromium } = require('playwright')
const { createServerClient } = require('@supabase/ssr')

const outDir = process.argv[2] ?? path.join(here, '.out')
mkdirSync(outDir, { recursive: true })
const SUPA = 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_ANON_KEY
const SERVICE = process.env.LOCAL_SERVICE_KEY
if (!ANON || !SERVICE) { console.error('LOCAL_ANON_KEY / LOCAL_SERVICE_KEY required (local-stack.sh env)'); process.exit(1) }
const PASSWORD = 'local-test-only-123'
const FLEX_USER = 'reader@example.test'
const FLEX_PASS = `local-flex-${Math.random().toString(36).slice(2)}` // made up per run
const CRON = 'local-test-cron'

const results = []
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
    // Keep Playwright's reason (e.g. "… intercepts pointer events") next to the first line.
    const why = lines.slice(1).reverse().find((l) => /intercepts pointer events|not visible|not enabled|not stable|outside of the viewport|waiting for/.test(l))
    record(scope, name, false, (lines[0].slice(0, 200) + (why ? ` [${why.trim().slice(0, 200)}]` : '')))
  }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── Local database helpers (service role, local only) ───────────────────────────────────────
const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' }
/** The card's grey line as the app's own chaseStatusLine() computes it (default chase settings, no history). */
function expectedChaseLine(placedIso, nowIso) {
  const code = `import { chaseStatusLine } from './lib/orders/chase'; import { DEFAULT_CHASE } from './lib/orders/targets'; process.stdout.write(chaseStatusLine(undefined, ${JSON.stringify(placedIso)}, new Date(${JSON.stringify(nowIso)}), DEFAULT_CHASE))`
  return execFileSync('npx', ['tsx', '-e', code], { cwd: root, encoding: 'utf8' })
}
/** The app's fmtDayTime() (MYT "21 Dec, 2:30pm"). */
function appDayTime(iso) {
  return execFileSync('npx', ['tsx', '-e', `import { fmtDayTime } from './lib/orders/time'; process.stdout.write(fmtDayTime(${JSON.stringify(iso)}))`], { cwd: root, encoding: 'utf8' })
}

async function rest(p, init = {}) {
  const res = await fetch(`${SUPA}/rest/v1/${p}`, { ...init, headers: { ...svc, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json().catch(() => null)
}
async function resetData() {
  for (const t of ['case_events', 'cases', 'order_tracking_events', 'order_tracking', 'order_tracker_runs', 'order_tracker_settings_log']) {
    await rest(`${t}?id=not.is.null`, { method: 'DELETE' })
  }
  await rest('notifications?type=eq.order_case', { method: 'DELETE' })
  await rest('order_flexship_chases?id=not.is.null', { method: 'DELETE' })
  await rest('settings?key=eq.order_tracker_shopify_cursor', { method: 'DELETE' })
  await rest('settings?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([{ key: 'order_tracker_emails', value: 'ops@example.test' }, { key: 'order_label_hours', value: '24' },
    // The check-in flow below is tested with the switch on (it is off by default).
    { key: 'order_checkin_enabled', value: 'true' },
    // Chase in TEST MODE; open all day so the real clock is always in hours (bar Sunday).
    { key: 'order_chase_enabled', value: 'true' }, { key: 'order_chase_send', value: 'false' },
    { key: 'order_chase_whatsapp', value: '+60 11-3255 9998' }, { key: 'order_chase_hours', value: '00:00-24:00' }, { key: 'order_chase_after_hours', value: '24' }]) })
}

// Session cookies for a local test user (password grant against the local gateway).
async function cookiesFor(email, port) {
  const jar = new Map()
  const client = createServerClient(SUPA, ANON, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (list) => list.forEach((c) => jar.set(c.name, c.value)) },
  })
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD })
  if (error) throw error
  return [...jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }))
}
const cookieHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join('; ')

// ── Processes ───────────────────────────────────────────────────────────────────────────────
const procs = []
function cleanEnv(extra) {
  // Clean environment: no live key from this shell reaches the app.
  return {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000', CRON_SECRET: CRON,
    POS_SESSION_SECRET: 'local-test-pos-secret-0123456789abcdef', CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef',
    HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef',
    ...extra,
  }
}
async function startApp(port, extra) {
  const app = spawn('npx', ['next', 'start', '-p', String(port)], { cwd: root, env: cleanEnv(extra), stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let log = ''
  app.stdout.on('data', (d) => (log += d))
  app.stderr.on('data', (d) => (log += d))
  app.stop = () => { try { process.kill(-app.pid, 'SIGTERM') } catch {} }
  procs.push(app)
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://localhost:${port}/login`)).status < 500) break } catch {}
    await sleep(1000)
  }
  return { app, log: () => log }
}
async function startMocks() {
  const certDir = mkdtempSync(path.join(tmpdir(), 'mock-shopify-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(certDir, 'mock-key.pem'),
    '-out', path.join(certDir, 'mock-cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' })
  const bundle = path.join(certDir, 'ca.pem')
  writeFileSync(bundle, readFileSync(path.join(certDir, 'mock-cert.pem'), 'utf8'))
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, MOCK_CERT_DIR: certDir, MOCK_FLEXSHIP_USER: FLEX_USER, MOCK_FLEXSHIP_PASS: FLEX_PASS }
  procs.push(spawn('node', [path.join(here, 'mock-shopify.mjs')], { env, stdio: 'inherit' }))
  procs.push(spawn('node', [path.join(here, 'mock-flexship.mjs')], { env, stdio: 'inherit' }))
  await sleep(800)
  return bundle
}
const flexMode = (mode) => fetch('http://127.0.0.1:8556/mode', { method: 'POST', body: JSON.stringify({ mode }) })
const flexSlow = (rule) => fetch('http://127.0.0.1:8556/slow', { method: 'POST', body: JSON.stringify(rule) })
const flexShipped = (map) => fetch('http://127.0.0.1:8556/shipped', { method: 'POST', body: JSON.stringify(map) })
const flexTracking = (map) => fetch('http://127.0.0.1:8556/tracking', { method: 'POST', body: JSON.stringify(map) })
// Flexship forgets every session (it times them out): the next run must sign in again.
const flexExpire = () => fetch('http://127.0.0.1:8556/expire', { method: 'POST' })
const flexLog = async () => (await (await fetch('http://127.0.0.1:8556/log')).json()).log
const shopLog = async () => (await (await fetch('http://127.0.0.1:8444/log')).json()).log

// ── Page watchers: console errors, 4xx/5xx, phone overflow ──────────────────────────────────
function watch(page, scope) {
  const w = { console: [], bad: [], allow: [], expected: [] }
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    // The browser also logs an expected (allow-listed) 4xx as a console line: count it once.
    const st = t.match(/Failed to load resource: the server responded with a status of (\d+)/)?.[1]
    const i = st ? w.expected.indexOf(Number(st)) : -1
    if (i >= 0) { w.expected.splice(i, 1); return }
    w.console.push(t.slice(0, 200))
  })
  page.on('pageerror', (e) => w.console.push(`pageerror: ${e.message.slice(0, 200)}`))
  page.on('response', (r) => {
    const u = r.url()
    if (r.status() >= 400 && u.startsWith('http://localhost') && w.allow.some((a) => a(r))) { w.expected.push(r.status()); return }
    if (r.status() >= 400 && u.startsWith('http://localhost')) w.bad.push(`${r.status()} ${r.request().method()} ${u.replace(/^http:\/\/localhost:\d+/, '')}`)
  })
  w.assertClean = async (label) => {
    await check(scope, `${label}: no console errors`, async () => { ok(!w.console.length, w.console.join(' | ')) })
    await check(scope, `${label}: no unexpected 4xx/5xx`, async () => { ok(!w.bad.length, w.bad.join(' | ')) })
    w.console.length = 0
    w.bad.length = 0
  }
  return w
}
async function noOverflow(page) {
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
  ok(o.sw <= o.iw + 1, `page is ${o.sw}px wide in a ${o.iw}px screen`)
}
const tid = (page, id) => page.locator(`[data-testid="${id}"]`)
async function toast(page, re, timeout = 60_000) {
  const t = page.locator('[data-sonner-toast]').filter({ hasText: re }).first()
  await t.waitFor({ state: 'visible', timeout })
  return (await t.textContent()) ?? ''
}
async function listReady(page) {
  // The dashboard marks the list ready only once the newest request has answered.
  await page.waitForTimeout(150)
  await page.locator('[data-testid="orders-list"][data-ready="1"]').waitFor({ timeout: 30_000 })
  await page.waitForLoadState('networkidle')
}
// Press "Refresh now" and wait for that run's own answer and the list reload that follows it,
// so a toast or banner left over from an earlier run can never be mistaken for this one.
async function clickRefresh(page) {
  // Both waits start before the click: the only list GET after the click is the reload that
  // follows the refresh answer.
  const post = page.waitForResponse((r) => r.url().includes('/api/admin/orders/refresh') && r.request().method() === 'POST', { timeout: 90_000 })
  const reload = page.waitForResponse((r) => /\/api\/admin\/orders(\?|$)/.test(r.url()) && r.request().method() === 'GET', { timeout: 90_000 })
  await tid(page, 'refresh-now').click()
  const res = await post
  ok(res.status() === 200, `refresh answered HTTP ${res.status()}`)
  await reload
  await listReady(page)
}
async function rowsShown(page, phone) {
  await listReady(page)
  if (phone) return page.locator('[data-testid="order-card"]:visible').count()
  return page.locator('[data-testid="orders-table"] tbody tr').filter({ hasNot: page.locator('td[colspan]') }).count()
}
async function orderNamesShown(page, phone) {
  await listReady(page)
  const sel = phone ? '[data-testid="order-card"]:visible' : '[data-testid="orders-table"] tbody tr td:first-child a'
  return (await page.locator(sel).allTextContents()).map((s) => (s.match(/#\d+/) ?? [''])[0])
}
// "More filters" is closed by default (both sizes).
async function openFilters(page) {
  if (!(await tid(page, 'filter-region').isVisible())) await tid(page, 'more-filters').click()
  await tid(page, 'filter-region').waitFor()
}
// The ⚙ menu (Targets; Test Flexship connection for super_admin).
async function menuItem(page, id) {
  if (!(await tid(page, 'settings-menu-list').isVisible())) await tid(page, 'settings-menu').click()
  await tid(page, id).click()
}
// Message customer / Message Flexship open only when tapped.
async function openCard(page, which) {
  const box = which === 'customer' ? 'msg-text' : 'fx-text'
  if (!(await tid(page, box).count())) await tid(page, `open-message-${which}`).click()
  await tid(page, box).waitFor()
}
async function openDetails(page) {
  if (!(await tid(page, 'details').count())) await tid(page, 'details-toggle').click()
  await tid(page, 'details').waitFor()
}
// Every named tap target at least 44 px tall (2 px slack for sub-pixel rounding).
async function tapTargets(page, ids) {
  const small = []
  for (const id of ids) {
    for (const l of await tid(page, id).all()) {
      if (!(await l.isVisible())) continue
      const b = await l.boundingBox()
      if (b && b.height < 42) small.push(`${id} ${Math.round(b.height)}px`)
    }
  }
  ok(!small.length, small.join(', '))
}
const statusIn = async (cookies, show) => (await api(3000, cookies, `/api/admin/orders?show=${show}`)).body
async function api(port, cookies, p, init = {}) {
  const res = await fetch(`http://localhost:${port}${p}`, { ...init, headers: { ...(cookies ? { cookie: cookieHeader(cookies) } : {}), ...(init.headers ?? {}) }, redirect: 'manual' })
  let body = null
  try { body = await res.json() } catch {}
  return { status: res.status, body, location: res.headers.get('location') }
}

// ── Scenarios ───────────────────────────────────────────────────────────────────────────────
async function accessChecks(cookies) {
  const S = 'access'
  await check(S, 'signed-out: /admin/orders goes to /login', async () => {
    const r = await api(3000, null, '/admin/orders')
    ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`)
  })
  await check(S, 'signed-out: /api/admin/orders is 401', async () => { const r = await api(3000, null, '/api/admin/orders'); ok(r.status === 401, String(r.status)) })
  await check(S, 'signed-out: /api/orders/status is 401', async () => { const r = await api(3000, null, '/api/orders/status?order=27801'); ok(r.status === 401, String(r.status)) })
  await check(S, 'store owner: /admin/orders is not shown', async () => {
    const r = await api(3000, cookies.store, '/admin/orders')
    ok(r.status >= 300 && r.status < 400 && !/\/admin\/orders/.test(r.location ?? ''), `${r.status} ${r.location}`)
  })
  await check(S, 'store owner: /api/admin/orders is 403', async () => { const r = await api(3000, cookies.store, '/api/admin/orders'); ok(r.status === 403, String(r.status)) })
  await check(S, 'store owner: /api/orders/status is 403', async () => { const r = await api(3000, cookies.store, '/api/orders/status?order=27801'); ok(r.status === 403, String(r.status)) })
  await check(S, 'ops manager: Flexship test is refused (super admin only)', async () => {
    const r = await api(3000, cookies.ops, '/api/admin/orders/flexship-test', { method: 'POST' }); ok(r.status === 403, String(r.status))
  })
  await check(S, 'cron sync without a token is 401', async () => { const r = await api(3000, null, '/api/cron/order-tracker-sync'); ok(r.status === 401, String(r.status)) })
  await check(S, 'cron report with a bad x-cron-token is 401', async () => {
    const r = await api(3000, null, '/api/cron/order-tracker-report?kind=daily', { headers: { 'x-cron-token': '00000000-0000-4000-8000-000000000000' } }); ok(r.status === 401, String(r.status))
  })
}

async function adminFlow(browser, cookies, vp, phone) {
  const S = `super_admin @ ${vp.width}`
  const context = await browser.newContext({ viewport: vp, permissions: ['clipboard-read', 'clipboard-write'] })
  await context.addCookies(cookies.admin)
  const page = await context.newPage()
  const w = watch(page, S)
  try {
    await page.goto('http://localhost:3000/admin/notifications')
    await check(S, 'sidebar "Orders" opens /admin/orders', async () => {
      if (phone) {
        const menu = page.getByRole('button', { name: 'Open menu' })
        if (await menu.isVisible().catch(() => false)) await menu.click()
      }
      await page.getByRole('link', { name: /^Orders$/ }).first().click()
      await page.waitForURL(/\/admin\/orders$/)
      await page.getByRole('heading', { name: 'Orders', exact: true, level: 1 }).first().waitFor()
    })
    if (!phone) {
      await check(S, 'empty tracker shows "Nothing needs action"', async () => { await tid(page, 'needs-empty').waitFor({ timeout: 15_000 }) })
    }
    await check(S, 'Refresh now reads Shopify and Flexship', async () => {
      await clickRefresh(page)
      const text = await toast(page, /Refreshed|Shopify:|failed/i, 90_000)
      ok(/Refreshed/.test(text), text)
      return text.trim()
    })
    await check(S, 'header: "Orders", small grey "Updated <time>", one Refresh, Stats, ⚙; no 14-day tiles on the page', async () => {
      const u = ((await tid(page, 'updated-at').textContent()) ?? '').trim()
      ok(/^Updated \d{1,2} [A-Z][a-z]{2}, /.test(u), u)
      ok((await page.getByRole('button', { name: /Refresh/ }).count()) === 1, 'more than one Refresh')
      ok(!(await tid(page, 'kpi-shipped').count()), 'tiles still on the page')
      ok(!(await tid(page, 'open-targets').isVisible().catch(() => false)) && !(await tid(page, 'flexship-test').isVisible().catch(() => false)), 'Targets / Test shown outside the ⚙ menu')
    })
    await check(S, 'Stats dialog: the same 5 last-14-day numbers; closes with ×', async () => {
      await tid(page, 'open-stats').click()
      await tid(page, 'stats-dialog').waitFor()
      for (const k of ['kpi-shipped', 'kpi-to-label', 'kpi-delivered', 'kpi-to-delivered', 'kpi-open-cases']) ok(await tid(page, k).isVisible(), `${k} missing`)
      const open = (await tid(page, 'kpi-open-cases').textContent()) ?? ''
      ok(/Open problems\s*\d/.test(open), open)
      const want = (await api(3000, cookies.admin, '/api/admin/orders')).body.metrics.openCases
      ok(open.includes(String(want)), `${open} vs ${want}`)
      if (phone) await noOverflow(page)
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
      ok(!(await tid(page, 'stats-dialog').count()), 'still open')
      return open.trim()
    })
    await check(S, '⚙ menu: Targets and Test Flexship connection (super admin); closes with Escape', async () => {
      await tid(page, 'settings-menu').click()
      await tid(page, 'settings-menu-list').waitFor()
      ok(await tid(page, 'open-targets').isVisible() && await tid(page, 'flexship-test').isVisible(), 'items missing')
      ok(/Last Flexship read .+: OK/.test((await tid(page, 'flexship-last-read').textContent()) ?? ''), 'last read line')
      ok(!(await tid(page, 'flexship-not-connected').count()), 'not-connected text while connected')
      if (phone) await noOverflow(page)
      await page.keyboard.press('Escape')
      await tid(page, 'settings-menu-list').waitFor({ state: 'detached' })
    })
    await check(S, 'three boxes: Needs action / On the way / Delivered counts match the API', async () => {
      const c = (await api(3000, cookies.admin, '/api/admin/orders')).body.counts
      const shown = async (id) => Number(((await tid(page, `${id}-count`).textContent()) ?? '').trim())
      ok(await shown('box-needs') === c.needs_action && await shown('box-active') === c.active && await shown('box-delivered') === c.delivered, JSON.stringify(c))
      ok(c.needs_action > 0 && c.active > 0, JSON.stringify(c))
      await tapTargets(page, ['box-needs', 'box-active', 'box-delivered', 'refresh-now', 'open-stats', 'settings-menu'])
      return JSON.stringify(c)
    })
    await check(S, 'Needs action: one row per order (problems merged), plain line, who-to-chase tag, no buttons', async () => {
      const body = (await api(3000, cookies.admin, '/api/admin/orders')).body
      const orders = [...new Set(body.needs_action.map((n) => n.order_name))]
      const n = await tid(page, 'needs-item').count()
      ok(n === orders.length && n >= 4, `${n} rows for ${orders.length} orders`)
      ok(body.needs_action.length > orders.length, 'fixture has no order with 2+ problems')
      ok((await tid(page, 'needs-list').textContent()).includes('more problem'), '"+N more problems" missing')
      const tags = await tid(page, 'who-tag').allTextContents()
      ok(tags.every((t) => ['Flexship', 'Courier', 'Us'].includes(t)) && tags.includes('Flexship'), tags.join(','))
      const lines = await tid(page, 'needs-line').allTextContents()
      ok(lines.every((l) => l.length > 5 && !/Stuck at|Chase:|stage|case|batch/i.test(l)), lines.find((l) => /Stuck at|Chase:|stage|case|batch/i.test(l)))
      ok(/Flexship refused|insufficient stock|No label/i.test(lines.join(' | ')), lines.join(' | ').slice(0, 200))
      ok(!(await tid(page, 'ack-case').count()) && !(await tid(page, 'resolve-case').count()), 'Acknowledge/Resolve still on the list')
      ok(!(await tid(page, 'flexship-chase').count()), 'Chase Flexship still a page section')
      await tapTargets(page, ['needs-item'])
      return `${n} orders, ${body.needs_action.length} problems`
    })
    await check(S, 'Needs action row opens the order page', async () => {
      const row = tid(page, 'needs-item').first()
      const name = ((await row.textContent()) ?? '').match(/#\d+/)[0]
      await row.locator('a').click()
      await page.waitForURL(new RegExp(`/admin/orders/${name.slice(1)}$`))
      await tid(page, 'team-line').waitFor()
      await page.goBack()
      await listReady(page)
      return name
    })
    await check(S, 'no failure banner while Flexship works', async () => { ok(!(await tid(page, 'flexship-banner').count()), 'banner shown') })
    await check(S, 'all orders list pages (50 per page)', async () => {
      const n = await rowsShown(page, phone)
      ok(n === 50, `${n} rows on page 1`)
      await tid(page, 'page-next').click()
      await page.getByText(/Page 2 of 2/).waitFor()
      const n2 = await rowsShown(page, phone)
      ok(n2 === 8, `${n2} rows on page 2`)
      ok(await tid(page, 'page-next').isDisabled(), 'Next not disabled on last page')
      await tid(page, 'page-prev').click()
      await page.getByText(/Page 1 of 2/).waitFor()
    })
    const sameAs = async (show, extra = '') => {
      const names = (await orderNamesShown(page, phone)).sort()
      const want = (await api(3000, cookies.admin, `/api/admin/orders?show=${show}${extra}`)).body.orders.map((o) => o.order_name).sort()
      ok(names.join() === want.join(), `${show}: shown ${names.join(',')} / api ${want.join(',')}`)
      return names
    }
    for (const [chip, stages] of [['not_shipped', ['placed_paid', 'in_flexship', 'label', 'refused']], ['on_the_way', ['picked_up', 'in_transit', 'out_for_delivery']], ['delivered', ['delivered', 'check_in_due', 'done']], ['needs_action', null]]) {
      await check(S, `status chip: ${chip}`, async () => {
        await tid(page, `chip-${chip}`).click()
        ok((await tid(page, `chip-${chip}`).getAttribute('aria-pressed')) === 'true', 'chip not pressed')
        const names = await sameAs(chip)
        const rows = (await api(3000, cookies.admin, `/api/admin/orders?show=${chip}`)).body.orders
        if (stages) ok(rows.every((o) => stages.includes(o.stage)), rows.map((o) => o.stage).join(','))
        else ok(rows.length > 0 && rows.every((o) => o.open_cases > 0), 'an order without an open problem')
        if (chip === 'not_shipped') ok(['#27805', '#27806', '#27812'].every((n) => names.includes(n)), names.join(','))
        return `${names.length} orders`
      })
    }
    await check(S, 'status chip: All brings every order back', async () => {
      await tid(page, 'chip-all').click()
      ok((await rowsShown(page, phone)) === 50, 'not all rows back')
    })
    await check(S, 'boxes filter the list; tap again clears', async () => {
      for (const [box, show] of [['box-needs', 'needs_action'], ['box-active', 'active'], ['box-delivered', 'delivered']]) {
        await tid(page, box).click()
        ok((await tid(page, box).getAttribute('aria-pressed')) === 'true', `${box} not pressed`)
        const names = await sameAs(show)
        const cnt = Number(((await tid(page, `${box}-count`).textContent()) ?? '').trim())
        ok(Math.min(cnt, 50) === names.length, `${box}: box ${cnt}, list ${names.length}`)
      }
      const active = (await api(3000, cookies.admin, '/api/admin/orders?show=active')).body.orders
      ok(active.every((o) => o.open_cases === 0 && !['delivered', 'check_in_due', 'done', 'cancelled'].includes(o.stage)), 'On the way has a problem or finished order')
      await tid(page, 'box-delivered').click()
      ok((await tid(page, 'box-delivered').getAttribute('aria-pressed')) === 'false', 'not cleared')
      ok((await rowsShown(page, phone)) === 50, 'not all rows back')
    })
    await check(S, 'More filters: closed by default; region (with a chip)', async () => {
      ok(!(await tid(page, 'filter-region').isVisible()), 'More filters open by default')
      await openFilters(page)
      await tid(page, 'chip-not_shipped').click()
      await tid(page, 'filter-region').selectOption('east')
      const names = await sameAs('not_shipped', '&region=east')
      ok(names.includes('#27806'), names.join(','))
      const rows = (await api(3000, cookies.admin, '/api/admin/orders?show=not_shipped&region=east')).body.orders
      ok(rows.every((o) => o.region === 'east'), 'not east')
      await tid(page, 'chip-all').click()
    })
    await check(S, 'filter: Clear filters', async () => {
      await tid(page, 'filter-clear').click()
      ok((await rowsShown(page, phone)) === 50, 'not all rows back')
    })
    await check(S, 'filter: late only', async () => {
      await openFilters(page)
      await tid(page, 'filter-late').check()
      const names = await orderNamesShown(page, phone)
      ok(names.length >= 4 && !names.includes('#27803') && names.every((n) => !n.startsWith('#280')), names.join(','))
      await tid(page, 'filter-late').uncheck()
    })
    await check(S, 'filter: paid from / to', async () => {
      await openFilters(page)
      await tid(page, 'filter-from').fill('2026-12-12')
      await tid(page, 'filter-to').fill('2026-12-12')
      const names = await orderNamesShown(page, phone)
      ok(names.includes('#27801') && names.includes('#27806') && !names.includes('#28001'), names.join(','))
      await tid(page, 'filter-clear').click()
      await page.waitForLoadState('networkidle')
    })
    for (const [label, q, want] of [['order no', '27803', '#27803'], ['phone', '012-000 7804', '#27804'], ['email', 'BUYER27805@example.test', '#27805'], ['customer name', 'test buyer 27804', '#27804']]) {
      await check(S, `search by ${label}`, async () => {
        await tid(page, 'order-search').fill(q)
        await tid(page, 'order-search-go').click()
        const names = await orderNamesShown(page, phone)
        ok(names.length === 1 && names[0] === want, `${q} → ${names.join(',')}`)
      })
    }
    await check(S, 'search: Clear', async () => {
      await page.getByRole('button', { name: 'Clear', exact: true }).click()
      ok((await rowsShown(page, phone)) === 50, 'rows not back')
    })
    await check(S, 'list shows Order · Customer · Status · Last update', async () => {
      if (phone) {
        const t = (await tid(page, 'order-card').first().textContent()) ?? ''
        ok(/#\d+/.test(t) && /Last update/.test(t) && /Status/.test(t), t.slice(0, 160))
        await tapTargets(page, ['order-card'])
      } else {
        const heads = (await page.locator('[data-testid="orders-table"] thead th').allTextContents()).map((x) => x.trim().toLowerCase())
        ok(heads.join('|') === 'order|customer|status|last update', heads.join('|'))
      }
      await tapTargets(page, ['order-search', 'order-search-go', 'more-filters', 'chip-all', 'chip-not_shipped', 'chip-on_the_way', 'chip-delivered', 'chip-needs_action', 'page-next', 'page-prev'])
    })
    if (phone) await check(S, 'orders page fits a 390px screen', () => noOverflow(page))

    // Seen, then Mark as handled (with the note check), on the order page; reload persistence.
    let ackNo = ''
    await check(S, '"Seen" (order page) marks a problem seen; kept after reload; the list row says Seen', async () => {
      const body = (await api(3000, cookies.admin, '/api/admin/orders')).body
      const byOrder = new Map()
      for (const n of body.needs_action) byOrder.set(n.order_name, [...(byOrder.get(n.order_name) ?? []), n])
      // An order whose only problem is open, not one needed later (#27804 stock, #27805/#27812 refused).
      const [name, [c]] = [...byOrder].find(([o, l]) => l.length === 1 && l[0].status === 'open' && !['#27804', '#27805', '#27812'].includes(o))
      ackNo = c.case_no
      await page.goto(`http://localhost:3000/admin/orders/${name.slice(1)}`)
      await tid(page, 'open-problem').first().waitFor()
      await tapTargets(page, ['detail-ack', 'detail-resolve'])
      await tid(page, 'detail-ack').first().click()
      ok(/Mark .+ as seen/.test((await page.getByRole('dialog').textContent()) ?? ''), 'dialog title')
      await tid(page, 'case-action-save').click()
      await toast(page, new RegExp(`${ackNo} marked as seen`))
      await page.reload()
      await tid(page, 'open-problem').filter({ hasText: 'Seen' }).waitFor()
      ok(!(await tid(page, 'detail-ack').count()), 'Seen still offered')
      await page.goto('http://localhost:3000/admin/orders')
      await tid(page, 'needs-item').filter({ hasText: name }).filter({ has: tid(page, 'seen-tag') }).waitFor()
      return `${ackNo} on ${name}`
    })
    await check(S, '"Mark as handled" needs a note; the problem leaves Needs action after reload', async () => {
      const body = (await api(3000, cookies.admin, '/api/admin/orders')).body
      const c = body.needs_action.find((n) => /No label yet/.test(n.type_label) && !['#27804', '#27805', '#27812'].includes(n.order_name))
      ok(c, 'no "No label yet" problem')
      await page.goto(`http://localhost:3000/admin/orders/${c.order_name.slice(1)}`)
      await tid(page, 'open-problem').filter({ hasText: 'No label yet' }).locator('[data-testid="detail-resolve"]').click()
      ok(/Mark .+ as handled/.test((await page.getByRole('dialog').textContent()) ?? ''), 'dialog title')
      await tid(page, 'case-action-save').click()
      await toast(page, /Add a short note/)
      await page.locator('#case-note').fill('E2E test: checked and fixed')
      await tid(page, 'case-action-save').click()
      await toast(page, new RegExp(`${c.case_no} marked as handled`))
      await page.reload()
      await openDetails(page)
      ok(/Handled/.test((await tid(page, 'closed-cases').textContent()) ?? ''), 'not under Closed problems as Handled')
      await page.goto('http://localhost:3000/admin/orders')
      await tid(page, 'needs-list').waitFor()
      const after = (await api(3000, cookies.admin, '/api/admin/orders')).body.needs_action
      ok(!after.some((n) => n.case_no === c.case_no), `${c.case_no} still listed`)
      return c.case_no
    })
    await check(S, 'problem dialog closes with ×', async () => {
      await tid(page, 'needs-item').first().locator('a').click()
      await tid(page, 'detail-resolve').first().click()
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
      ok(!(await tid(page, 'case-action-save').count()), 'dialog still open')
      await page.goto('http://localhost:3000/admin/orders')
      await listReady(page)
    })

    // Targets panel.
    await check(S, 'Targets (⚙ menu): edit, save, logged, kept after reload', async () => {
      await menuItem(page, 'open-targets')
      await page.locator('#t-labelHours').fill('30')
      await tid(page, 'targets-save').click()
      await toast(page, /Saved 1 change/)
      await page.reload()
      await menuItem(page, 'open-targets')
      ok((await page.locator('#t-labelHours').inputValue()) === '30', 'value not kept')
      const log = (await tid(page, 'targets-log').textContent()) ?? ''
      ok(/24/.test(log) && /30/.test(log), `log: ${log.slice(0, 120)}`)
    })
    await check(S, 'Targets: a bad value is refused', async () => {
      w.allow.push((r) => r.status() === 400 && r.url().includes('/api/admin/orders/targets'))
      await page.locator('#t-labelHours').fill('0')
      await tid(page, 'targets-save').click()
      await toast(page, /whole number/)
    })
    await check(S, 'Targets: put back to 24; emails and batches fields present', async () => {
      await page.locator('#t-labelHours').fill('24')
      ok(await page.locator('#t-batches').isVisible() && await page.locator('#t-emails').isVisible(), 'fields missing')
      ok((await page.locator('#t-checkinWindowDays').inputValue()) === '7', 'check-in window (default 7) missing')
      await tid(page, 'targets-save').click()
      await toast(page, /Saved 1 change/)
    })

    if (!phone || true) {
      await check(S, 'Test Flexship connection (⚙ menu): steps and counts, no customer details', async () => {
        await menuItem(page, 'flexship-test')
        const steps = tid(page, 'flexship-test-steps')
        await steps.waitFor({ timeout: 60_000 })
        await page.waitForFunction(() => !document.body.innerText.includes('Testing…'), null, { timeout: 60_000 })
        const text = (await steps.textContent()) ?? ''
        ok(/Sign in/.test(text) && /Order list/.test(text) && /Session: .*kept for the next run/.test(text), text.slice(0, 300))
        ok(!/Test Buyer|example\.test|60120/.test(text), 'customer detail shown')
        ok(!text.includes(FLEX_PASS) && !text.includes(FLEX_USER), 'credential shown')
        const [tr] = await rest('order_tracker_runs?select=summary&kind=eq.flexship_test&order=started_at.desc&limit=1')
        const snap = tr?.summary?.snapshot
        ok(snap && snap.route === 'account/order' && snap.tables.some((t) => t.headers.includes('Shipping Note') && t.headers.includes('Order Status')), `snapshot: ${JSON.stringify(snap ?? null).slice(0, 160)}`)
        ok(snap.links.includes('/index.php?route=account/order/info&order_id=N'), `links: ${snap.links.join(' ').slice(0, 160)}`)
        const all = JSON.stringify(tr.summary)
        ok(!/Test Buyer|example\.test|90001|630000000003/.test(all), 'customer text or a number in the snapshot')
        ok(!all.includes(FLEX_PASS) && !all.includes(FLEX_USER), 'credential in the snapshot')
        ok(tr.summary.sign_in?.signed_in === true || tr.summary.sign_in?.reused_session === true, JSON.stringify(tr.summary.sign_in))
        const [saved] = await rest('hr_secrets?select=value&key=eq.flexship_session')
        const sid = saved ? (JSON.parse(saved.value).cookies.find((c) => c[0] === 'FLEXSID') ?? [])[1] : null
        ok(sid && !all.includes(sid) && !text.includes(sid), 'session kept server-side, never in the summary or the page')
        await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
      })
    }
    if (!phone) {
      await check(S, 'Targets: check-in switch shows its fields; Flexship chase number shown', async () => {
        await menuItem(page, 'open-targets')
        const sw = tid(page, 't-checkin-enabled')
        ok(await sw.isChecked(), 'check-in switch not on (set on for this run)')
        ok(await page.locator('#t-checkinWindowDays').isVisible(), 'check-in fields hidden while on')
        await sw.uncheck()
        ok(!(await page.locator('#t-checkinWindowDays').isVisible()), 'check-in fields still shown while off')
        await sw.check()
        ok((await page.locator('#t-chase-wa').inputValue()) === '+60 11-3255 9998', await page.locator('#t-chase-wa').inputValue())
        await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
      })
      await check(S, 'Stuck on stock names the seller SKU from the Delivery Order detail row ("Seller SKU - KB-8B (1)")', async () => {
        const t = (await tid(page, 'stuck-on-stock').textContent()) ?? ''
        ok(/Stuck on stock:/.test(t) && /KB-8B 1 order/.test(t) && /oldest/.test(t) && !/SKU not read/.test(t), t)
        const c = await rest(`cases?select=summary,type,order_name&type=eq.insufficient_stock`)
        ok(c.some((x) => x.order_name === '#27804' && /^Flexship says insufficient stock: KB-8B ×1 · Stuck at:/.test(x.summary)), JSON.stringify(c).slice(0, 200))
      })
      await check(S, 'every open case says where it is stuck, since when, and who to chase', async () => {
        const c = await rest(`cases?select=case_no,summary&status=in.(open,acknowledged)`)
        const bad = c.filter((x) => !/ · Stuck at: .+ since .+\(stuck .+\) · Chase: (Flexship|Courier|Office)$/.test(x.summary))
        ok(c.length > 0 && !bad.length, JSON.stringify(bad.slice(0, 2)))
        return `${c.length} cases`
      })
      await check(S, 'Flexship chase (TEST MODE): sync drafts ONE message, nothing sent; "Message Flexship (N orders)" opens it; Copy and WhatsApp link', async () => {
        const sunday = new Date(Date.now() + 8 * 3600_000).getUTCDay() === 0
        const r = await api(3000, null, '/api/cron/order-tracker-sync', { headers: { authorization: `Bearer ${CRON}` } })
        ok(r.status === 200, `${r.status}`)
        await page.reload()
        await tid(page, 'chase-open').waitFor({ timeout: 30_000 })
        const btnText = ((await tid(page, 'chase-open').textContent()) ?? '').trim()
        ok(!(await tid(page, 'flexship-chase').count()), 'chase card open before the tap')
        await tid(page, 'chase-open').click()
        const panel = tid(page, 'flexship-chase')
        await tid(page, 'chase-mode').waitFor({ timeout: 30_000 })
        ok(/TEST MODE: nothing is sent/.test((await tid(page, 'chase-mode').textContent()) ?? ''), 'not test mode')
        ok((await tid(page, 'chase-group').count()) >= 1 && (await tid(page, 'chase-order').count()) >= 1, 'no groups')
        const states = await tid(page, 'chase-state').allTextContents()
        if (sunday) return `Sunday MYT: no draft expected; states ${[...new Set(states)].join(',')}`
        const rows = await rest('order_flexship_chases?select=kind,status,sent_to,order_names,message')
        ok(rows.length === 1 && rows[0].kind === 'chase' && rows[0].status === 'draft', JSON.stringify(rows.map((x) => [x.kind, x.status])))
        ok(rows[0].order_names.length >= 2, rows[0].order_names.join(','))
        ok(states.includes('chased'), states.join(','))
        await tid(page, 'chase-draft').first().waitFor()
        ok(await panel.locator('[data-testid="chase-copy"]').first().isVisible(), 'Copy missing')
        const wa = (await tid(page, 'chase-wa').first().getAttribute('href')) ?? ''
        ok(wa.startsWith('https://wa.me/601132559998?text=') && decodeURIComponent(wa).includes(rows[0].order_names[0]), wa.slice(0, 80))
        ok(/follow-up due at/.test((await tid(page, 'chase-draft').first().textContent()) ?? ''), 'follow-up due time missing')
        const notes = await rest(`notifications?select=title&title=like.Flexship%20chase%20ready*`)
        ok(notes.length >= 1, 'no "Flexship chase ready" alert')
        // A second sync the same day must not chase the same orders again.
        await api(3000, null, '/api/cron/order-tracker-sync', { headers: { authorization: `Bearer ${CRON}` } })
        const again = await rest('order_flexship_chases?select=id&kind=eq.chase')
        ok(again.length === 1, `${again.length} chase rows after a second sync`)
        ok(btnText === `Message Flexship (${rows[0].order_names.length} orders)`, btnText)
        await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
        ok(!(await tid(page, 'flexship-chase').count()), 'chase dialog still open')
        return `${btnText}; ${rows[0].order_names.length} orders in one draft`
      })
    }
    if (phone) await check(S, 'dialogs fit a 390px screen', () => noOverflow(page))
    await w.assertClean('orders page')

    // Order page.
    await check(S, 'open an order from the list', async () => {
      await tid(page, 'order-search').fill('27803')
      await tid(page, 'order-search-go').click()
      await listReady(page)
      if (phone) await tid(page, 'order-card').first().click()
      else await page.locator('[data-testid="orders-table"] a', { hasText: '#27803' }).click()
      await page.waitForURL(/\/admin\/orders\/27803$/)
      await tid(page, 'team-line').waitFor()
    })
    await check(S, 'order page: top card (order no, status pill, plain line) and the 4-step progress (delivered: all ticked)', async () => {
      ok(/#27803/.test((await tid(page, 'order-head').textContent()) ?? ''), 'order no')
      for (const k of ['paid', 'packed', 'shipped', 'delivered']) ok((await tid(page, `step-${k}`).getAttribute('data-state')) === 'done', `${k} not done`)
      ok(/Delivered\s*\d{1,2} [A-Z][a-z]{2}/.test((await tid(page, 'step-delivered').textContent()) ?? ''), 'delivered time missing')
      ok(!(await tid(page, 'step-due').count()), 'red due on a delivered order')
    })
    await check(S, 'order page: #28121-like order (label made, Shopify fulfilled, no courier scan): Packed ticked at the label, Shipped current + red with the SAME label due as the late list, Delivered not due', async () => {
      // Inserted for this check only and removed after it (it never shows in the list checks).
      const paid = new Date(Date.now() - 3 * 86400_000).toISOString()
      const label = new Date(Date.parse(paid) + 91 * 60_000).toISOString() // 1h31m after payment, as on #28121
      const [o] = await rest('order_tracking', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({
        shopify_order_id: 'gid://shopify/Order/9028121', order_name: '#27890', channel: 'web', placed_at: paid, paid_at: paid,
        customer_name: 'Test Buyer 27890', region: 'peninsula', shopify_fulfilled_at: label, shopify_tracking_no: '630000028121',
        tracking_no: '630000028121', courier: 'J&T Express', label_at: label, flexship_status: 'Complete Distribution', flexship_read_at: label, stage: 'label',
      }) })
      try {
        await rest('order_tracking_events', { method: 'POST', body: JSON.stringify([
          { order_tracking_id: o.id, at: paid, source: 'shopify', kind: 'paid', raw_label: null },
          { order_tracking_id: o.id, at: label, source: 'shopify', kind: 'fulfilled_in_shopify', raw_label: null },
          { order_tracking_id: o.id, at: label, source: 'shopify', kind: 'label', raw_label: null },
          { order_tracking_id: o.id, at: label, source: 'courier', kind: 'label', raw_label: 'Courier page read (no scans yet)' },
        ]) })
        const labelDueIso = execFileSync('npx', ['tsx', '-e', `import { labelDue } from './lib/orders/stages'; import { DEFAULT_TARGETS } from './lib/orders/targets'; process.stdout.write(labelDue({ paid_at: ${JSON.stringify(paid)}, placed_at: null }, DEFAULT_TARGETS).toISOString())`], { cwd: root, encoding: 'utf8' })
        await page.goto('http://localhost:3000/admin/orders/27890')
        await tid(page, 'team-line').waitFor()
        const st = async (k) => tid(page, `step-${k}`).getAttribute('data-state')
        ok(await st('paid') === 'done' && await st('packed') === 'done', `paid ${await st('paid')} packed ${await st('packed')}`)
        ok(await st('shipped') === 'late', `shipped is ${await st('shipped')} (must be the red current step, not ticked)`)
        ok(await st('delivered') === 'todo', `delivered is ${await st('delivered')}`)
        ok(((await tid(page, 'step-packed').textContent()) ?? '').includes(appDayTime(label)), 'Packed time is not the label time')
        ok(!/\d{1,2} [A-Z][a-z]{2}/.test(((await tid(page, 'step-shipped').textContent()) ?? '').replace(/due .*/, '')), 'Shipped shows a done time')
        ok((await tid(page, 'step-due').count()) === 1, 'one red due')
        const due = ((await tid(page, 'step-shipped').locator('[data-testid="step-due"]').textContent()) ?? '').trim()
        ok(due === `due ${appDayTime(labelDueIso)}`, `${due} vs label due ${appDayTime(labelDueIso)}`)
        // The late list (Details) gives the same time for the step.
        await tid(page, 'details-toggle').click()
        const lateText = (await tid(page, 'late-list').textContent()) ?? ''
        ok(lateText.includes(`Label was due ${appDayTime(labelDueIso)}`), lateText)
        ok(!(await tid(page, 'step-delivered').locator('[data-testid="step-due"]').count()), 'due on Delivered')
        await tid(page, 'details-toggle').click()
      } finally {
        await rest(`order_tracking?id=eq.${o.id}`, { method: 'DELETE' })
      }
      await page.goto('http://localhost:3000/admin/orders/27803')
      await tid(page, 'team-line').waitFor()
    })
    await check(S, 'order page: key facts (customer, tel:/mailto: contact, tracking no → courier, expected delivery)', async () => {
      const f = (await tid(page, 'key-facts').textContent()) ?? ''
      ok(/Customer/.test(f) && /Contact/.test(f) && /Tracking no/.test(f) && /Expected delivery/.test(f), f)
      ok((await tid(page, 'contact-phone').getAttribute('href')) === 'tel:+60120007803', await tid(page, 'contact-phone').getAttribute('href'))
      ok(/^mailto:buyer27803@example\.test$/i.test(await tid(page, 'contact-email').getAttribute('href')), await tid(page, 'contact-email').getAttribute('href'))
      ok(/630000000003/.test((await tid(page, 'link-jt').textContent()) ?? ''), 'tracking no is not the courier link')
      ok(!(await tid(page, 'customer-line').count()) && !(await tid(page, 'timeline').count()), 'Details open by default')
      ok(!(await tid(page, 'msg-text').count()), 'Message customer open by default')
      ok(!(await tid(page, 'check-in-done').count()), 'Check-in done still shown')
    })
    await check(S, 'order page: Details fold (customer line, paid, ship to, Flexship status, expected ship, address change, timeline, problems)', async () => {
      await tid(page, 'details-toggle').click()
      await tid(page, 'details').waitFor()
      const d = (await tid(page, 'details').textContent()) ?? ''
      for (const k of ['What the customer would be told', 'Paid', 'Ship to', 'Flexship status', 'Expected ship', 'Address change', 'Timeline', 'Open problems']) ok(d.includes(k), `${k} missing`)
      await tid(page, 'details-toggle').click()
      ok(!(await tid(page, 'details').count()), 'Details did not fold')
      await openDetails(page)
    })
    await check(S, 'order page: summary, customer line, timeline', async () => {
      const team = (await tid(page, 'team-line').textContent()) ?? ''
      const cust = (await tid(page, 'customer-line').textContent()) ?? ''
      ok(team.length > 10, team)
      ok(!/warehouse|flexship|courier|j&t|system|staff/i.test(cust), `customer line: ${cust}`)
      const tl = await tid(page, 'timeline').locator('li').count()
      ok(tl >= 6, `${tl} timeline rows`)
    })
    await check(S, 'order page: links to Shopify, Flexship parcel, J&T', async () => {
      const href = async (id) => tid(page, id).getAttribute('href')
      ok(/^https:\/\/localhost:8443\/admin\/orders\/\d+$/.test(await href('link-shopify')), await href('link-shopify'))
      ok(/order_tracking_search=630000000003/.test(await href('link-flexship')), await href('link-flexship'))
      ok(/jtexpress\.my\/tracking\/630000000003/.test(await href('link-jt')), await href('link-jt'))
      for (const id of ['link-shopify', 'link-flexship', 'link-jt']) ok((await tid(page, id).getAttribute('target')) === '_blank', `${id} not a new tab`)
      ok(!(await tid(page, 'link-whatsapp').count()), 'old plain WhatsApp link still shown')
    })
    await check(S, 'order page: Message customer (closed until tapped; preview, edit, EN/BM, Open in WhatsApp, Copy)', async () => {
      await tapTargets(page, ['open-message-customer', 'details-toggle', 'back-to-orders', 'link-shopify', 'link-flexship'])
      await openCard(page, 'customer')
      ok((await tid(page, 'open-message-customer').getAttribute('aria-expanded')) === 'true', 'not expanded')
      const box = tid(page, 'msg-text')
      const en = await box.inputValue()
      ok(/^Hi \S+! 👋/.test(en) && en.includes('#27803') && en.trimEnd().endsWith('— Xocks Team'), JSON.stringify(en))
      ok(!/warehouse|flexship|courier|j&t|system|staff/i.test(en.replace('— Xocks Team', '')), JSON.stringify(en))
      await tid(page, 'msg-lang-bm').click()
      await page.waitForFunction((p) => document.querySelector('[data-testid="msg-text"]')?.value.startsWith(p), 'Hai ')
      const bm = await box.inputValue()
      ok(/^Hai \S+! 👋/.test(bm) && bm.includes('#27803'), JSON.stringify(bm))
      ok((await tid(page, 'msg-lang-bm').getAttribute('aria-pressed')) === 'true', 'BM not pressed')
      await tid(page, 'msg-lang-en').click()
      await page.waitForFunction((p) => document.querySelector('[data-testid="msg-text"]')?.value.startsWith(p), 'Hi ')
      ok((await box.inputValue()) === en, 'EN text not back after switching')
      const edited = `${en}\nE2E edit ${vp.width} & co`
      await box.fill(edited)
      const wa = await tid(page, 'msg-open-wa').getAttribute('href')
      ok(wa === `https://wa.me/60120007803?text=${encodeURIComponent(edited)}`, `WhatsApp link ${wa}`)
      ok((await tid(page, 'msg-open-wa').getAttribute('target')) === '_blank', 'Open in WhatsApp not a new tab')
      await tid(page, 'msg-copy').click()
      await toast(page, /Copied/)
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => null))
      ok(clip === null || clip === edited, `clipboard: ${JSON.stringify(clip)}`)
      ok(/Nothing is sent until you press send in WhatsApp/.test((await tid(page, 'message-customer').textContent()) ?? ''), 'note missing')
      for (const id of ['msg-lang-en', 'msg-lang-bm', 'msg-open-wa', 'msg-copy']) {
        const b = await tid(page, id).boundingBox()
        ok(b && b.height >= 40, `${id} is ${b?.height}px tall`)
      }
    })
    await check(S, 'Message customer closes on a second tap', async () => {
      await tid(page, 'open-message-customer').click()
      ok(!(await tid(page, 'msg-text').count()), 'still open')
    })
    if (phone) await check(S, 'order page fits a 390px screen', async () => { await openCard(page, 'customer'); await noOverflow(page) })
    await check(S, 'Message Flexship: hidden for a delivered order', async () => {
      ok(!(await tid(page, 'open-message-flexship').count()) && !(await tid(page, 'message-flexship').count()), 'Message Flexship shown on a delivered order')
    })
    await check(S, 'Message Flexship: not-in-Flexship order (tags, ask, block, ship-to from Shopify, edit, Copy, Open in WhatsApp)', async () => {
      await page.goto('http://localhost:3000/admin/orders/27805')
      await tid(page, 'team-line').waitFor()
      // Refused and late: Packed is the current step, red, with its due time.
      ok((await tid(page, 'step-paid').getAttribute('data-state')) === 'done' && (await tid(page, 'step-packed').getAttribute('data-state')) === 'late', 'progress')
      ok(/^due \d{1,2} [A-Z][a-z]{2}, /.test(((await tid(page, 'step-due').textContent()) ?? '').trim()), 'due time')
      // Both buttons, Message Flexship after Message customer; closed until tapped; one card at a time.
      const [mb, fb] = [await tid(page, 'open-message-customer').boundingBox(), await tid(page, 'open-message-flexship').boundingBox()]
      ok(mb && fb && (fb.x > mb.x || fb.y > mb.y), 'button order')
      ok(!(await tid(page, 'message-flexship').count()), 'open by default')
      await tapTargets(page, ['open-message-customer', 'open-message-flexship', 'detail-resolve', 'detail-ack'])
      await openCard(page, 'customer')
      await openCard(page, 'flexship')
      ok(!(await tid(page, 'msg-text').count()), 'both cards open')
      const card = tid(page, 'message-flexship')
      const box = tid(page, 'fx-text')
      const m = await box.inputValue()
      const j = JSON.stringify(m)
      ok(m.startsWith("@Roy (Fulfilment Centre) @~R'z @~ateneykin98 hi, these orders didn't come into Flexship, can help create them today?\n\n*#27805* (Shopify)\n"), j)
      ok(m.includes("What's needed: create order\n"), j)
      ok(m.includes('SKU: PKOLO MEE ×1 (not found in Flexship)\n'), j)
      ok(m.includes('Name: Test Buyer 27805\nPhone: +60120007805\nAddress: 05 Jalan Ujian, Taman Contoh, 43000 Kajang, Selangor\n'), j)
      ok(/\nDO: none · Status: refused \(.+\) · Stuck since .+\n\nThank you! 🙏$/.test(m), j)
      ok(!(await tid(page, 'fx-shipto-error').count()), 'ship-to error shown')
      const edited = `${m}\n(E2E ${vp.width})`
      await box.fill(edited)
      const wa = await tid(page, 'fx-open-wa').getAttribute('href')
      ok(wa === `https://wa.me/601132559998?text=${encodeURIComponent(edited)}`, `wa.me ${wa}`)
      ok((await tid(page, 'fx-open-wa').getAttribute('target')) === '_blank', 'not a new tab')
      await tid(page, 'fx-copy').click()
      await toast(page, /Copied: paste it in the Flexship group/)
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => null))
      ok(clip === null || clip === edited, `clipboard ${JSON.stringify(clip)}`)
      ok(/Nothing is sent from XCMS/.test((await card.textContent()) ?? ''), 'note missing')
      // The grey chase line under the buttons. #27805 was chased by this run's sync (a draft),
      // so it must match its chase history rows exactly.
      const line = tid(page, 'fx-chase-line')
      const [o5] = await rest('order_tracking?select=id&order_name=eq.%2327805')
      const hist = (await rest(`case_events?select=at,body,cases!inner(order_tracking_id)&cases.order_tracking_id=eq.${o5.id}&kind=eq.alert_sent&body=like.Flexship*&order=at.asc`))
        .filter((e) => /^Flexship (chase|reminder) /.test(e.body))
      const wantLine = hist.length ? `Already chased ${hist.length} time${hist.length === 1 ? '' : 's'}, last ${appDayTime(hist.at(-1).at)}` : null
      const lineText = ((await line.textContent()) ?? '').trim()
      ok(wantLine ? lineText === wantLine : /^Chase due \d{1,2} [A-Z][a-z]{2}, \d{1,2}(:\d\d)?(am|pm)$/.test(lineText), `chase line ${lineText} (want ${wantLine ?? 'Chase due …'})`)
      const [btns, lb] = [await tid(page, 'fx-open-wa').boundingBox(), await line.boundingBox()]
      ok(btns && lb && lb.y >= btns.y + btns.height, 'chase line not under the buttons')
      const [lc, nc, ls] = await line.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.nextElementSibling).color, parseFloat(getComputedStyle(el).fontSize)])
      ok(lc === nc && ls <= 12, `chase line ${lc} ${ls}px, note ${nc} (small grey)`)
      for (const id of ['fx-copy', 'fx-open-wa']) {
        const b = await tid(page, id).boundingBox()
        ok(b && b.height >= 40, `${id} is ${b?.height}px tall`)
      }
      const fs = await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
      if (phone) ok(fs >= 16, `textarea font ${fs}px on a phone`)
      // Nothing written to Shopify.
      const log = await (await fetch('http://127.0.0.1:8444/log')).json()
      ok(!log.log.some((l) => l.mutation), 'a Shopify mutation was sent')
      if (phone) await noOverflow(page)
    })

    await check(S, 'refused #28083-like order (#27812): case lists the refused SKUs; Message Flexship SKU line lists all 11 items, 7 marked', async () => {
      const FOODIE = ['PCLAYPOT CHICKEN RICE', 'PCHAR KEUY TEOW', 'PWAN TAN HOR', 'PKOLO MEE', 'PBANANA LEAF', 'PFISH HEAD CURRY', 'PKAM HEONG CRAB']
      await page.goto('http://localhost:3000/admin/orders/27812')
      await tid(page, 'team-line').waitFor()
      ok(/Refused/i.test((await tid(page, 'order-head').textContent()) ?? ''), 'stage not refused')
      await openDetails(page)
      await openCard(page, 'flexship')
      const cards = await tid(page, 'case-card').allTextContents()
      const rc = cards.find((t) => /Flexship refused the order/.test(t))
      ok(rc && rc.includes(`Product not found: ${FOODIE.join(', ')}`), `refused case: ${rc?.slice(0, 300)}`)
      ok(!cards.some((t) => /link problem|stopped pulling/i.test(t) && /open/i.test(t) && !/resolved/i.test(t)), 'an open link-down case on a refused order')
      const m = await tid(page, 'fx-text').inputValue()
      const line = m.split('\n').find((l) => l.startsWith('SKU: '))
      ok(line, `no SKU line: ${JSON.stringify(m)}`)
      const parts = line.slice(5).split(', ')
      ok(parts.length === 11, `${parts.length} items: ${line}`)
      ok(parts.filter((x) => x.endsWith(' (not found in Flexship)')).length === 7, line)
      ok(FOODIE.every((k) => parts.includes(`${k} ×1 (not found in Flexship)`)), line)
      ok(['KB-8B ×2', 'C26 ×1', 'H10 ×1', 'GX ×1'].every((k) => parts.includes(k)), line)
      ok(/\nDO: none · Status: refused \(Product not found: PCLAYPOT CHICKEN RICE, .+\) · Stuck since .+\n\nThank you! 🙏$/.test(m), JSON.stringify(m))
      for (const id of ['fx-copy', 'fx-open-wa']) {
        const b = await tid(page, id).boundingBox()
        ok(b && b.height >= 40, `${id} is ${b?.height}px tall`)
      }
      if (vp.width === 1280) writeFileSync(`${outDir}/card-27812.txt`, m)
      if (phone) await noOverflow(page)
    })
    await check(S, 'POS-only error log (#27813, "Location ID not match orders"): not refused, no case from it', async () => {
      const [o] = await rest('order_tracking?select=stage,flexship_refused_reason&order_name=eq.%2327813')
      ok(o && o.flexship_refused_reason === null && o.stage !== 'refused', JSON.stringify(o))
      const cs = await rest('cases?select=order_name,type,summary&or=(summary.ilike.*location%20id*,type.eq.refused_by_flexship)')
      ok(!cs.some((c) => /location id/i.test(c.summary)), 'a case mentions the POS row')
      ok(!cs.some((c) => c.order_name === '#27813'), JSON.stringify(cs))
      await page.goto('http://localhost:3000/admin/orders/27813')
      await tid(page, 'team-line').waitFor()
      await openDetails(page)
      const cards = await tid(page, 'case-card').allTextContents()
      ok(!cards.some((t) => /Location ID|refused/i.test(t)), `case cards: ${cards.join(' | ').slice(0, 300)}`)
      ok(!/Refused/i.test((await tid(page, 'order-head').textContent()) ?? ''), 'stage shows refused')
      if (phone) await noOverflow(page)
    })

    await check(S, 'Message Flexship: once chased, the grey line reads "Already chased N time(s), last <day time>" (from the history, read only)', async () => {
      const [o] = await rest('order_tracking?select=id&order_name=eq.%2327805')
      const cs = await rest(`cases?select=id&order_tracking_id=eq.${o.id}&order=opened_at.asc`)
      await page.goto('http://localhost:3000/admin/orders/27805')
      await openCard(page, 'flexship')
      const stuckAt = ((await tid(page, 'fx-stuck-at').textContent()) ?? '').trim()
      const n0 = Number((((await tid(page, 'fx-chase-line').textContent()) ?? '').match(/^Already chased (\d+) time/) ?? [, 0])[1])
      // Two later rows (a day and two days from now), added one at a time.
      const at1 = new Date(Math.ceil(Date.now() / 3600_000) * 3600_000 + 24 * 3600_000).toISOString()
      const at2 = new Date(Date.parse(at1) + 24 * 3600_000 + 30 * 60_000).toISOString()
      const row = (at, word, n) => ({ case_id: cs[0].id, at, actor: 'system', kind: 'alert_sent', body: `Flexship ${word} [${stuckAt}] draft · e2e-chase-${n}` })
      const plural = (n) => `${n} time${n === 1 ? '' : 's'}`
      // With no history yet, the first row is the chase; after a chase, they are reminders.
      await rest('case_events', { method: 'POST', body: JSON.stringify([row(at1, n0 ? 'reminder' : 'chase', 1)]) })
      try {
        const before = await (await fetch('http://127.0.0.1:8444/log')).json()
        await page.reload()
        await openCard(page, 'flexship')
        await tid(page, 'fx-chase-line').waitFor()
        let t = (await tid(page, 'fx-chase-line').textContent()) ?? ''
        ok(t === `Already chased ${plural(n0 + 1)}, last ${appDayTime(at1)}`, t)
        await rest('case_events', { method: 'POST', body: JSON.stringify([row(at2, 'reminder', 2)]) })
 await page.reload()
        await openCard(page, 'flexship')
        await tid(page, 'fx-chase-line').waitFor()
        t = (await tid(page, 'fx-chase-line').textContent()) ?? ''
        ok(t === `Already chased ${plural(n0 + 2)}, last ${appDayTime(at2)}`, t)
        // Read only: the page adds no history row and writes nothing to Shopify.
        const evs = await rest(`case_events?select=id&case_id=eq.${cs[0].id}&body=like.*e2e-chase-*`)
        ok(evs.length === 2, `test rows ${evs.length}`)
        const after = await (await fetch('http://127.0.0.1:8444/log')).json()
        ok(!after.log.slice(before.log.length).some((l) => l.mutation), 'a Shopify mutation was sent')
        if (phone) await noOverflow(page)
        return t
      } finally {
        await rest(`case_events?body=like.*e2e-chase-*`, { method: 'DELETE' })
      }
    })

    await check(S, 'order page: a "Product not found" refusal names the Shopify SKUs and what to do', async () => {
      await page.goto('http://localhost:3000/admin/orders/27805')
      await tid(page, 'team-line').waitFor()
      await openDetails(page)
      const body = (await page.locator('body').textContent()) ?? '' // closed problems too
      ok(/Shopify SKUs: PKOLO MEE ×1 · SKU not in Flexship — place by hand or fix the SKU/.test(body), body.slice(0, 600))
    })
    await check(S, 'order page: add a note to a case (kept after reload)', async () => {
      await page.goto('http://localhost:3000/admin/orders/27804')
      await openDetails(page)
      await tid(page, 'case-card').first().waitFor()
      const note = `E2E note ${vp.width}`
      await tid(page, 'detail-note').first().click()
      await page.locator('#case-note').fill(note)
      await tid(page, 'case-action-save').click()
      await toast(page, /Note added/)
      await page.reload()
      await openDetails(page)
      await tid(page, 'case-history').filter({ hasText: note }).first().waitFor()
    })
    await check(S, 'order page: Seen and Mark as handled buttons', async () => {
      // Pick an order that still has an open case (the desktop run already closed some).
      const list = await (await page.request.get('http://localhost:3000/api/admin/orders')).json()
      const target = (list.needs_action.find((n) => n.status === 'open' && n.type === 'refused_by_flexship') ?? list.needs_action.find((n) => n.status === 'open'))?.order_name ?? list.needs_action[0]?.order_name
      ok(target, 'no open case left to act on')
      await page.goto(`http://localhost:3000/admin/orders/${encodeURIComponent(target.replace(/^#/, ''))}`)
      await tid(page, 'detail-resolve').first().waitFor()
      const ack = tid(page, 'detail-ack').first()
      if (await ack.count()) {
        await ack.click()
        await tid(page, 'case-action-save').click()
        await toast(page, /marked as seen/)
      }
      await tid(page, 'detail-resolve').first().click()
      await page.locator('#case-note').fill('E2E: refusal sorted in Flexship')
      await tid(page, 'case-action-save').click()
      await toast(page, /marked as handled/)
      await page.reload()
      await openDetails(page)
      await tid(page, 'closed-cases').waitFor()
      ok(/Handled/.test((await tid(page, 'closed-cases').textContent()) ?? ''), 'not in closed problems')
    })
    await check(S, 'order page: unknown order shows a clear message', async () => {
      w.allow.push((r) => r.status() === 404 && r.url().includes('/api/admin/orders/99999'))
      await page.goto('http://localhost:3000/admin/orders/99999')
      await tid(page, 'order-error').waitFor()
    })
    await check(S, 'back link returns to Orders', async () => {
      await tid(page, 'back-to-orders').click()
      await page.waitForURL(/\/admin\/orders$/)
    })
    await check(S, 'notification for a new case links to Orders', async () => {
      await page.goto('http://localhost:3000/admin/notifications')
      const link = page.getByRole('link', { name: 'Open Orders' }).first()
      await link.waitFor()
      await link.click()
      await page.waitForURL(/\/admin\/orders$/)
    })
    await w.assertClean('order pages')
  } catch (e) {
    record(S, 'flow aborted', false, String(e?.message ?? e).split('\n')[0])
  } finally {
    await page.screenshot({ path: path.join(outDir, `admin-${vp.width}.png`), fullPage: true }).catch(() => {})
    await context.close()
  }
}

async function failureFlow(browser, cookies) {
  const S = 'Flexship problems @ 1280'
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  await context.addCookies(cookies.admin)
  const page = await context.newPage()
  const w = watch(page, S)
  try {
    await page.goto('http://localhost:3000/admin/orders')
    const before = (await api(3000, cookies.admin, '/api/admin/orders/27802')).body?.status?.flexship_status
    await check(S, 'changed page layout: one red line "Flexship couldn\'t be read at <time> — showing the last good data", reason kept, last good data kept', async () => {
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await flexMode('changed')
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      const b = tid(page, 'flexship-banner')
      await b.waitFor()
      const text = ((await b.textContent()) ?? '').trim()
      ok(/^Flexship couldn.t be read at \d{1,2}(:\d\d)?(am|pm) — showing the last good data$/.test(text), text)
      const reason = (await b.getAttribute('data-reason')) ?? ''
      ok(/(Reference|Status|column)/i.test(reason), reason)
      await tid(page, 'settings-menu').click()
      ok(/failed \(/.test((await tid(page, 'flexship-last-read').textContent()) ?? ''), 'reason not in the ⚙ menu')
      await page.keyboard.press('Escape')
      const after = (await api(3000, cookies.admin, '/api/admin/orders/27802')).body?.status?.flexship_status
      ok(after === before && after, `status ${before} → ${after}`)
      return `${text} [${reason.slice(0, 100)}]`
    })
    await check(S, 'captcha at sign-in: stops and says so', async () => {
      await flexMode('captcha')
      await flexExpire()
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      await page.locator('[data-testid="flexship-banner"][data-reason*="captcha" i]').waitFor()
    })
    await check(S, 'sign-in that silently bounces back to the sign-in page is caught; no cases opened or closed', async () => {
      await flexMode('bounce')
      await flexExpire()
      const countCases = async () => (await rest('cases?select=id,status')).map((c) => `${c.id}:${c.status}`).sort().join()
      const before = await countCases()
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      await page.locator('[data-testid="flexship-banner"][data-reason*="not kept"]').waitFor()
      const runs = await rest('order_tracker_runs?select=flexship_ok,flexship_error,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      ok(runs[0]?.flexship_ok === false, `flexship_ok ${runs[0]?.flexship_ok}`)
      ok(/not kept/.test(runs[0]?.summary?.flexship?.error ?? '') && !runs[0]?.summary?.shopify?.error, JSON.stringify(runs[0]?.summary ?? {}).slice(0, 200))
      ok((await countCases()) === before, 'cases changed while Flexship sign-in failed')
    })
    await check(S, 'an order not in Flexship (no results table, "You have not made any previous orders!") is "not in Flexship yet"; the run reads on', async () => {
      await flexMode('ok')
      // #27805 has no row in Flexship. Make it the first order read (earliest due), and every open
      // order due for a read, so the run must carry on past it.
      const open = (await rest('order_tracking?select=id,order_name,stage&stage=not.in.(done,cancelled,delivered,check_in_due)&is_test=eq.false'))
      for (const o of open) await rest(`order_tracking?id=eq.${o.id}`, { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await rest('order_tracking?order_name=eq.%2327805', { method: 'PATCH', body: JSON.stringify({ due_at: '2026-12-01T00:00:00Z' }) })
      const seen = (await flexLog()).length
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      const refs = (await flexLog()).slice(seen).filter((l) => l.route === 'account/order').map((l) => l.ref)
      ok(refs[0] === '#27805', `searched ${refs.join(',')}`)
      ok(refs.length === open.length, `${refs.length} of ${open.length} searched`)
      const runs = await rest('order_tracker_runs?select=flexship_ok,flexship_error,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      ok(runs[0]?.flexship_ok === true && !runs[0]?.flexship_error, JSON.stringify(runs[0] ?? {}).slice(0, 200))
      const after = await rest('order_tracking?select=order_name,flexship_status,flexship_read_at&stage=not.in.(done,cancelled,delivered,check_in_due)&is_test=eq.false')
      ok(after.every((r) => r.flexship_read_at > '2026-12-02'), JSON.stringify(after).slice(0, 200))
      ok(!after.find((r) => r.order_name === '#27805')?.flexship_status, 'no status invented')
      ok(!(await tid(page, 'flexship-banner').count()), 'failure banner shown')
      return `${refs.length} searched, #27805 first`
    })
    await check(S, 'slow portal: a timed-out GET is tried once more and the run works', async () => {
      await flexMode('ok')
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await flexSlow({ method: 'GET', route: 'account/order', ms: 7000, times: 1 })
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      await flexSlow({})
      const runs = await rest('order_tracker_runs?select=flexship_ok,flexship_error,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      ok(runs[0]?.flexship_ok === true && !runs[0]?.flexship_error, JSON.stringify(runs[0] ?? {}).slice(0, 200))
      ok(runs[0]?.summary?.flexship?.retries >= 1, `retries ${runs[0]?.summary?.flexship?.retries}`)
      ok((await flexLog()).filter((l) => l.method === 'POST').every((l) => l.route === 'account/login/getForm'), 'only the sign-in POST')
      return `retries ${runs[0].summary.flexship.retries}`
    })
    await check(S, 'sign-in POST that times out is not sent again; filed under flexship', async () => {
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      const postsBefore = (await flexLog()).filter((l) => l.method === 'POST').length
      await flexExpire()
      await flexSlow({ method: 'POST', route: 'account/login/getForm', ms: 7000, times: 1 })
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      await flexSlow({})
      const posts = (await flexLog()).filter((l) => l.method === 'POST').length - postsBefore
      ok(posts === 1, `${posts} sign-in POSTs`)
      const runs = await rest('order_tracker_runs?select=flexship_ok,flexship_error,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      ok(runs[0]?.flexship_ok === false && /could not reach Flexship \(TimeoutError/.test(runs[0]?.flexship_error ?? ''), runs[0]?.flexship_error)
      ok(!runs[0]?.summary?.shopify?.error, 'filed under Shopify')
    })
    await check(S, 'Flexship session kept between runs: the next refresh signs in with no request; region and Flexship ms in the summary', async () => {
      await flexMode('ok')
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await clickRefresh(page) // signs in again (the last run's sign-in failed) and keeps the session
      await toast(page, /Refreshed/, 90_000)
      const before = (await flexLog()).length
      await rest('order_tracking?order_name=eq.%2327802', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      const l = (await flexLog()).slice(before)
      ok(!l.some((x) => x.method === 'POST' || x.route.startsWith('account/login') || x.route === 'account/logout'), `sign-in or sign-out on a kept session: ${l.map((x) => x.route).join(' ')}`)
      ok(l.some((x) => x.route === 'account/order'), 'no order read')
      const [r] = await rest('order_tracker_runs?select=flexship_ok,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      const f = r?.summary?.flexship ?? {}
      ok(r?.flexship_ok === true && f.sessionReused === true && f.signIns === 0 && typeof f.totalMs === 'number' && 'region' in (r?.summary ?? {}), JSON.stringify(r?.summary ?? {}).slice(0, 300))
    })
    await check(S, 'bad J&T tracking pages (unreadable, HTTP 500) are recorded; the run reads on; the real page shape reads', async () => {
      await flexMode('ok')
      const open = (await rest('order_tracking?select=id,order_name,stage&stage=not.in.(done,cancelled,delivered,check_in_due)&is_test=eq.false'))
      const names = open.map((o) => o.order_name)
      ok(['#27801', '#27802', '#27804'].every((n) => names.includes(n)), `open: ${names.join(',')}`)
      // Three orders handed to J&T: #27801's page is unreadable (read first), #27804's answers
      // HTTP 500, #27802's is the real nested-div page (newest item has the "outfordelivery" class).
      await flexShipped({ '#27801': '630000000001', '#27802': '630000000002', '#27804': '630000000004' })
      await flexTracking({ '630000000001': 'tracking-changed.html', '630000000004': 'http500', '630000000002': 'tracking-transit.html' })
      for (const o of open) await rest(`order_tracking?id=eq.${o.id}`, { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await rest('order_tracking?order_name=eq.%2327801', { method: 'PATCH', body: JSON.stringify({ due_at: '2026-11-30T00:00:00Z' }) })
      const seen = (await flexLog()).length
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      const l = (await flexLog()).slice(seen)
      const trackingReads = l.filter((x) => x.route.startsWith('information/order_tracking')).length
      ok(trackingReads >= 3, `${trackingReads} tracking pages read`)
      ok(l.filter((x) => x.method === 'POST').every((x) => x.route === 'account/login/getForm'), 'only the sign-in POST')
      const runs = await rest('order_tracker_runs?select=flexship_ok,flexship_error,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      const f = runs[0]?.summary?.flexship ?? {}
      ok(runs[0]?.flexship_ok === false, 'recorded as a Flexship error')
      ok(/#27801 tracking page: no scan rows/.test(runs[0]?.flexship_error ?? ''), runs[0]?.flexship_error)
      ok(f.trackingFailed === 2, `trackingFailed ${f.trackingFailed}`)
      ok(f.ordersRead === f.due, `${f.ordersRead} of ${f.due} read`)
      const after = await rest('order_tracking?select=order_name,flexship_status,tracking_no,flexship_read_at,picked_up_at,last_scan_place&order_name=in.(%2327801,%2327802,%2327804)')
      ok(after.every((r) => r.flexship_read_at > '2026-12-02' && r.flexship_status === 'Stock Out'), JSON.stringify(after).slice(0, 300))
      const o2 = after.find((r) => r.order_name === '#27802')
      ok(o2?.picked_up_at && o2.last_scan_place === 'CHERAS', JSON.stringify(o2))
      const ev = await rest(`order_tracking_events?select=kind,place,raw_label&source=eq.courier&order_tracking_id=eq.${open.find((o) => o.order_name === '#27802').id}`)
      ok(ev.some((e) => e.raw_label === '到件扫描' && e.place === 'CHERAS') && !ev.some((e) => e.kind === 'out_for_delivery'), JSON.stringify(ev))
      await page.locator('[data-testid="flexship-banner"][data-reason*="tracking page"]').waitFor()
      await flexShipped({}); await flexTracking({})
      return `${f.ordersRead}/${f.due} read, ${f.trackingFailed} tracking pages failed`
    })
    await check(S, 'a GDEX parcel (MY… number, day-first dates, English statuses) is read from the tracking page', async () => {
      await flexMode('ok')
      const [o4] = await rest('order_tracking?select=id&order_name=eq.%2327804')
      // #27804 already shows Stock Out with a tracking no, so the run reads only its tracking page.
      await rest(`order_tracking?id=eq.${o4.id}`, { method: 'PATCH', body: JSON.stringify({ tracking_no: 'MY0000000004', flexship_status: 'Stock Out', flexship_read_at: '2026-12-01T00:00:00Z' }) })
      await flexTracking({ MY0000000004: 'tracking-gdex.html' })
      const seen = (await flexLog()).length
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      ok((await flexLog()).slice(seen).some((x) => x.route.startsWith('information/order_tracking')), 'tracking page not read')
      const runs = await rest('order_tracker_runs?select=flexship_ok,flexship_error,summary&kind=eq.refresh&order=started_at.desc&limit=1')
      ok(runs[0]?.flexship_ok === true && !runs[0]?.summary?.flexship?.trackingFailed, JSON.stringify(runs[0] ?? {}).slice(0, 200))
      const [o] = await rest('order_tracking?select=picked_up_at,delivered_at,last_scan_place,courier&order_name=eq.%2327804')
      ok(o.delivered_at?.startsWith('2026-11-19T04:06:07') && o.picked_up_at?.startsWith('2026-11-18T07:28:37') && o.last_scan_place === 'Bangi' && o.courier === 'GDEX', JSON.stringify(o))
      const ev = await rest(`order_tracking_events?select=kind&source=eq.courier&order_tracking_id=eq.${o4.id}`)
      ok(['picked_up', 'arrived', 'out_for_delivery', 'delivered'].every((k) => ev.some((e) => e.kind === k)), JSON.stringify(ev))
      await flexTracking({})
      return `delivered ${o.delivered_at}, ${ev.length} scans`
    })
    await check(S, 'sent by hand (Office): Insufficient Stock + Shopify GDEX number = no stock case, tracked from Shopify, shown on the order', async () => {
      await flexMode('ok')
      const [o4] = await rest('order_tracking?select=id&order_name=eq.%2327804')
      // Like BOOM collab orders: Flexship says Insufficient Stock for ever, Office sent it with GDEX.
      await rest(`order_tracking?id=eq.${o4.id}`, { method: 'PATCH', body: JSON.stringify({
        flexship_status: 'Insufficient Stock', flexship_stock_issue: true, shopify_fulfilled_at: '2026-11-18T07:00:00Z',
        shopify_tracking_no: 'MY0000000004', tracking_no: null, courier: null, label_at: null, picked_up_at: null, last_scan_at: null,
        last_scan_place: null, out_for_delivery_at: null, delivered_at: null, stage: 'in_flexship', flexship_read_at: '2026-12-01T00:00:00Z',
      }) })
      await fetch('http://127.0.0.1:8444/set', { method: 'POST', body: JSON.stringify({ fulfil: { '#27804': 'MY 0000000004' } }) })
      await flexTracking({ MY0000000004: 'tracking-gdex.html' })
      const seen = (await flexLog()).length
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      const log = (await flexLog()).slice(seen)
      ok(!log.some((x) => /27804/.test(x.ref ?? '')), 'sent by hand: Flexship was searched again')
      ok(log.some((x) => x.route.startsWith('information/order_tracking')), 'tracking page not read')
      const [o] = await rest('order_tracking?select=flexship_stock_issue,tracking_no,courier,delivered_at&order_name=eq.%2327804')
      ok(o.flexship_stock_issue === false && o.tracking_no === 'MY0000000004' && o.courier === 'GDEX' && o.delivered_at?.startsWith('2026-11-19T04:06:07'), JSON.stringify(o))
      const stock = await rest('cases?select=case_no&order_name=eq.%2327804&type=in.(insufficient_stock,fulfilled_not_shipped)&status=in.(open,acknowledged)')
      ok(stock.length === 0, `stock case still open: ${JSON.stringify(stock)}`)
      await page.goto('http://localhost:3000/admin/orders/27804')
      await tid(page, 'sent-by-hand').waitFor()
      ok((await tid(page, 'sent-by-hand').innerText()).trim() === 'Sent by hand (Office)')
      ok(/MY0000000004 · GDEX/.test(await page.locator('body').innerText()), 'courier GDEX not shown')
      ok(/^Sent by hand \(Office\)\./.test((await tid(page, 'team-line').innerText()).trim()), await tid(page, 'team-line').innerText())
      // Delivered 19 Nov: far outside the 7-day check-in window, so done with no check-in.
      ok(/Delivered on 19 Nov\. No check-in \(delivered more than 7 days ago\)\.$/.test((await tid(page, 'team-line').innerText()).trim()), await tid(page, 'team-line').innerText())
      const [d4] = await rest('order_tracking?select=stage,checked_in_at&order_name=eq.%2327804')
      ok(d4.stage === 'done' && d4.checked_in_at === null, `old delivery not skipped to done: ${JSON.stringify(d4)}`)
      ok((await tid(page, 'link-jt').count()) === 0, 'no J&T link for a GDEX number')
      await flexTracking({})
      await page.goto('http://localhost:3000/admin/orders')
      return `stock flag cleared, ${o.courier} ${o.tracking_no} delivered ${o.delivered_at}`
    })
    await check(S, 'back to normal: banner goes away', async () => {
      await flexMode('ok')
      await clickRefresh(page)
      await toast(page, /Refreshed/, 90_000)
      await page.waitForLoadState('networkidle')
      ok(!(await tid(page, 'flexship-banner').count()), 'banner still shown')
    })
    await w.assertClean('Flexship problems')
  } catch (e) {
    record(S, 'flow aborted', false, String(e?.message ?? e).split('\n')[0])
  } finally {
    await flexShipped({}); await flexTracking({})
    await flexMode('ok')
    await context.close()
  }
}

async function opsFlow(browser, cookies, vp) {
  const S = `ops_manager @ ${vp.width}`
  const context = await browser.newContext({ viewport: vp })
  await context.addCookies(cookies.ops)
  const page = await context.newPage()
  const w = watch(page, S)
  try {
    await page.goto('http://localhost:3000/admin/orders')
    await check(S, 'Orders page loads with cases and orders', async () => {
      await tid(page, 'needs-list').waitFor()
      ok((await rowsShown(page, vp.width < 500)) > 0, 'no orders')
    })
    await check(S, '⚙ menu has Targets but no "Test Flexship connection" (super admin only)', async () => {
      await tid(page, 'settings-menu').click()
      await tid(page, 'open-targets').waitFor()
      ok(!(await tid(page, 'flexship-test').count()), 'Test Flexship shown')
      await page.keyboard.press('Escape')
    })
    await check(S, 'Targets panel opens for ops', async () => {
      await menuItem(page, 'open-targets')
      await page.locator('#t-labelHours').waitFor()
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
    })
    if (vp.width < 500) await check(S, 'fits a 390px screen', () => noOverflow(page))
    await w.assertClean('ops')
  } catch (e) {
    record(S, 'flow aborted', false, String(e?.message ?? e).split('\n')[0])
  } finally {
    await context.close()
  }
}

// "Message customer" on one order moved through every stage (facts patched; the page computes the
// stage from them with the real clock). Checks the text, edit, EN/BM, the wa.me link, Copy, the
// note, tap targets and (390 px) sideways overflow. Writes each stage's EN and BM text to
// <outDir>/messages-<width>.txt.
async function messageSweepFlow(browser, cookies, vp) {
  const S = `Message customer, every stage @ ${vp.width}`
  const context = await browser.newContext({ viewport: vp, permissions: ['clipboard-read', 'clipboard-write'], ...(vp.width < 500 ? { isMobile: true, hasTouch: true } : {}) })
  await context.addCookies(cookies.admin)
  const page = await context.newPage()
  const w = watch(page, S)
  const [src] = await rest('order_tracking?select=*&order_name=eq.%2327803')
  const H = 3600_000
  const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString()
  const name = '#27990'
  const blank = {
    shopify_fulfilled_at: null, shopify_tracking_no: null, shopify_cancelled: false, flexship_status: null, flexship_refused_reason: null,
    flexship_stock_issue: false, flexship_read_at: iso(0.5 * H), label_at: null, tracking_no: null, courier: null, picked_up_at: null,
    last_scan_at: null, last_scan_place: null, out_for_delivery_at: null, delivered_at: null, problem_scan_at: null, checked_in_at: null,
    paid_at: iso(1 * H), placed_at: iso(1 * H), region: 'peninsula', ship_state: 'Selangor', customer_name: 'Aisyah Test', phone: '60120007990',
  }
  const { id, created_at, updated_at, ...rest0 } = src
  await rest(`order_tracking?order_name=eq.${encodeURIComponent(name)}`, { method: 'DELETE' })
  await rest('order_tracking', { method: 'POST', body: JSON.stringify({ ...rest0, ...blank, order_name: name, shopify_order_id: 'gid://shopify/Order/27990', is_test: false }) })
  const jt = { tracking_no: '630000027990', courier: 'J&T Express', label_at: iso(5 * H), flexship_status: 'Stock Out' }
  const stages = [
    ['placed_paid', {}],
    ['in_flexship', { flexship_status: 'Pending' }],
    ['refused', { flexship_refused_reason: 'Product not found' }],
    ['label', jt],
    ['picked_up', { ...jt, picked_up_at: iso(4 * H) }],
    ['in_transit', { ...jt, picked_up_at: iso(4 * H), last_scan_at: iso(2 * H), last_scan_place: 'J&T Shah Alam Gateway' }],
    ['out_for_delivery', { ...jt, picked_up_at: iso(4 * H), out_for_delivery_at: iso(1 * H) }],
    ['delivered', { ...jt, picked_up_at: iso(30 * H), delivered_at: iso(2 * H) }],
    ['check_in_due', { ...jt, picked_up_at: iso(5 * 24 * H), delivered_at: iso(4 * 24 * H) }],
    ['done', { ...jt, picked_up_at: iso(5 * 24 * H), delivered_at: iso(4 * 24 * H), checked_in_at: iso(1 * H) }],
    ['done (sent by hand, no tracking)', { shopify_fulfilled_at: iso(26 * H), flexship_status: 'Insufficient Stock' }],
    ['late (not shipped)', { paid_at: iso(8 * 24 * H), placed_at: iso(8 * 24 * H) }],
    ['late (in transit)', { ...jt, paid_at: iso(8 * 24 * H), placed_at: iso(8 * 24 * H), label_at: iso(7 * 24 * H), picked_up_at: iso(7 * 24 * H), last_scan_at: iso(2 * H), last_scan_place: 'Ipoh DC' }],
    ['cancelled', { shopify_cancelled: true }],
  ]
  const out = []
  try {
    for (const [label, facts] of stages) {
      await check(S, label, async () => {
        await rest(`order_tracking?order_name=eq.${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ ...blank, ...facts }) })
        await page.goto('http://localhost:3000/admin/orders/27990')
        await tid(page, 'team-line').waitFor()
        const head = (await tid(page, 'order-head').textContent()) ?? ''
        if (label === 'cancelled') {
          ok(!(await tid(page, 'message-customer').count()) && !(await tid(page, 'open-message-customer').count()), 'card shown for a cancelled order')
          ok(!(await tid(page, 'message-flexship').count()), 'Message Flexship shown for a cancelled order')
          ok(!(await page.getByText('Open in WhatsApp').count()), 'Open in WhatsApp shown')
          out.push(`=== cancelled (${head})\n(no message, card hidden)\n`)
          return 'hidden'
        }
        // Message Flexship: only while stuck at Flexship (never delivered / done / sent by hand).
        const fxWanted = ['placed_paid', 'in_flexship', 'refused', 'late (not shipped)'].includes(label)
        const fxShown = (await tid(page, 'open-message-flexship').count()) > 0
        ok(fxShown === fxWanted, `Message Flexship ${fxShown ? 'shown' : 'hidden'} at ${label}`)
        let fxText = ''
        if (fxShown) {
          await openCard(page, 'flexship')
          fxText = await tid(page, 'fx-text').inputValue()
          ok(fxText.startsWith("@Roy (Fulfilment Centre) @~R'z @~ateneykin98 hi, ") && fxText.includes('*#27990* (Shopify)') && fxText.endsWith('Thank you! 🙏'), JSON.stringify(fxText))
          // Name / Phone / Address only when not in Flexship at all.
          ok(fxText.includes('\nName: ') === (label !== 'in_flexship'), `ship-to at ${label}: ${JSON.stringify(fxText)}`)
          // Never chased: "Chase due …" = placed + 24 h in chase hours (under 24 h), else the next chase time.
          const t0 = new Date().toISOString()
          const got = ((await tid(page, 'fx-chase-line').textContent()) ?? '').trim()
          const placed = (facts.placed_at ?? blank.placed_at)
          const want = [expectedChaseLine(placed, t0), expectedChaseLine(placed, new Date(Date.now() + 60_000).toISOString())]
          ok(want.includes(got), `chase line at ${label}: ${got} (want ${want.join(' or ')})`)
          if (label !== 'late (not shipped)') ok(want[0] === expectedChaseLine(placed, placed), `under 24 h the due time is placed + 24 h: ${want[0]}`)
          fxText += `\n[grey line] ${got}`
        }
        await openCard(page, 'customer')
        const box = tid(page, 'msg-text')
        await box.waitFor()
        const en = await box.inputValue()
        await tid(page, 'msg-lang-bm').click()
      await page.waitForFunction((p) => document.querySelector('[data-testid="msg-text"]')?.value.startsWith(p), 'Hai ')
        const bm = await box.inputValue()
        for (const [lang, m] of [['en', en], ['bm', bm]]) {
          const j = JSON.stringify(m)
          ok(m.includes('#27990') && m.trimEnd().endsWith('— Xocks Team'), `${lang}: ${j}`)
          ok(m.startsWith(lang === 'en' ? 'Hi Aisyah! 👋' : 'Hai Aisyah! 👋'), `${lang}: ${j}`)
          ok(!/warehouse|flexship|courier|j&t|jnt|system|staff|gudang|kurier|sistem/i.test(m.replace('— Xocks Team', '')), `${lang} forbidden word: ${j}`)
          ok(!/(on|pada) (Sunday|Ahad)/.test(m), `${lang} Sunday ship day: ${j}`)
          ok(/1 free pair|1 pasang stokin percuma/.test(m) === label.startsWith('late'), `${lang} free pair only when late: ${j}`)
          const shipped = /picked_up|in_transit|out_for_delivery|late \(in transit\)/.test(label)
          ok(m.includes('jtexpress.my/tracking/630000027990') === shipped, `${lang} tracking link ${shipped ? 'missing' : 'too early'}: ${j}`)
        }
        await tid(page, 'msg-lang-en').click()
      await page.waitForFunction((p) => document.querySelector('[data-testid="msg-text"]')?.value.startsWith(p), 'Hi ')
        ok((await box.inputValue()) === en, 'EN not back')
        const edited = `${en}\n(edited ${vp.width})`
        await box.fill(edited)
        const wa = await tid(page, 'msg-open-wa').getAttribute('href')
        ok(wa === `https://wa.me/60120007990?text=${encodeURIComponent(edited)}`, `wa.me link ${wa}`)
        await tid(page, 'msg-copy').click()
        await toast(page, /Copied/)
        const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => null))
        ok(clip === null || clip === edited, `clipboard ${JSON.stringify(clip)}`)
        for (const tidName of ['msg-lang-en', 'msg-lang-bm', 'msg-open-wa', 'msg-copy']) {
          const b = await tid(page, tidName).boundingBox()
          ok(b && b.height >= 40 && b.width >= 40, `${tidName} is ${b?.width}x${b?.height}`)
        }
        if (vp.width < 500) await noOverflow(page)
        if (label === 'late (in transit)') await page.screenshot({ path: path.join(outDir, `message-card-${vp.width}.png`), fullPage: true })
        out.push(`=== ${label} (${head.replace(/\s+/g, ' ').trim()})\n--EN\n${en}\n--BM\n${bm}\n${fxText ? `--Flexship\n${fxText}\n` : ''}`)
        return head.replace('#27990', '').trim()
      })
    }
    await check(S, 'no phone: Copy message only, no Open in WhatsApp', async () => {
      await rest(`order_tracking?order_name=eq.${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ ...blank, phone: null }) })
      await page.goto('http://localhost:3000/admin/orders/27990')
      await openCard(page, 'customer')
      ok(!(await tid(page, 'msg-open-wa').count()), 'Open in WhatsApp shown with no phone')
      await tid(page, 'msg-copy').click()
      await toast(page, /Copied/)
    })
    await w.assertClean('message sweep')
  } finally {
    writeFileSync(path.join(outDir, `messages-${vp.width}.txt`), out.join('\n'))
    await rest(`order_tracking?order_name=eq.${encodeURIComponent(name)}`, { method: 'DELETE' })
    await context.close()
  }
}

async function notConnectedFlow(browser, cookies) {
  const S = 'Flexship not connected (no env vars) @ 390'
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await context.addCookies(cookies.admin)
  const page = await context.newPage()
  const w = watch(page, S)
  try {
    await page.goto('http://localhost:3001/admin/orders')
    await check(S, 'no grey banner; "Flexship not connected" is in the ⚙ menu and the Test Flexship dialog', async () => {
      await tid(page, 'updated-at').waitFor()
      await tid(page, 'box-needs-count').filter({ hasText: /\d/ }).waitFor()
      ok(!(await tid(page, 'flexship-banner').count()), 'banner shown')
      await tid(page, 'settings-menu').click()
      ok(/^Flexship not connected/.test(((await tid(page, 'flexship-not-connected').textContent()) ?? '').trim()), 'menu text')
      await noOverflow(page)
      await tid(page, 'flexship-test').click()
      await tid(page, 'flexship-not-connected-test').waitFor()
      await page.waitForFunction(() => !document.body.innerText.includes('Testing…'), null, { timeout: 60_000 })
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
    })
    await check(S, 'Refresh now still works (Shopify only)', async () => {
      await clickRefresh(page)
      const t = await toast(page, /Refreshed|Shopify:/, 90_000)
      ok(/Refreshed/.test(t) && !/Flexship/.test(t), t)
    })
    await check(S, 'fits a 390px screen', () => noOverflow(page))
    await w.assertClean('not connected')
  } catch (e) {
    record(S, 'flow aborted', false, String(e?.message ?? e).split('\n')[0])
  } finally {
    await context.close()
  }
}

async function apiChecks(cookies, appLog) {
  const S = 'api + safety'
  await check(S, '/api/orders/status by order no, phone, email', async () => {
    const a = await api(3000, cookies.admin, '/api/orders/status?order=27803')
    ok(a.status === 200 && a.body.orders[0]?.order_name === '#27803', JSON.stringify(a.body).slice(0, 100))
    const p = await api(3000, cookies.admin, '/api/orders/status?phone=0120007804')
    ok(p.body.orders?.[0]?.order_name === '#27804', JSON.stringify(p.body).slice(0, 100))
    const e = await api(3000, cookies.admin, '/api/orders/status?email=buyer27805@example.test')
    ok(e.body.orders?.[0]?.order_name === '#27805', JSON.stringify(e.body).slice(0, 100))
    for (const o of [a, p, e].flatMap((r) => r.body.orders)) ok(!/warehouse|flexship|courier|j&t|system|staff/i.test(o.customer_line), o.customer_line)
  })
  await check(S, 'cron sync with the cron secret runs and returns a summary', async () => {
    const r = await api(3000, null, '/api/cron/order-tracker-sync', { headers: { authorization: `Bearer ${CRON}` } })
    ok(r.status === 200 && (r.body?.skipped || r.body?.recompute), `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`)
  })
  await check(S, 'daily digest via cron: no email key locally, error recorded, nothing sent', async () => {
    const r = await api(3000, null, '/api/cron/order-tracker-report?kind=daily', { headers: { authorization: `Bearer ${CRON}` } })
    ok(r.status === 200 && r.body.ok === false && /RESEND_API_KEY/.test(r.body.error ?? ''), JSON.stringify(r.body))
  })
  await check(S, 're-running the sync added no duplicate events or cases', async () => {
    const count = async (t) => (await rest(`${t}?select=id`)).length
    const readAll = () => rest('order_tracking?is_test=eq.false', { method: 'PATCH', body: JSON.stringify({ flexship_read_at: '2026-12-01T00:00:00Z' }) })
    // One full read first: an order whose courier page is read for the first time may rightly
    // open a courier case now (cases wait for the first courier read). The second must add nothing.
    await readAll()
    await api(3000, null, '/api/cron/order-tracker-sync', { headers: { authorization: `Bearer ${CRON}` } })
    const before = [await count('order_tracking_events'), await count('cases')]
    await readAll()
    await api(3000, null, '/api/cron/order-tracker-sync', { headers: { authorization: `Bearer ${CRON}` } })
    const after = [await count('order_tracking_events'), await count('cases')]
    ok(before.join() === after.join(), `${before} → ${after}`)
  })
  await check(S, 'customer tables unreadable with the anon key and a signed-in user', async () => {
    for (const t of ['order_tracking', 'cases', 'case_events', 'order_tracking_events']) {
      const a = await fetch(`${SUPA}/rest/v1/${t}?select=*&limit=1`, { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } })
      ok(a.status === 401 || a.status === 403, `anon ${t}: ${a.status}`)
    }
    const at = cookies.admin.find((c) => c.name.includes('auth-token'))
    const raw = decodeURIComponent(at.value).replace(/^base64-/, '')
    const token = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString()).access_token
    const u = await fetch(`${SUPA}/rest/v1/cases?select=*&limit=1`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } })
    ok(u.status === 401 || u.status === 403, `authenticated cases: ${u.status}`)
  })
  await check(S, 'read-only: Flexship got only sign-in, searches, page opens and sign-out', async () => {
    const log = await flexLog()
    const posts = log.filter((l) => l.method !== 'GET')
    // account/login (the chooser) is only reached as a GET, by the redirect after sign-out.
    ok(log.filter((l) => l.route === 'account/login').every((l) => l.method === 'GET'), 'non-GET to account/login')
    ok(posts.every((l) => l.route === 'account/login/getForm'), `other POSTs: ${JSON.stringify(posts.filter((l) => l.route !== 'account/login/getForm'))}`)
    const allowed = new Set(['account/login', 'account/login/getForm', 'account/account', 'account/logout', 'account/order', 'account/marketplace_order_error_log', 'information/order_tracking/orderTrackingSearch'])
    const other = [...new Set(log.map((l) => l.route))].filter((r) => !allowed.has(r))
    ok(!other.length, `other pages: ${other.join(',')}`)
    ok(log.every((l) => /read-only/.test(l.ua)), 'user agent')
    const searches = log.filter((l) => l.route === 'account/order')
    ok(searches.length > 0 && searches.every((l) => /^#\d+$/.test(l.ref ?? '')), `order searches without "#": ${JSON.stringify(searches.filter((l) => !/^#\d+$/.test(l.ref ?? '')).slice(0, 3))}`)
    return `${log.length} requests, ${posts.length} sign-ins`
  })
  await check(S, 'read-only: Shopify got no mutation', async () => {
    const log = await shopLog()
    ok(log.length > 0 && log.every((l) => !l.mutation), `${log.filter((l) => l.mutation).length} mutations`)
    return `${log.length} queries`
  })
  await check(S, 'no Flexship password or username in app logs or API answers', async () => {
    const dash = await api(3000, cookies.admin, '/api/admin/orders')
    const runs = await rest('order_tracker_runs?select=*')
    const all = appLog() + JSON.stringify(dash.body) + JSON.stringify(runs)
    ok(!all.includes(FLEX_PASS), 'password found')
    ok(!all.includes(FLEX_USER), 'username found')
  })
  await check(S, 'in-app alerts: one per role per instant case, each logged as alert_sent', async () => {
    const notes = await rest('notifications?select=reference_id,recipient_role&type=eq.order_case&reference_type=eq.case')
    const sent = await rest('case_events?select=case_id&kind=eq.alert_sent')
    const instant = await rest('cases?select=id&type=in.(refused_by_flexship,insufficient_stock,fulfilled_not_shipped,problem_scan)')
    ok(notes.length === instant.length * 2, `${notes.length} notifications for ${instant.length} instant cases`)
    ok(sent.length >= instant.length, `${sent.length} alert_sent`)
  })
}

// ── TikTok Shop + Shopee orders in the tracker (mock TikTok, mock Shopee, mock Flexship) ───────
const TT = 'http://127.0.0.1:8603'
const SP = 'http://127.0.0.1:8602'
const TT_LATE = '576461413000007001' // awaiting shipment, ship-by passed → in Flexship (found by marketplace id), missed ship-by
const TT_DELIVERED = '576461413000007002' // delivered by TikTok's own tracking
const TT_UNPAID = '576461413000007003' // never tracked
const SP_REFUSED = '251226TRK0001' // Flexship's error log refuses its SKU GX-NOPE
const SP_SHIPPED = '251226TRK0002' // Shopee's own tracking: picked up, in transit
const mctl = async (base, p, body = {}) => (await fetch(`${base}/ctl/${p}`, { method: 'POST', body: JSON.stringify(body) })).json()
const secretRows = (rows) => rest('hr_secrets?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(rows.map(([key, value]) => ({ key, value, updated_at: new Date().toISOString() }))) })

async function startMarketMocks() {
  procs.push(spawn('node', [path.join(root, 'scripts/e2e/tiktok/mock-tiktok.mjs')], { env: { PATH: process.env.PATH, MOCK_TIKTOK_APP_KEY: 'mock-app-key', MOCK_TIKTOK_APP_SECRET: 'mock-app-secret-not-real' }, stdio: 'inherit' }))
  procs.push(spawn('node', [path.join(root, 'scripts/e2e/shopee/mock-shopee.mjs')], { env: { PATH: process.env.PATH, MOCK_SHOPEE_PARTNER_KEY: 'mock-partner-key-not-real' }, stdio: 'inherit' }))
  await sleep(800)
  await mctl(TT, 'reset'); await mctl(SP, 'reset')
  await mctl(TT, 'set', { tracker: true }); await mctl(SP, 'set', { tracker: true })
  // Connected as if the seller had gone through each platform's connect flow (that flow has its own E2E).
  const tt = await mctl(TT, 'grant')
  const sp = await mctl(SP, 'grant')
  const nowIso = new Date().toISOString()
  await rest('hr_secrets?key=in.(order_tracker_tiktok_cursor,order_tracker_shopee_cursor)', { method: 'DELETE' })
  await secretRows([
    ['tiktok_tokens', JSON.stringify({ access_token: tt.access_token, refresh_token: tt.refresh_token, access_expires_at: new Date(tt.access_token_expire_in * 1000).toISOString(), refresh_expires_at: new Date(tt.refresh_token_expire_in * 1000).toISOString(), status: 'ok' })],
    ['tiktok_shop', JSON.stringify({ shop_id: '7494001122334455', shop_cipher: 'ROW_mockcipher_MY', shop_name: 'Xocks Mock Shop', region: 'MY', connected_at: nowIso })],
    ['shopee_shop_id', '777001'], ['shopee_access_token', sp.access_token], ['shopee_refresh_token', sp.refresh_token],
    ['shopee_access_expires_at', new Date(Date.now() + sp.expire_in * 1000).toISOString()], ['shopee_refresh_expires_at', new Date(Date.now() + 30 * 86400_000).toISOString()],
    ['shopee_connected_at', nowIso], ['shopee_env', 'test'], ['shopee_shop_name', 'Xocks Mock Shopee'],
  ])
  await rest('hr_secrets?key=eq.shopee_status', { method: 'DELETE' })
  // Flexship: the TikTok order is in the Delivery Order list (by its Marketplace Order ID); the Shopee
  // one sits in the error log, refused for one SKU.
  await fetch('http://127.0.0.1:8556/market', { method: 'POST', body: JSON.stringify({ [TT_LATE]: '#27801' }) })
  await fetch('http://127.0.0.1:8556/errorlog', { method: 'POST', body: JSON.stringify({ [SP_REFUSED]: [['GX-NOPE', 'Product not found in the product management']] }) })
  await fetch('http://127.0.0.1:8556/clearlog', { method: 'POST' })
}
const marketEnv = {
  TIKTOK_APP_KEY: 'mock-app-key', TIKTOK_APP_SECRET: 'mock-app-secret-not-real', TIKTOK_AUTH_BASE: TT, TIKTOK_API_BASE: TT,
  SHOPEE_BASE_URL: SP, SHOPEE_SELLER_URL: `${SP}/seller`, SHOPEE_PARTNER_ID: '1261005', SHOPEE_PARTNER_KEY: 'mock-partner-key-not-real', SHOPEE_ENV: 'test',
}
const mkName = (c, id) => `${c === 'tiktok' ? 'TikTok' : 'Shopee'} ${id}`
const mkHref = (c, id) => `/admin/orders/${encodeURIComponent(mkName(c, id))}`

async function marketSyncChecks(cookies) {
  const S = 'marketplace sync'
  await check(S, 'the 30-min job reads TikTok and Shopee (backfill, then incremental)', async () => {
    let r = null
    for (let i = 0; i < 6; i++) {
      r = await api(3000, null, '/api/cron/order-tracker-sync', { headers: { authorization: `Bearer ${CRON}` } })
      ok(r.status === 200, `HTTP ${r.status}`)
      const cp = await rest('hr_secrets?select=key,value&key=in.(order_tracker_tiktok_cursor,order_tracker_shopee_cursor)')
      if (cp.length === 2 && cp.every((c) => JSON.parse(c.value).phase === 'update')) return `${i + 1} run(s); ${JSON.stringify({ tiktok: r.body?.tiktok?.tracked, shopee: r.body?.shopee?.tracked })}`
    }
    throw new Error(`backfill not finished: ${JSON.stringify(r?.body).slice(0, 300)}`)
  })
  const rows = await rest('order_tracking?select=*&channel=in.(tiktok,shopee)')
  const by = (id) => rows.find((o) => o.marketplace_order_id === id)
  await check(S, 'paid orders tracked, unpaid skipped, names "TikTok …" / "Shopee …"', async () => {
    ok(rows.length === 4, `${rows.length} rows: ${rows.map((o) => o.order_name).join(', ')}`)
    ok(!by(TT_UNPAID), 'unpaid TikTok order tracked')
    for (const [c, id] of [['tiktok', TT_LATE], ['tiktok', TT_DELIVERED], ['shopee', SP_REFUSED], ['shopee', SP_SHIPPED]]) {
      ok(by(id)?.order_name === mkName(c, id) && by(id)?.channel === c && by(id)?.shopify_order_id === null, `${id}: ${JSON.stringify(by(id)?.order_name)}`)
    }
  })
  await check(S, 'TikTok order found in Flexship by its marketplace ID; missed ship-by case', async () => {
    const o = by(TT_LATE)
    ok(o.flexship_order_id || o.delivery_order_id || o.stage === 'in_flexship', `stage ${o.stage}`)
    ok(o.ship_by_at && new Date(o.ship_by_at) < new Date(), `ship_by_at ${o.ship_by_at}`)
    const cs = await rest(`cases?select=type,status&order_tracking_id=eq.${o.id}`)
    ok(cs.some((c) => c.type === 'missed_ship_by' && c.status !== 'closed'), JSON.stringify(cs))
    const log = await flexLog()
    ok(log.some((l) => l.route === 'account/order' && l.ref === TT_LATE), 'no marketplace-id search in the Flexship log')
    return o.stage
  })
  await check(S, 'Shopee order refused by Flexship for SKU GX-NOPE', async () => {
    const o = by(SP_REFUSED)
    const cs = await rest(`cases?select=type,summary&order_tracking_id=eq.${o.id}`)
    const c = cs.find((x) => x.type === 'refused_by_flexship')
    ok(c && / · Shopee SKUs: GX-NOPE ×1 · /.test(c.summary ?? '') && !/Shopify/.test(c.summary ?? ''), JSON.stringify(cs))
    return `${o.stage}: ${c.summary}`
  })
  await check(S, 'TikTok order delivered by TikTok\'s own tracking; Shopee order in transit', async () => {
    ok(by(TT_DELIVERED).stage === 'delivered' && by(TT_DELIVERED).delivered_at, `${by(TT_DELIVERED).stage}`)
    ok(['in_transit', 'picked_up', 'out_for_delivery'].includes(by(SP_SHIPPED).stage), by(SP_SHIPPED).stage)
    return `${by(TT_DELIVERED).stage}; ${by(SP_SHIPPED).stage}`
  })
  await check(S, 'no buyer phone or address stored; no tokens in the run log', async () => {
    const all = JSON.stringify(rows) + JSON.stringify(await rest('order_tracking_events?select=*&source=in.(tiktok,shopee)')) + JSON.stringify(await rest('order_tracker_runs?select=*'))
    ok(!/\+?60\s?1\d[\d\s-]{7,}|Jalan |mock-access-|mock-refresh-/.test(all), 'phone, address or token found')
  })
  await check(S, 'API: channel filter, search by marketplace ID, boxes and Needs action cover every channel', async () => {
    const tt = (await api(3000, cookies.admin, '/api/admin/orders?channel=tiktok')).body
    ok(tt.orders.length === 2 && tt.orders.every((o) => o.channel === 'tiktok'), tt.orders.map((o) => o.order_name).join(', '))
    const web = (await api(3000, cookies.admin, '/api/admin/orders?channel=web')).body
    ok(web.orders.length > 0 && web.orders.every((o) => o.channel === 'web'), 'web chip')
    const q = (await api(3000, cookies.admin, `/api/admin/orders?q=${SP_REFUSED}`)).body
    ok(q.orders.length === 1 && q.orders[0].order_name === mkName('shopee', SP_REFUSED), JSON.stringify(q.orders.map((o) => o.order_name)))
    const all = (await api(3000, cookies.admin, '/api/admin/orders')).body
    ok(all.needs_action.some((n) => n.channel === 'tiktok' && n.type === 'missed_ship_by'), 'no TikTok missed ship-by in Needs action')
    ok(all.needs_action.some((n) => n.channel === 'shopee' && n.type === 'refused_by_flexship'), 'no Shopee refusal in Needs action')
    ok((await api(3000, cookies.admin, '/api/admin/orders?channel=web')).body.counts.needs_action === all.counts.needs_action, 'boxes change with the channel chip')
    return `needs action ${all.counts.needs_action}`
  })
  await check(S, 'order status by bare marketplace id', async () => {
    const r = await api(3000, cookies.admin, `/api/admin/orders/${TT_LATE}`)
    ok(r.status === 200 && r.body?.status?.order_name === mkName('tiktok', TT_LATE), `${r.status} ${JSON.stringify(r.body?.status).slice(0, 200)}`)
  })
}

async function marketplaceFlow(browser, cookies, vp, phone) {
  const S = `marketplace ${vp.width}`
  const context = await browser.newContext({ viewport: vp, permissions: ['clipboard-read', 'clipboard-write'], ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await context.addCookies(cookies.admin)
  const page = await context.newPage()
  const w = watch(page, S)
  try {
    await page.goto('http://localhost:3000/admin/orders')
    await listReady(page)
    const shown = async () => {
      await listReady(page)
      const sel = phone ? '[data-testid="order-card"]:visible' : '[data-testid="orders-table"] tbody tr'
      return page.locator(sel).evaluateAll((els) => els.map((e) => ({ text: e.textContent ?? '', ch: e.querySelector('[data-testid="channel-tag"]')?.getAttribute('data-channel') ?? null })).filter((r) => r.ch))
    }
    await check(S, 'channel chips All · Web · TikTok · Shopee', async () => {
      const labels = []
      for (const c of ['all', 'web', 'tiktok', 'shopee']) { await tid(page, `channel-chip-${c}`).waitFor(); labels.push(((await tid(page, `channel-chip-${c}`).textContent()) ?? '').trim()) }
      ok(labels.join(' ') === 'All Web TikTok Shopee', labels.join(' · '))
      await tapTargets(page, ['channel-chip-all', 'channel-chip-web', 'channel-chip-tiktok', 'channel-chip-shopee'])
    })
    await check(S, 'All shows every channel, each row tagged', async () => {
      const r = await shown()
      const chs = new Set(r.map((x) => x.ch))
      ok(chs.has('web') && chs.has('tiktok') && chs.has('shopee'), [...chs].join(','))
      return `${r.length} rows`
    })
    for (const [c, n] of [['tiktok', 2], ['shopee', 2]]) {
      await check(S, `${c} chip shows only ${c} orders`, async () => {
        const needsBefore = (await tid(page, 'box-needs-count').textContent()) ?? ''
        await tid(page, `channel-chip-${c}`).click()
        const r = await shown()
        ok(r.length === n && r.every((x) => x.ch === c), JSON.stringify(r.map((x) => x.ch)))
        ok(((await tid(page, 'box-needs-count').textContent()) ?? '') === needsBefore, 'Needs action count changed with the chip')
        ok((await tid(page, `channel-chip-${c}`).getAttribute('aria-pressed')) === 'true', 'chip not shown as on')
      })
    }
    await check(S, 'web chip shows only web orders', async () => {
      await tid(page, 'channel-chip-web').click()
      const r = await shown()
      ok(r.length > 0 && r.every((x) => x.ch === 'web'), JSON.stringify([...new Set(r.map((x) => x.ch))]))
      await tid(page, 'channel-chip-all').click()
      await listReady(page)
    })
    await check(S, 'search by TikTok order number', async () => {
      await tid(page, 'order-search').fill(TT_LATE)
      await tid(page, 'order-search-go').click()
      const r = await shown()
      ok(r.length === 1 && r[0].ch === 'tiktok' && r[0].text.includes(TT_LATE), JSON.stringify(r))
      await tid(page, 'order-search').fill('')
      await tid(page, 'order-search-go').click()
      await listReady(page)
    })
    await check(S, 'Needs action: missed ship-by (Flexship) and the Shopee refusal', async () => {
      await tid(page, 'needs-list').waitFor()
      const items = await tid(page, 'needs-item').evaluateAll((els) => els.map((e) => e.textContent ?? ''))
      const tt = items.find((t) => t.includes(TT_LATE))
      ok(tt && /Missed TikTok ship-by/.test(tt) && /Flexship/.test(tt), `TikTok item: ${JSON.stringify(tt)}`)
      ok(items.some((t) => t.includes(SP_REFUSED) && /GX-NOPE|Refused/i.test(t)), 'no Shopee refusal item')
    })
    await check(S, 'list page: no overflow', async () => noOverflow(page))
    await w.assertClean('orders list')

    // ── Order pages ──
    const order = async (c, id) => {
      await page.goto(`http://localhost:3000${mkHref(c, id)}`)
      await tid(page, 'order-head').waitFor({ timeout: 30_000 })
    }
    await check(S, `TikTok ${TT_LATE}: tag, Seller Center link, ship-by, chat note, no Message customer`, async () => {
      await order('tiktok', TT_LATE)
      ok((await tid(page, 'order-head').locator('[data-testid="channel-tag"]').getAttribute('data-channel')) === 'tiktok', 'tag')
      ok(/Open in TikTok Seller Center/.test((await tid(page, 'link-seller').textContent()) ?? ''), 'seller link')
      ok(/^https?:\/\//.test((await tid(page, 'link-seller').getAttribute('href')) ?? ''), 'seller link href')
      ok(await tid(page, 'ship-by').isVisible(), 'ship-by fact')
      const note = (await tid(page, 'marketplace-chat-note').textContent()) ?? ''
      ok(/TikTok chat/.test(note) && /never type a phone number/.test(note) && /OEM number picture/.test(note), note)
      ok(!(await tid(page, 'open-message-customer').count()) && !(await tid(page, 'message-customer').count()), 'Message customer shown')
      ok(!(await tid(page, 'link-shopify').count()), 'Shopify link shown')
    })
    await check(S, 'TikTok: missed ship-by case card', async () => {
      const t = (await tid(page, 'open-problems').textContent()) ?? ''
      ok(/Missed ship-by/.test(t) && /Missed TikTok ship-by/.test(t), t.slice(0, 200))
    })
    await check(S, 'TikTok: Message Flexship names "TikTok …" and its Seller SKUs', async () => {
      await openCard(page, 'flexship')
      const t = await tid(page, 'fx-text').inputValue().catch(async () => (await tid(page, 'fx-text').textContent()) ?? '')
      ok(t.includes(mkName('tiktok', TT_LATE)) && /H6/.test(t), t.slice(0, 300))
      await tapTargets(page, ['fx-copy', 'fx-open-wa', 'open-message-flexship', 'link-seller', 'details-toggle', 'back-to-orders'])
    })
    await check(S, 'TikTok: details fold opens', async () => { await openDetails(page) })
    await check(S, 'TikTok order page: no overflow', async () => noOverflow(page))
    await check(S, `Shopee ${SP_REFUSED}: Seller Centre link, refused for GX-NOPE, Shopee chat note`, async () => {
      await order('shopee', SP_REFUSED)
      ok((await tid(page, 'order-head').locator('[data-testid="channel-tag"]').getAttribute('data-channel')) === 'shopee', 'tag')
      ok(/Open in Shopee Seller Centre/.test((await tid(page, 'link-seller').textContent()) ?? ''), 'seller link')
      ok(/GX-NOPE/.test((await tid(page, 'open-problems').textContent()) ?? ''), 'refusal case')
      ok(/Shopee chat/.test((await tid(page, 'marketplace-chat-note').textContent()) ?? ''), 'chat note')
      ok(!(await tid(page, 'open-message-customer').count()), 'Message customer shown')
      await noOverflow(page)
    })
    await check(S, `TikTok ${TT_DELIVERED}: delivered by TikTok tracking`, async () => {
      await order('tiktok', TT_DELIVERED)
      ok((await tid(page, 'step-delivered').getAttribute('data-state')) === 'done', 'delivered step not done')
      await noOverflow(page)
    })
    await check(S, `Shopee ${SP_SHIPPED}: shipped, not delivered`, async () => {
      await order('shopee', SP_SHIPPED)
      ok((await tid(page, 'step-shipped').getAttribute('data-state')) === 'done', 'shipped step')
      ok((await tid(page, 'step-delivered').getAttribute('data-state')) !== 'done', 'delivered step')
      await openDetails(page)
      ok(/Departed from sorting centre/.test((await tid(page, 'timeline').textContent()) ?? ''), 'Shopee tracking event missing')
      await noOverflow(page)
    })
    await check(S, 'back to Orders', async () => {
      await tid(page, 'back-to-orders').click()
      await page.waitForURL(/\/admin\/orders(\?|$)/)
      await listReady(page)
    })
    await w.assertClean('order pages')

    // ── The platform pages link to the tracker ──
    for (const [c, id, p] of [['tiktok', TT_LATE, `/admin/tiktok/${TT_LATE}`], ['shopee', SP_REFUSED, `/admin/shopee/${SP_REFUSED}`]]) {
      await check(S, `${p}: "Tracker: <status> · open in Orders"`, async () => {
        await page.goto(`http://localhost:3000${p}`)
        await tid(page, 'tracker-link').waitFor({ timeout: 30_000 })
        const t = (await tid(page, 'tracker-link').textContent()) ?? ''
        ok(/Tracker:/.test(t) && /open in Orders/.test(t), t)
        await tid(page, 'tracker-link').getByRole('link', { name: 'open in Orders' }).click()
        await page.waitForURL((u) => decodeURIComponent(u.pathname) === `/admin/orders/${mkName(c, id)}`)
        await tid(page, 'order-head').waitFor()
        await noOverflow(page)
      })
    }
    await w.assertClean('platform pages')
  } finally {
    await context.close()
  }
}

async function marketReadOnlyChecks() {
  const S = 'marketplace read-only'
  for (const [name, base] of [['TikTok', TT], ['Shopee', SP]]) {
    await check(S, `${name}: only allow-listed read calls`, async () => {
      const s = await (await fetch(`${base}/ctl/state`)).json()
      ok(!s.violations.length, s.violations.join(', '))
      return Object.entries(s.calls).map(([k, v]) => `${k} ×${v}`).join(', ')
    })
  }
  await check(S, 'Flexship: GET only after sign-in', async () => {
    const log = await flexLog()
    const bad = log.filter((l) => l.method !== 'GET' && l.route !== 'account/login/getForm')
    ok(!bad.length, JSON.stringify(bad.slice(0, 3)))
    return `${log.length} requests`
  })
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const started = new Date()
  await resetData()
  const bundle = await startMocks()
  // FLEXSHIP_TIMEOUT_MS at its 5 s minimum so the slow-portal check stays quick.
  const flexEnv = { FLEXSHIP_BASE_URL: 'http://127.0.0.1:8555', FLEXSHIP_USERNAME: FLEX_USER, FLEXSHIP_PASSWORD: FLEX_PASS, FLEXSHIP_TIMEOUT_MS: '5000' }
  const shopEnv = { SHOPIFY_STORE_DOMAIN: 'localhost:8443', SHOPIFY_ADMIN_TOKEN: 'mock-token-not-real', NODE_EXTRA_CA_CERTS: bundle }
  const a = await startApp(3000, { ...flexEnv, ...shopEnv })
  const cookies = {
    admin: await cookiesFor('tracker-admin@example.test'),
    ops: await cookiesFor('tracker-ops@example.test'),
    store: await cookiesFor('tracker-store@example.test'),
  }
  const browser = await chromium.launch()
  try {
    await accessChecks(cookies)
    await adminFlow(browser, cookies, { width: 1280, height: 900 }, false)
    await adminFlow(browser, cookies, { width: 390, height: 844 }, true)
    await opsFlow(browser, cookies, { width: 1280, height: 900 })
    await opsFlow(browser, cookies, { width: 390, height: 844 })
    await failureFlow(browser, cookies)
    await apiChecks(cookies, a.log)
    const b = await startApp(3001, { ...shopEnv, NEXT_PUBLIC_APP_URL: 'http://localhost:3001' })
    await messageSweepFlow(browser, cookies, { width: 1280, height: 900 })
    await messageSweepFlow(browser, cookies, { width: 390, height: 844 })
    await notConnectedFlow(browser, cookies)
    b.app.stop()
    // TikTok Shop + Shopee: the same app with both platforms connected (mocks in tracker mode).
    a.app.stop()
    await sleep(1500)
    await startMarketMocks()
    await startApp(3000, { ...flexEnv, ...shopEnv, ...marketEnv })
    await marketSyncChecks(cookies)
    await marketplaceFlow(browser, cookies, { width: 1280, height: 900 }, false)
    await marketplaceFlow(browser, cookies, { width: 390, height: 844 }, true)
    await marketReadOnlyChecks()
  } finally {
    await browser.close()
    for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} }
  }
  const failed = results.filter((r) => !r.pass)
  const lines = [
    `Order tracker E2E — ${started.toISOString()} — ${results.length - failed.length}/${results.length} passed`,
    ...results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} | ${r.scope} | ${r.name}${r.detail ? ` | ${r.detail}` : ''}`),
  ]
  writeFileSync(path.join(here, 'last-run.txt'), lines.join('\n') + '\n')
  writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2))
  console.log(lines[0])
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} } process.exit(1) })
