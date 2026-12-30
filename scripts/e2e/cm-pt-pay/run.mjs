// Full E2E for Central Market → PT pay on the BUILT app, TEST DATA ONLY, NO REAL SHOPIFY OR GOOGLE:
//   - local Postgres + PostgREST + gateway (scripts/e2e/order-tracker/local-stack.sh), invented users
//   - mock Shopify (mock-shopify-ql.mjs, HTTPS :8463, control :8464): invented POS orders (read_orders);
//     ShopifyQL refused like the live token (no read_reports), or answering for the fallback check
//   - invented XCMS till shifts, sign-ins and sales (cm_shifts / cm_shift_staff / cm_sales) from 29 Dec
//   - mock Google OAuth + Sheets (mock-google.mjs, :8465) holding a fake "CM PT" tab (invented people)
// Every button on the PT pay pages is pressed at desktop (1280) and phone (390): PTs (add, edit, cancel,
// remove account, active), import preview (read, untick/tick, save, cancel, confirm, read again, back),
// roster (prev/next/date, every picker used, note), week (calculate with a Shopify error, calculate,
// recalculate, CSV, approve cancel/confirm, a week spanning the till switch (sources line, till suggestions
// Use, flags, ShopifyQL fallback), write to sheet with no access then OK, payout link, reopen
// cancel/short reason/confirm, approve again), payout list (+CSV), history (+CSV, Open), sub-tabs.
// Plus: access (anon / store owner / event PT), cron (auth, draft + one notification, never approves,
// skips approved), no full account number outside the payout list, column E never read, console errors,
// 4xx/5xx, sideways scroll and taps ≥40 px on phones.
//
// Run (after the local stack is up and `scripts/mobile/with-local-env.sh npx next build`):
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   node scripts/e2e/cm-pt-pay/run.mjs
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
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
const APP = 'http://localhost:3000'
const GOOGLE = 'http://127.0.0.1:8465'
const SHOP_CTL = 'http://127.0.0.1:8464'
const SA_EMAIL = 'xcms-e2e@mock-project.iam.gserviceaccount.test'
const WEEK = '2026-12-17'
const CRON_WEEK = '2026-12-31' // fully after the till switch: paid from cm_sales
const SPAN = '2026-12-24'
const TEST_NOW = '2027-01-07T15:00:00Z'
const OLD_WEEK = '2026-10-29' // starts > 60 days before TEST_NOW // Thu 24 – Wed 30 Dec: Shopify 24–27, XCMS till 28–30
const POS_SECRET = 'local-test-pos-secret-0123456789abcdef'
// Invented PTs typed through the UI.
const PT = [
  { name: 'Test PT Aina', phone: '0100000201', bank: 'Mock Bank A', acct: '1111222233334444' },
  { name: 'Test PT Badrul', phone: '0100000202', bank: 'Mock Bank B', acct: '5555666677' },
  { name: 'Test PT Chong', phone: '0100000203', bank: '', acct: '' },
]
const FULL_ACCTS = ['1111222233334444', '5555666677', '9999000011', '7000000101', '7000000102']
const IC_MARKER = 'IC-MUST-NOT-BE-READ'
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
    record(scope, name, false, lines[0].slice(0, 260) + (why ? ` [${why.trim().slice(0, 200)}]` : ''))
  }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── Local database (local only) ─────────────────────────────────────────────────────────────
const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' }
async function rest(p, init = {}) {
  const res = await fetch(`${SUPA}/rest/v1/${p}`, { ...init, headers: { ...svc, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json().catch(() => null)
}
const psql = (q) => execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-qAt', '-c', q], { env: { ...process.env, PGPASSWORD: 'postgres' }, encoding: 'utf8' }).trim()
async function resetData() {
  // The pay log is append-only and approved weeks can't be deleted (by design): TRUNCATE the LOCAL tables.
  psql('truncate public.cm_pay_week_events, public.cm_pay_lines, public.cm_pay_weeks, public.cm_pt_roster')
  // Invented till rows of the invented PTs (before the PTs themselves).
  const mine = `(select id from public.cm_staff where name like 'Test PT %')`
  psql(`delete from public.cm_sales where staff_id in ${mine}; delete from public.cm_shift_staff where shift_id in (select id from public.cm_shifts where staff_id in ${mine}); delete from public.cm_shifts where staff_id in ${mine}`)
  await rest("cm_staff?or=(name.like.Test%20PT%20*,name.like.Test%20Sheet%20*)", { method: 'DELETE' })
  await rest('notifications?reference_type=eq.cm_pt_pay', { method: 'DELETE' })
  await fetch(`${GOOGLE}/__reset`)
  await fetch(`${SHOP_CTL}/reset`, { method: 'POST' })
}
const week = async (ws) => (await rest(`cm_pay_weeks?week_start=eq.${ws}&select=*`))[0] ?? null
const staffRow = async (name) => (await rest(`cm_staff?name=eq.${encodeURIComponent(name)}&select=id,name,phone,active,bank_name,bank_account_no`))[0] ?? null
const googleState = async () => (await fetch(`${GOOGLE}/__state`)).json()
const shopLog = async () => (await (await fetch(`${SHOP_CTL}/log`)).json()).log
const shopMode = (mode) => fetch(`${SHOP_CTL}/mode`, { method: 'POST', body: JSON.stringify({ mode }) })
/** MYT time on a day → ISO UTC. */
const myt = (day, h, m = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + ((h - 8) * 60 + m) * 60_000).toISOString()
let saleNo = 7000
/** Central Market's kiosk id: every till row and roster slot names its kiosk (no default since the kiosk migration). */
let CMK_ID = null
const cmKiosk = () => (CMK_ID ??= psql("select id from public.cm_kiosks where code = 'cm'"))
/** Invented XCMS till data: a closed shift, who signed in when, and sales on it. */
async function tillDay(day, owner, crew, sales, isTest = false) {
  const [sh] = await rest('cm_shifts', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ kiosk_id: cmKiosk(), client_id: randomUUID(), staff_id: owner, business_day: day, status: 'closed', first_of_day: true, opening_float: 0, is_test: isTest, started_at: myt(day, 9, 50), ended_at: myt(day, 22, 5) }) })
  await rest('cm_shift_staff', { method: 'POST', body: JSON.stringify(crew.map((c) => ({ shift_id: sh.id, staff_id: c.staff, role: c.role, joined_at: myt(day, ...c.from), left_at: myt(day, ...c.to) }))) })
  if (sales.length) await rest('cm_sales', { method: 'POST', body: JSON.stringify(sales.map((x) => ({ kiosk_id: cmKiosk(), client_id: randomUUID(), sale_no: saleNo++, shift_id: sh.id, staff_id: owner, business_day: day, is_test: Boolean(x.test), payment_method: 'cash', subtotal: x.total, total: x.total, created_at: myt(day, x.h, 20), voided_at: x.voided ? myt(day, x.h, 45) : null }))) })
}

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
async function api(cookies, p, init = {}) {
  const cookie = typeof cookies === 'string' ? cookies : cookies ? cookieHeader(cookies) : null
  const res = await fetch(`${APP}${p}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) }, redirect: 'manual' })
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch {}
  return { status: res.status, body, text, type: res.headers.get('content-type') ?? '' }
}

// ── Processes ───────────────────────────────────────────────────────────────────────────────
const procs = []
async function startMocks() {
  const certDir = mkdtempSync(path.join(tmpdir(), 'mock-shopify-ql-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(certDir, 'mock-key.pem'),
    '-out', path.join(certDir, 'mock-cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' })
  const bundle = path.join(certDir, 'ca.pem')
  writeFileSync(bundle, readFileSync(path.join(certDir, 'mock-cert.pem'), 'utf8'))
  procs.push(spawn('node', [path.join(here, 'mock-shopify-ql.mjs')], { env: { PATH: process.env.PATH, MOCK_CERT_DIR: certDir }, stdio: 'inherit' }))
  procs.push(spawn('node', [path.join(here, 'mock-google.mjs'), '8465'], { env: { PATH: process.env.PATH }, stdio: 'inherit' }))
  await sleep(900)
  return bundle
}
async function startApp(port, extra) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    NEXT_PUBLIC_APP_URL: APP, CRON_SECRET: 'local-test-cron',
    POS_SESSION_SECRET: POS_SECRET, CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef', HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef',
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: SA_EMAIL, private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
    GOOGLE_SHEETS_API_BASE: GOOGLE, GOOGLE_OAUTH_TOKEN_URL: `${GOOGLE}/token`, CM_PT_SHEET_ID: 'mock-cm-pt-sheet',
    // PT pay's clock, pinned: Thu 7 Jan 2027 23:00 MYT. Every test week has ended; 17 Dec is
    // inside Shopify's 60-day orders window, OLD_WEEK is outside it.
    CM_PT_TEST_NOW: TEST_NOW,
    ...extra,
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

// ── Page helpers ────────────────────────────────────────────────────────────────────────────
function watch(page, scope) {
  const w = { console: [], bad: [], leaks: [], expected: [], allowed: [] }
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
    if (!u.startsWith(APP)) return
    if (r.status() >= 400) {
      if (w.allowed.includes(r.status()) && /\/api\/admin\/cm\/pt-pay\//.test(u)) w.expected.push(r.status())
      else w.bad.push(`${r.status()} ${r.request().method()} ${u.replace(APP, '')}`)
    }
    const type = r.headers()['content-type'] ?? ''
    if (/json|html|text\/x-component|csv/.test(type) && r.status() < 300) {
      const body = await r.text().catch(() => '')
      if (body.includes(IC_MARKER)) w.leaks.push(`IC ${u.replace(APP, '')}`)
      // Full account numbers only on the payout list (and its CSV).
      if (!/\/payout(\?|$)/.test(u) && FULL_ACCTS.some((a) => body.includes(a))) w.leaks.push(`account ${u.replace(APP, '')}`)
    }
  })
  w.allow = (...statuses) => { w.allowed = statuses }
  w.assertClean = async (label) => {
    await check(scope, `${label}: no console errors`, async () => { ok(!w.console.length, w.console.join(' | ')) })
    await check(scope, `${label}: no unexpected 4xx/5xx`, async () => { ok(!w.bad.length, w.bad.join(' | ')) })
    await check(scope, `${label}: no full account number or IC outside the payout list`, async () => { ok(!w.leaks.length, w.leaks.join(' | ')) })
    w.console.length = 0; w.bad.length = 0; w.leaks.length = 0; w.allowed = []; w.expected.length = 0
  }
  return w
}
const inflight = new WeakMap()
function trackRequests(page) {
  inflight.set(page, 0)
  const isApi = (r) => /\/api\//.test(r.url())
  page.on('request', (r) => { if (isApi(r)) inflight.set(page, inflight.get(page) + 1) })
  const done = (r) => { if (isApi(r)) inflight.set(page, Math.max(0, inflight.get(page) - 1)) }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
}
async function settle(page) {
  await page.waitForLoadState('load').catch(() => {})
  await sleep(150)
  for (let quiet = 0, i = 0; quiet < 3 && i < 400; i++) { quiet = (inflight.get(page) ?? 0) === 0 ? quiet + 1 : 0; await sleep(100) }
  await page.getByText('Loading…', { exact: true }).first().waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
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
async function press(page, scope, id, label, re) {
  await dismissToasts(page)
  await tid(page, id).first().click()
  clicks.push(`${scope} · ${label}`)
  const t = re ? await toast(page, re) : ''
  await settle(page)
  return t
}
const text = async (page, id) => ((await tid(page, id).first().textContent()) ?? '').trim()
async function waitText(page, id, re) {
  for (let i = 0; i < 100; i++) { if (re.test(await text(page, id).catch(() => ''))) return; await sleep(100) }
  throw new Error(`${id}: ${await text(page, id)} !~ ${re}`)
}
async function go(page, p) { await page.goto(`${APP}${p}`); await settle(page) }
async function layoutChecks(page, scope, label, phone) {
  await check(scope, `${label}: no sideways scroll`, async () => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    ok(o.sw <= o.iw + 1, `page is ${o.sw}px wide in a ${o.iw}px screen`)
  })
  if (!phone) return
  await check(scope, `${label}: PT pay taps ≥40px`, async () => {
    const small = await page.evaluate(() => {
      const out = []
      const els = new Set(document.querySelectorAll('[data-testid^="ptpay-"]'))
      document.querySelectorAll('[data-testid^="ptpay-"] button, [data-testid^="ptpay-"] a, [data-testid^="ptpay-"] input, [data-testid^="ptpay-"] select, [role="dialog"] button').forEach((e) => els.add(e))
      for (const el of els) {
        if (!el.matches('button, a, input:not([type="checkbox"]), select')) continue
        const b = el.getBoundingClientRect()
        if (!b.width || !b.height || getComputedStyle(el).visibility === 'hidden') continue
        if (b.height < 40) out.push(`${(el.getAttribute('data-testid') || el.textContent || el.tagName).trim().slice(0, 30)} ${Math.round(b.height)}px`)
      }
      return out
    })
    ok(!small.length, small.slice(0, 6).join(' | '))
  })
}

// ── One full pass at one screen size ────────────────────────────────────────────────────────
async function flow(browser, cookies, viewport, phone) {
  const S = phone ? 'phone 390' : 'desktop 1280'
  await resetData()
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}), acceptDownloads: true })
  await ctx.addCookies(cookies.admin)
  const page = await ctx.newPage()
  const w = watch(page, S)

  // ── PTs: add, edit, cancel, remove account, active ──
  await go(page, '/admin/central-market/pt-pay/staff')
  await check(S, 'PTs page opens with Add / Import buttons and the CM "PT pay" tab', async () => {
    ok(await tid(page, 'ptpay-staff-add').count(), 'no Add')
    ok(await tid(page, 'ptpay-staff-import').count(), 'no Import')
    ok(await page.locator('a[href="/admin/central-market/pt-pay"]:visible').count(), 'no CM tab')
  })
  for (const p of PT) {
    await check(S, `add PT ${p.name}`, async () => {
      await press(page, S, 'ptpay-staff-add', 'Add PT')
      await tid(page, 'ptpay-staff-name').fill(p.name)
      await tid(page, 'ptpay-staff-phone').fill(p.phone)
      await tid(page, 'ptpay-staff-bank').fill(p.bank)
      await tid(page, 'ptpay-staff-account').fill(p.acct ? `${p.acct.slice(0, 4)} ${p.acct.slice(4)}` : '')
      await press(page, S, 'ptpay-staff-save', `Save (add ${p.name})`, /PT added/)
      const r = await staffRow(p.name)
      ok(r && r.phone === p.phone && (r.bank_account_no ?? '') === p.acct && (r.bank_name ?? '') === p.bank, JSON.stringify(r))
    })
  }
  await check(S, 'list shows account masked to the last 4, never the full number', async () => {
    const masked = await page.locator('[data-testid="ptpay-staff-masked"]:visible').allTextContents()
    ok(masked.some((m) => m.includes('•••• 4444')), JSON.stringify(masked))
    ok(!(await page.content()).includes('1111222233334444'), 'full number in the page')
    ok((await page.getByText('No bank details').count()) >= 1, 'no missing-bank badge')
  })
  const aina = await staffRow('Test PT Aina')
  const badrul = await staffRow('Test PT Badrul')
  await check(S, 'edit → cancel changes nothing', async () => {
    await press(page, S, `ptpay-staff-edit-${aina.id}`, 'Edit (Aina)')
    await tid(page, 'ptpay-staff-phone').fill('0000')
    await press(page, S, 'ptpay-staff-cancel', 'Cancel edit')
    ok((await staffRow('Test PT Aina')).phone === PT[0].phone, 'changed')
  })
  await check(S, 'edit: blank account keeps the number; phone changes', async () => {
    await press(page, S, `ptpay-staff-edit-${aina.id}`, 'Edit (Aina)')
    ok((await page.content()).includes('now •••• 4444'), 'label without masked current number')
    await tid(page, 'ptpay-staff-phone').fill('0100000299')
    await press(page, S, 'ptpay-staff-save', 'Save (edit Aina)', /PT saved/)
    const r = await staffRow('Test PT Aina')
    ok(r.phone === '0100000299' && r.bank_account_no === PT[0].acct, JSON.stringify(r))
  })
  await check(S, 'edit: remove account no., then type a new one; inactive then active', async () => {
    await press(page, S, `ptpay-staff-edit-${badrul.id}`, 'Edit (Badrul)')
    await tid(page, 'ptpay-staff-clear-account').check(); clicks.push(`${S} · Remove account no.`)
    await tid(page, 'ptpay-staff-active').uncheck(); clicks.push(`${S} · Active off`)
    await press(page, S, 'ptpay-staff-save', 'Save (remove account)', /PT saved/)
    let r = await staffRow('Test PT Badrul')
    ok(r.bank_account_no === null && r.active === false, JSON.stringify(r))
    await press(page, S, `ptpay-staff-edit-${badrul.id}`, 'Edit (Badrul)')
    await tid(page, 'ptpay-staff-account').fill('5555-666677')
    await tid(page, 'ptpay-staff-active').check(); clicks.push(`${S} · Active on`)
    await press(page, S, 'ptpay-staff-save', 'Save (new account)', /PT saved/)
    r = await staffRow('Test PT Badrul')
    ok(r.bank_account_no === PT[1].acct && r.active === true, JSON.stringify(r))
  })
  await layoutChecks(page, S, 'PTs', phone)
  await w.assertClean('PTs')

  // ── Import preview → confirm ──
  await press(page, S, 'ptpay-staff-import', 'Import PTs from sheet')
  await check(S, 'import: Read the sheet shows a preview and saves nothing', async () => {
    const before = (await rest('cm_staff?select=id')).length
    await press(page, S, 'ptpay-import-preview', 'Read the sheet')
    const list = await page.locator('[data-testid="ptpay-import-list"]:visible li').allTextContents()
    ok(list.some((t) => t.includes('Test Sheet Aina')) && list.some((t) => t.includes('Test Sheet Chong')), JSON.stringify(list))
    ok(list.some((t) => t.includes('•••• 0101')), 'masked account not shown')
    ok(!(await page.content()).includes('7000000101'), 'full sheet account in the page')
    ok((await rest('cm_staff?select=id')).length === before, 'preview saved')
    ok(!(await googleState()).icRead, 'column E was read')
  })
  await check(S, 'import: Untick all disables Save; Tick all useful; Save → Cancel → Save → Yes', async () => {
    await press(page, S, 'ptpay-import-none', 'Untick all')
    ok(await tid(page, 'ptpay-import-save').isDisabled(), 'save enabled with nothing ticked')
    await press(page, S, 'ptpay-import-all', 'Tick all useful')
    await tid(page, 'ptpay-import-tick-test-sheet-badrul').uncheck(); clicks.push(`${S} · untick Test Sheet Badrul`)
    await press(page, S, 'ptpay-import-save', 'Save ticked')
    await press(page, S, 'ptpay-import-cancel', 'Cancel import')
    ok(!(await staffRow('Test Sheet Aina')), 'saved on cancel')
    await press(page, S, 'ptpay-import-save', 'Save ticked')
    await press(page, S, 'ptpay-import-yes', 'Yes, save', /PTs imported/)
    ok(/2 added/.test(await text(page, 'ptpay-import-done')), await text(page, 'ptpay-import-done'))
    const a = await staffRow('Test Sheet Aina')
    ok(a && a.bank_account_no === '7000000101' && a.phone === '0100000101', JSON.stringify(a))
    ok(!(await staffRow('Test Sheet Badrul')), 'unticked saved')
  })
  await check(S, 'import: Read again marks saved names as in XCMS; Back to PTs', async () => {
    await press(page, S, 'ptpay-import-preview', 'Read again')
    const list = await page.locator('[data-testid="ptpay-import-list"]:visible li').allTextContents()
    ok(list.some((t) => t.includes('Test Sheet Aina') && t.includes('In XCMS')), JSON.stringify(list))
    await press(page, S, 'ptpay-import-back', 'Back to PTs')
    ok(page.url().endsWith('/admin/central-market/pt-pay/staff'), page.url())
  })
  await layoutChecks(page, S, 'import', phone)
  await w.assertClean('import')
  // Imported Test Sheet PTs: make them inactive so the roster stays small (still a PT edit).
  for (const n of ['Test Sheet Aina', 'Test Sheet Chong']) { const r = await staffRow(n); if (r) await rest(`cm_staff?id=eq.${r.id}`, { method: 'PATCH', body: JSON.stringify({ active: false }) }) }
  const chong = await staffRow('Test PT Chong')

  // ── Roster ──
  await go(page, `/admin/central-market/pt-pay?w=${WEEK}`)
  await check(S, 'roster: Thu–Wed with Morning/Evening and shift times', async () => {
    ok(/Thu 17 Dec – Wed 23 Dec/.test(await text(page, 'ptpay-week-label')), await text(page, 'ptpay-week-label'))
    ok((await page.content()).includes('10am–4pm') && (await page.content()).includes('3pm–10pm'), 'times missing')
  })
  await check(S, 'roster: Next / Prev / date picker move by week', async () => {
    await press(page, S, 'ptpay-next-week', 'Next →')
    await waitText(page, 'ptpay-week-label', /Thu 24 Dec/)
    ok(page.url().includes('w=2026-12-24'), page.url())
    await press(page, S, 'ptpay-prev-week', '← Prev')
    await waitText(page, 'ptpay-week-label', /Thu 17 Dec/)
    await press(page, S, 'ptpay-prev-week', '← Prev')
    await waitText(page, 'ptpay-week-label', /Thu 10 Dec/)
    await tid(page, 'ptpay-week-date').fill('2026-12-20'); clicks.push(`${S} · pick date 20 Dec`)
    await waitText(page, 'ptpay-week-label', /Thu 17 Dec/)
    await settle(page)
  })
  const set = async (day, shift, id, label) => {
    await dismissToasts(page)
    await tid(page, `ptpay-roster-${day}-${shift}`).selectOption(id ?? '')
    clicks.push(`${S} · roster ${day} ${shift} → ${label}`)
    await toast(page, /saved/)
    await settle(page)
  }
  await check(S, 'roster: pick PTs (incl. a full weekend day, a RM0 shift, nobody)', async () => {
    await set('2026-12-17', 'morning', badrul.id, 'Badrul')
    await set('2026-12-17', 'morning', aina.id, 'Aina (swap)')
    await set('2026-12-18', 'evening', badrul.id, 'Badrul')
    await set('2026-12-19', 'morning', aina.id, 'Aina')
    await set('2026-12-19', 'evening', aina.id, 'Aina (full day)')
    await set('2026-12-20', 'morning', chong.id, 'Chong (no bank, RM0)')
    await set('2026-12-22', 'evening', badrul.id, 'Badrul')
    await set('2026-12-22', 'evening', null, 'Nobody')
    const r = await rest(`cm_pt_roster?select=business_day,shift,staff_id&business_day=gte.${WEEK}&order=business_day,shift`)
    ok(r.length === 6, JSON.stringify(r))
    ok(r.find((x) => x.business_day === '2026-12-17' && x.shift === 'morning').staff_id === aina.id, 'swap not saved')
    ok(r.find((x) => x.business_day === '2026-12-22').staff_id === null, 'nobody not saved')
  })
  await check(S, 'roster: note saves on leaving the box', async () => {
    await dismissToasts(page)
    await tid(page, 'ptpay-roster-note-2026-12-21-morning').fill('Kiosk closed for repairs')
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {})
    await tid(page, 'ptpay-roster-note-2026-12-21-morning').blur()
    clicks.push(`${S} · roster note Mon morning`)
    await toast(page, /saved/)
    await settle(page)
    const r = await rest('cm_pt_roster?select=note,staff_id&business_day=eq.2026-12-21&shift=eq.morning')
    ok(r[0]?.note === 'Kiosk closed for repairs' && r[0].staff_id === null, JSON.stringify(r))
  })
  await layoutChecks(page, S, 'roster', phone)
  await w.assertClean('roster')

  // ── Week page ──
  await press(page, S, 'ptpay-tab-week', 'tab Week')
  await check(S, 'week tab keeps the week; not calculated yet', async () => {
    ok(page.url().includes(`w=${WEEK}`), page.url())
    ok(await tid(page, 'ptpay-calculate').count(), 'no Calculate')
    ok(!(await tid(page, 'ptpay-approve').count()), 'Approve before calculate')
  })
  await check(S, 'calculate with Shopify unreadable (no read_orders, no read_reports) shows the exact error, saves nothing', async () => {
    await shopMode('orders_denied')
    w.allow(502)
    const t = await press(page, S, 'ptpay-calculate', 'Calculate (Shopify refused)', /Could not read Shopify orders/)
    ok(/read_orders/.test(t) && /read_reports/.test(t), t)
    ok(!(await week(WEEK)), 'week saved')
    await shopMode('ok')
  })
  await check(S, 'calculate with a Shopify orders error (not access) does not fall back; ShopifyQL parse error is shown', async () => {
    await shopMode('orders_error')
    const r1 = await api(cookies.admin, `/api/admin/cm/pt-pay/weeks/${WEEK}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'calculate' }) })
    ok(r1.status === 502 && /Throttled/.test(r1.body?.error ?? ''), `${r1.status} ${r1.text.slice(0, 200)}`)
    await shopMode('parse_error')
    const r2 = await api(cookies.admin, `/api/admin/cm/pt-pay/weeks/${WEEK}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'calculate' }) })
    ok(r2.status === 502 && /ShopifyQL parse error/.test(r2.body?.error ?? ''), `${r2.status} ${r2.text.slice(0, 200)}`)
    ok(!(await week(WEEK)), 'week saved')
    await shopMode('ok')
  })
  await check(S, 'calculate: lines, flags, totals from the mock Shopify POS orders', async () => {
    await fetch(`${SHOP_CTL}/reset`, { method: 'POST' })
    ok(/^Sales: Shopify POS 17–23 Dec$/.test(await text(page, 'ptpay-sources')), await text(page, 'ptpay-sources'))
    await press(page, S, 'ptpay-calculate', 'Calculate', /Calculated/)
    ok((await text(page, 'ptpay-status')) === 'Draft', await text(page, 'ptpay-status'))
    const flags = await page.locator('[data-testid="ptpay-flags"]:visible li').allTextContents()
    ok(flags.some((f) => /no PT rostered/i.test(f)) && flags.some((f) => /RM0|no sales/i.test(f)) && flags.some((f) => /bank/i.test(f)), JSON.stringify(flags))
    // Thu AM 400 → 80; Fri PM 300.50 → 60; Sat full day (AM 500+150=650 → 50, PM 150+1100=1250 → 100) → 270;
    // Sun AM Chong RM0 → 70; Tue PM nobody. Total 480.
    ok(/RM\s?480\.00/.test(await text(page, 'ptpay-total-pay')), await text(page, 'ptpay-total-pay'))
    const sat = await text(page, 'ptpay-line-2026-12-19-morning')
    ok(/12/.test(sat) && /\+50/.test(sat) && /270\.00/.test(sat) && /Full day/.test(sat), sat)
    const satE = await text(page, 'ptpay-line-2026-12-19-evening')
    ok(/\+100/.test(satE) && /pay on morning line/i.test(satE), satE)
    const log = await shopLog()
    ok(log.every((l) => l.token_ok && !l.mutation), 'bad token or mutation')
    const orders = log.filter((l) => l.kind === 'orders')
    ok(orders.length >= 3 && orders.every((l) => l.query === "processed_at:>='2026-12-16T16:00:00Z' processed_at:<'2026-12-23T16:00:00Z' test:false -status:cancelled"), JSON.stringify(log.map((l) => [l.kind, l.query, l.after])))
    ok(orders.some((l) => l.after) && !log.some((l) => l.kind === 'shopifyql'), 'no paging, or ShopifyQL used while orders work')
    ok(/Shopify orders at POS location "Central Market \(Kiosk\)": \d+ counted.*skipped 4 cancelled, 4 test, 8 other location/.test((await week(WEEK)).sales_source_note), (await week(WEEK)).sales_source_note)
  })
  await check(S, 'Recalculate keeps one set of lines', async () => {
    await press(page, S, 'ptpay-recalculate', 'Recalculate', /Recalculated/)
    const wk = await week(WEEK)
    ok((await rest(`cm_pay_lines?pay_week_id=eq.${wk.id}&select=id`)).length === 5, 'line count')
  })
  await check(S, 'Export CSV gives the lines (no bank numbers)', async () => {
    const href = await tid(page, 'ptpay-csv').getAttribute('href')
    const r = await api(cookies.admin, href)
    ok(r.status === 200 && /csv/.test(r.type) && /Test PT Aina/.test(r.text) && !FULL_ACCTS.some((a) => r.text.includes(a)), `${r.status} ${r.text.slice(0, 120)}`)
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }).catch(() => null), tid(page, 'ptpay-csv').click()])
    clicks.push(`${S} · Export CSV`)
    ok(dl, 'no download')
  })
  await check(S, 'Approve → Cancel leaves it draft; Approve → Yes locks it', async () => {
    await press(page, S, 'ptpay-approve', 'Approve')
    ok(await tid(page, 'ptpay-approve-confirm').count(), 'no confirm')
    await press(page, S, 'ptpay-approve-cancel', 'Cancel approve')
    ok((await week(WEEK)).status === 'draft', 'approved on cancel')
    await press(page, S, 'ptpay-approve', 'Approve')
    await press(page, S, 'ptpay-approve-yes', 'Yes, approve', /Approved and locked/)
    ok((await text(page, 'ptpay-status')) === 'Approved', await text(page, 'ptpay-status'))
    ok(!(await tid(page, 'ptpay-recalculate').count()), 'Recalculate still offered')
    ok(/Test Admin/.test(await text(page, 'ptpay-approved-line')), await text(page, 'ptpay-approved-line'))
  })
  await check(S, 'Write to sheet without access shows the exact error and the service account email', async () => {
    await fetch(`${GOOGLE}/__deny?on=1`)
    w.allow(403)
    await press(page, S, 'ptpay-sheet', 'Write to sheet (no access)')
    const msg = await text(page, 'ptpay-sheet-msg')
    ok(/no access/i.test(msg) && msg.includes(SA_EMAIL), msg)
    ok(!(await week(WEEK)).sheet_written_at, 'stamped')
    await fetch(`${GOOGLE}/__deny?on=0`)
  })
  await check(S, 'Write to sheet: "Written to sheet at …", only C/H–K/O–R written, read back, E never read', async () => {
    await press(page, S, 'ptpay-sheet', 'Write to sheet', /Written to sheet/)
    ok(/Written to sheet at/.test(await text(page, 'ptpay-sheet-msg')), await text(page, 'ptpay-sheet-msg'))
    ok(/Written to sheet at/.test(await text(page, 'ptpay-sheet-line')), await text(page, 'ptpay-sheet-line'))
    const g = await googleState()
    const ups = g.calls.filter((c) => c.kind === 'update').flatMap((c) => c.ranges)
    ok(ups.length && ups.every((r) => /^'CM PT'!(C\d+:C\d+|H\d+:K\d+|O\d+:R\d+)$/.test(r)), JSON.stringify(ups))
    ok(g.calls.some((c) => c.kind === 'get' && c.render === 'FORMULA'), 'no read-back')
    ok(!g.icRead, 'column E read')
    const dec = g.grid.findIndex((r) => r[0] === 'DEC')
    const thu = g.grid.findIndex((r, i) => i > dec && r[0] === '17')
    ok(g.grid[thu - 1][14] === '17/12 - 23/12' && g.grid[thu][14] === 'Test PT Aina' && g.grid[thu][15] === '1111222233334444', JSON.stringify(g.grid[thu]))
    ok(g.grid[thu][9] === 80 && g.grid[thu][10] === '20 incentive', JSON.stringify(g.grid[thu]))
  })
  await check(S, 'Payout list link opens the week\'s payout', async () => {
    await press(page, S, 'ptpay-open-payout', 'Payout list (from week)')
    ok(page.url().includes(`/pt-pay/payout?w=${WEEK}`), page.url())
  })
  await check(S, 'Payout list: full bank details and total; CSV keeps the account as text', async () => {
    const t = await text(page, 'ptpay-payout')
    ok(t.includes('1111222233334444') && t.includes('5555666677') && /Missing/.test(t), t.slice(0, 300))
    ok(/RM\s?480\.00/.test(await text(page, 'ptpay-payout-total')), await text(page, 'ptpay-payout-total'))
    ok(!(await tid(page, 'ptpay-payout-draft').count()), 'draft note on an approved week')
    const href = await page.locator('[data-testid="ptpay-payout-csv"] a').first().getAttribute('href')
    const r = await api(cookies.admin, href)
    ok(r.status === 200 && r.text.includes('=""1111222233334444""'), r.text.slice(0, 200))
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }).catch(() => null), page.locator('[data-testid="ptpay-payout-csv"] a').first().click()])
    clicks.push(`${S} · Payout CSV`)
    ok(dl, 'no download')
  })
  await layoutChecks(page, S, 'payout', phone)
  await w.assertClean('payout')

  await press(page, S, 'ptpay-tab-week', 'tab Week (from payout)')
  await check(S, 'Reopen → Cancel; short reason keeps the button off; reason → back to draft (logged)', async () => {
    await press(page, S, 'ptpay-reopen', 'Reopen')
    await press(page, S, 'ptpay-reopen-cancel', 'Cancel reopen')
    ok((await week(WEEK)).status === 'approved', 'reopened on cancel')
    await press(page, S, 'ptpay-reopen', 'Reopen')
    await tid(page, 'ptpay-reopen-reason').fill('oops')
    ok(await tid(page, 'ptpay-reopen-yes').isDisabled(), 'short reason accepted')
    await tid(page, 'ptpay-reopen-reason').fill('Wrong PT on Saturday evening')
    await press(page, S, 'ptpay-reopen-yes', 'Reopen to draft', /Reopened/)
    ok((await text(page, 'ptpay-status')) === 'Draft', await text(page, 'ptpay-status'))
    ok((await text(page, 'ptpay-log')).includes('Wrong PT on Saturday evening'), await text(page, 'ptpay-log'))
    const ev = await rest(`cm_pay_week_events?pay_week_id=eq.${(await week(WEEK)).id}&kind=eq.reopened&select=reason,detail`)
    ok(ev.length === 1 && ev[0].detail.lines.length === 5, JSON.stringify(ev).slice(0, 200))
  })
  await check(S, 'fix roster, Recalculate and Approve again', async () => {
    await go(page, `/admin/central-market/pt-pay?w=${WEEK}`)
    await set('2026-12-19', 'evening', badrul.id, 'Badrul (fix)')
    await press(page, S, 'ptpay-tab-week', 'tab Week')
    await press(page, S, 'ptpay-recalculate', 'Recalculate (after reopen)', /Recalculated/)
    // Sat now: Aina AM 650 → 70+50 = 120; Badrul PM 1250 → 70+100 = 170. Total 80+60+120+170+70 = 500.
    ok(/RM\s?500\.00/.test(await text(page, 'ptpay-total-pay')), await text(page, 'ptpay-total-pay'))
    await press(page, S, 'ptpay-approve', 'Approve (again)')
    await press(page, S, 'ptpay-approve-yes', 'Yes, approve (again)', /Approved/)
  })
  await layoutChecks(page, S, 'week', phone)
  await w.assertClean('week')

  // ── A week spanning the till switch (24–28 Shopify, 29–30 XCMS till) ──
  await tillDay('2026-12-29', aina.id, [{ staff: aina.id, role: 'owner', from: [9, 55], to: [16, 5] }, { staff: badrul.id, role: 'helper', from: [15, 30], to: [22, 0] }],
    [{ h: 11, total: 420 }, { h: 11, total: 500, voided: true }, { h: 12, total: 300, test: true }])
  await tillDay('2026-12-29', chong.id, [{ staff: chong.id, role: 'owner', from: [10, 0], to: [22, 0] }], [{ h: 13, total: 50, test: true }], true) // test shift
  await tillDay('2026-12-28', aina.id, [{ staff: aina.id, role: 'owner', from: [10, 0], to: [16, 0] }], [{ h: 11, total: 777 }]) // Shopify day: ignored
  await tillDay('2026-12-30', badrul.id, [{ staff: badrul.id, role: 'owner', from: [15, 50], to: [22, 0] }], [{ h: 18, total: 150 }])
  await go(page, `/admin/central-market/pt-pay?w=${SPAN}`)
  await check(S, 'roster from 29 Dec: "Suggested from till" from sign-ins; nothing saved until Use', async () => {
    const m = await text(page, 'ptpay-suggest-2026-12-29-morning')
    ok(/Suggested from till: Test PT Aina/.test(m) && /also Test PT Badrul/.test(m), m)
    ok(/Test PT Badrul/.test(await text(page, 'ptpay-suggest-2026-12-29-evening')), 'evening suggestion')
    ok(/Test PT Badrul/.test(await text(page, 'ptpay-suggest-2026-12-30-evening')), '30 evening suggestion')
    ok(!(await tid(page, 'ptpay-suggest-2026-12-28-morning').count()) && !(await tid(page, 'ptpay-suggest-2026-12-24-morning').count()), 'suggestion on a Shopify day')
    ok(!/Chong/.test(await page.locator('[data-testid^="ptpay-suggest-"]:visible').allTextContents().then((x) => x.join(' '))), 'test shift suggested')
    ok((await rest(`cm_pt_roster?business_day=gte.${SPAN}&select=id`)).length === 0, 'suggestion auto-saved')
  })
  await check(S, 'roster: Use a suggestion saves that slot only; it then shows Matches', async () => {
    await press(page, S, 'ptpay-suggest-use-2026-12-29-morning', 'Use suggestion 29 Dec morning', /Tue 29 Dec morning saved/)
    await press(page, S, 'ptpay-suggest-use-2026-12-30-evening', 'Use suggestion 30 Dec evening', /Wed 30 Dec evening saved/)
    await set('2026-12-24', 'morning', badrul.id, 'Badrul (Shopify day)')
    const r = await rest(`cm_pt_roster?business_day=gte.${SPAN}&select=business_day,shift,staff_id&order=business_day`)
    ok(r.length === 3 && r.find((x) => x.business_day === '2026-12-29').staff_id === aina.id && r.find((x) => x.business_day === '2026-12-30').staff_id === badrul.id, JSON.stringify(r))
    ok(await tid(page, 'ptpay-suggest-ok-2026-12-29-morning').count(), 'no Matches')
    ok(await tid(page, 'ptpay-suggest-use-2026-12-29-evening').count(), 'unconfirmed evening suggestion gone')
  })
  await layoutChecks(page, S, 'roster (till suggestions)', phone)
  await press(page, S, 'ptpay-tab-week', 'tab Week (spanning)')
  await check(S, 'spanning week: sources line, till pays 29–30, Shopify 24–28, flags', async () => {
    ok((await text(page, 'ptpay-sources')) === 'Sales: Shopify POS 24–28 Dec · XCMS till 29–30 Dec', await text(page, 'ptpay-sources'))
    await press(page, S, 'ptpay-calculate', 'Calculate (spanning)', /Calculated/)
    ok((await text(page, 'ptpay-sources')) === 'Sales: Shopify POS 24–28 Dec · XCMS till 29–30 Dec', 'after calc')
    // Thu 24 AM Badrul Shopify 200 → 60; Tue 29 AM Aina till 420 (voided + test skipped) → 80; Wed 30 PM Badrul till 150 → 60.
    // Mon 28 is still a Shopify day: its till sale (777) is not counted.
    ok(/RM\s?200\.00/.test(await text(page, 'ptpay-total-pay')), await text(page, 'ptpay-total-pay'))
    ok(/420\.00/.test(await text(page, 'ptpay-line-2026-12-29-morning')), await text(page, 'ptpay-line-2026-12-29-morning'))
    const after = await text(page, 'ptpay-flag-shopify_after_till')
    ok(/after the till switch/.test(after) && /Tue 29 Dec/.test(after) && /45\.00/.test(after), after)
    const none = await page.locator('[data-testid="ptpay-flag-till_no_sales"]:visible').allTextContents()
    ok(none.length === 0, JSON.stringify(none)) // 29 and 30 both have till sales
    const wk = await week(SPAN)
    ok(wk.totals.day_sources.map((d) => d.source).join(',') === 'shopify,shopify,shopify,shopify,shopify,till,till', JSON.stringify(wk.totals.day_sources))
    ok(wk.hourly_sales.every((h) => (h.h < '2026-12-28T16:00:00Z' ? h.src === 'shopify' : h.src === 'till')), JSON.stringify(wk.hourly_sales))
    ok(!wk.hourly_sales.some((h) => h.s === 45 || h.s === 500 || h.s === 300 || h.s === 777), 'after-switch Shopify / voided / test / 28 Dec till counted')
  })
  await check(S, 'spanning week: token without read_orders falls back to ShopifyQL (same pay)', async () => {
    await shopMode('orders_denied_reports_ok')
    await press(page, S, 'ptpay-recalculate', 'Recalculate (ShopifyQL fallback)', /Recalculated/)
    ok(/RM\s?200\.00/.test(await text(page, 'ptpay-total-pay')), await text(page, 'ptpay-total-pay'))
    ok(/ShopifyQL fallback/.test((await week(SPAN)).sales_source_note), (await week(SPAN)).sales_source_note)
    ok((await shopLog()).some((l) => l.kind === 'shopifyql' && l.query === `FROM sales SHOW total_sales WHERE pos_location_name = 'Central Market (Kiosk)' TIMESERIES hour SINCE ${SPAN} UNTIL 2026-12-30`), 'no ShopifyQL call')
    await shopMode('ok')
    await press(page, S, 'ptpay-recalculate', 'Recalculate (orders again)', /Recalculated/)
  })
  await layoutChecks(page, S, 'week (spanning)', phone)
  await w.assertClean('spanning week')
  await go(page, `/admin/central-market/pt-pay?w=${WEEK}`)

  // ── Roster shows the lock note ──
  await press(page, S, 'ptpay-tab-roster', 'tab Roster')
  await check(S, 'roster on an approved week says roster changes need a reopen', async () => {
    ok(await tid(page, 'ptpay-roster-approved').count(), 'no note')
  })

  // ── History ──
  await press(page, S, 'ptpay-tab-history', 'tab History')
  await check(S, 'history: newest first, status, total, approved by/at; CSV', async () => {
    const t = await text(page, `ptpay-history-${WEEK}`)
    ok(/Approved/.test(t) && /RM\s?500\.00/.test(t) && /Test Admin/.test(t), t)
    const href = await page.locator('[data-testid="ptpay-history-csv"] a').first().getAttribute('href')
    const r = await api(cookies.admin, href)
    ok(r.status === 200 && r.text.includes(WEEK) && r.text.includes('approved'), r.text.slice(0, 200))
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }).catch(() => null), page.locator('[data-testid="ptpay-history-csv"] a').first().click()])
    clicks.push(`${S} · History CSV`)
    ok(dl, 'no download')
  })
  await check(S, 'history Open → that week\'s lines', async () => {
    await press(page, S, `ptpay-history-open-${WEEK}`, 'Open (history)')
    ok(page.url().includes(`/pt-pay/week?w=${WEEK}`), page.url())
    ok(await tid(page, 'ptpay-lines').count(), 'no lines')
  })
  await press(page, S, 'ptpay-tab-payout-list', 'tab Payout list')
  await press(page, S, 'ptpay-tab-pts', 'tab PTs')
  await layoutChecks(page, S, 'history/tabs', phone)
  await w.assertClean('history')
  await ctx.close()
}

// ── Access, cron, notification ──────────────────────────────────────────────────────────────
async function accessChecks(cookies) {
  const S = 'access'
  const apis = ['/api/admin/cm/pt-pay/roster', '/api/admin/cm/pt-pay/weeks', `/api/admin/cm/pt-pay/weeks/${WEEK}`, `/api/admin/cm/pt-pay/weeks/${WEEK}/payout`, '/api/admin/cm/pt-pay/import', '/api/admin/cm/staff']
  for (const p of apis) {
    await check(S, `signed-out: ${p} is 401`, async () => { const r = await api(null, p); ok(r.status === 401, String(r.status)) })
    await check(S, `event PT: ${p} is 401`, async () => { const r = await api(posCookie, p); ok(r.status === 401, String(r.status)) })
    await check(S, `store owner: ${p} is 403`, async () => { const r = await api(cookies.store, p); ok(r.status === 403, String(r.status)) })
  }
  await check(S, 'POST actions refused for signed-out / PT / store owner', async () => {
    const init = { method: 'POST', body: JSON.stringify({ action: 'calculate' }), headers: { 'content-type': 'application/json' } }
    ok((await api(null, `/api/admin/cm/pt-pay/weeks/${WEEK}`, init)).status === 401, 'anon')
    ok((await api(posCookie, `/api/admin/cm/pt-pay/weeks/${WEEK}`, init)).status === 401, 'pt')
    ok((await api(cookies.store, `/api/admin/cm/pt-pay/weeks/${WEEK}`, init)).status === 403, 'store')
  })
  await check(S, 'ops manager can use PT pay', async () => { const r = await api(cookies.ops, '/api/admin/cm/pt-pay/weeks'); ok(r.status === 200, String(r.status)) })
  await check(S, 'PT till staff list carries no bank details', async () => {
    const r = await api(null, '/api/cm/staff')
    ok(!/bank/i.test(r.text) && !FULL_ACCTS.some((a) => r.text.includes(a)), r.text.slice(0, 200))
  })
  await check(S, 'anon key reads no pay tables or bank columns', async () => {
    for (const t of ['cm_pay_weeks', 'cm_pay_lines', 'cm_pay_week_events', 'cm_pt_roster', 'cm_staff?select=bank_account_no']) {
      const res = await fetch(`${SUPA}/rest/v1/${t}`, { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } })
      const body = await res.json().catch(() => null)
      ok(!res.ok || (Array.isArray(body) && body.length === 0), `${t}: ${res.status}`)
    }
  })
}
async function cronChecks() {
  const S = 'cron'
  await check(S, 'cron without auth is 401', async () => { const r = await api(null, `/api/cron/cm-pt-pay?week=${CRON_WEEK}`); ok(r.status === 401, String(r.status)) })
  await check(S, 'cron makes a DRAFT (never approves) and one admin notification with dates and total', async () => {
    const a = await staffRow('Test PT Aina')
    await rest('cm_pt_roster', { method: 'POST', body: JSON.stringify([{ kiosk_id: cmKiosk(), business_day: CRON_WEEK, shift: 'morning', staff_id: a.id, note: '' }]) })
    // Fully after the switch: the XCMS till pays (RM600 → +50), voided/test sales do not.
    await tillDay(CRON_WEEK, a.id, [{ staff: a.id, role: 'owner', from: [9, 50], to: [22, 0] }], [{ h: 11, total: 600 }, { h: 12, total: 900, voided: true }, { h: 13, total: 400, test: true }])
    const r = await api(null, `/api/cron/cm-pt-pay?week=${CRON_WEEK}`, { headers: { authorization: 'Bearer local-test-cron' } })
    ok(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`)
    const wk = await week(CRON_WEEK)
    ok(wk && wk.status === 'draft' && wk.approved_by === null && wk.calculated_by === null, JSON.stringify(wk && { s: wk.status }))
    const n = await rest('notifications?reference_type=eq.cm_pt_pay&select=title,message,reference_id')
    // One per admin user (super_admin + ops_manager); same text.
    ok(n.length >= 1 && n.every((x) => x.title === 'PT pay ready to check: 31/12 - 6/1' && /total RM\s?110\.00/.test(x.message) && /Draft only/.test(x.message)), JSON.stringify(n))
    const ev = await rest(`cm_pay_week_events?pay_week_id=eq.${wk.id}&select=kind`)
    ok(ev.length === 1 && ev[0].kind === 'cron_draft', JSON.stringify(ev))
    // Sunway opens on 1 Jan inside this week, so the note names each kiosk.
    ok(wk.sales_source_note.startsWith('CM: Sales: XCMS till 31 Dec–6 Jan · Sunway: Sales: not open 31 Dec · XCMS till 1–6 Jan') && wk.hourly_sales.length === 1 && wk.hourly_sales[0].src === 'till' && wk.hourly_sales[0].k === 'CM', `${wk.sales_source_note} ${JSON.stringify(wk.hourly_sales)}`)
  })
  await check(S, 'cron skips an approved week (nothing changes, no new notification)', async () => {
    const r1 = await api(null, `/api/cron/cm-pt-pay?week=${WEEK}`, { headers: { authorization: 'Bearer local-test-cron' } })
    ok(r1.status === 200 && /approved/i.test(r1.text), `${r1.status} ${r1.text.slice(0, 200)}`)
    ok((await week(WEEK)).status === 'approved', 'changed')
    const n = await rest('notifications?reference_type=eq.cm_pt_pay&select=title')
    ok(n.every((x) => /31\/12/.test(x.title)), JSON.stringify(n))
  })
}

async function oldWeekChecks(cookies) {
  const S = 'shopify-60-days'
  const calc = (w) => api(cookies.admin, `/api/admin/cm/pt-pay/weeks/${w}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'calculate' }) })
  await check(S, 'a week over 60 days old is refused with read_orders only (no orders read, nothing saved)', async () => {
    await fetch(`${SHOP_CTL}/reset`, { method: 'POST' })
    const r = await calc(OLD_WEEK)
    ok(r.status === 502 && /over 60 days ago/.test(r.body?.error ?? '') && /read_all_orders/.test(r.body?.error ?? ''), `${r.status} ${r.text.slice(0, 300)}`)
    const log = await shopLog()
    ok(log.some((l) => l.kind === 'scopes') && !log.some((l) => l.kind === 'orders'), JSON.stringify(log.map((l) => l.kind)))
    ok(!(await week(OLD_WEEK)), 'week saved')
  })
  await check(S, 'the same week calculates once the token has read_all_orders', async () => {
    await shopMode('all_orders')
    const r = await calc(OLD_WEEK)
    ok(r.status === 200, `${r.status} ${r.text.slice(0, 300)}`)
    ok((await shopLog()).some((l) => l.kind === 'orders'), 'no orders call')
    ok((await week(OLD_WEEK))?.status === 'draft', 'not saved as draft')
    await shopMode('ok')
  })
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const started = new Date()
  const bundle = await startMocks()
  await resetData()
  const appLog = await startApp(3000, { SHOPIFY_STORE_DOMAIN: 'localhost:8463', SHOPIFY_ADMIN_TOKEN: 'mock-token-not-real', NODE_EXTRA_CA_CERTS: bundle })
  const cookies = {
    admin: await cookiesFor('tracker-admin@example.test'),
    ops: await cookiesFor('tracker-ops@example.test'),
    store: await cookiesFor('tracker-store@example.test'),
  }
  const browser = await chromium.launch()
  try {
    await accessChecks(cookies)
    const sizes = [['desktop', { width: 1280, height: 900 }, false], ['phone', { width: 390, height: 844 }, true]].filter(([k]) => !process.env.E2E_ONLY || process.env.E2E_ONLY === k)
    for (const [, vp, phone] of sizes) await flow(browser, cookies, vp, phone)
    await cronChecks()
    await oldWeekChecks(cookies)
    await check('logs', 'app logs hold no account number, IC, phone or token', async () => {
      const log = appLog()
      const hit = log.match(new RegExp([...FULL_ACCTS, IC_MARKER, 'mock-token-not-real', 'mock-access-token', '0100000201', 'PRIVATE KEY'].join('|')))
      ok(!hit, `found ${hit?.[0]}`)
      return `${log.split('\n').filter((l) => l.includes('pt-pay') || l.includes('PT pay')).length} PT pay log lines`
    })
    await check('shopify', 'no call to Shopify wrote anything (no mutation), every call had the token', async () => {
      const log = await shopLog()
      ok(log.length && log.every((l) => l.token_ok && !l.mutation), JSON.stringify(log.slice(0, 3)))
    })
  } finally {
    await browser.close()
    for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} }
  }
  const failed = results.filter((r) => !r.pass)
  const lines = [
    `CM PT pay E2E — ${started.toISOString()} — ${results.length - failed.length}/${results.length} passed, ${clicks.length} clicks`,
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
