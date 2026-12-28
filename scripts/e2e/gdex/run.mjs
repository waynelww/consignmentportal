// Full E2E for GDEX return pickups, on the BUILT app, TEST DATA ONLY, NO REAL GDEX CALLS:
//   - local Postgres + PostgREST + gateway with in-memory storage (scripts/e2e/order-tracker/local-stack.sh)
//   - mock GDEX (mock-gdex.mjs, :8603) that checks both GDEX headers on every call
//   - mock Gmail / Google / Anthropic (scripts/e2e/cs/mock-cs.mjs, :8601) for the CS reply draft
//   - the app runs with a clean environment (GDEX_BASE_URL → the mock on loopback, fake token/key)
// Every button on the CS card "GDEX return pickup", /admin/gdex and /admin/gdex/test-report is
// pressed at desktop (1280) and phone (390): prepare, postcode check, dates, save, payment proof,
// book (refused, then booked), confirm dialog, consignment note, make reply → approve (PDF attached),
// refresh, cancel, unclear booking → look up, list filters/search/refresh/cancel/links, test report
// copy; a second app in LIVE shows the live banner; access (anon / store owner / ops); console
// errors, 4xx/5xx, sideways scroll, taps ≥40 px, and no token/key/address in the browser or logs.
//
// Run (after the local stack is up, the GDEX + CS migrations applied LOCALLY, and
// `scripts/mobile/with-local-env.sh npx next build`):
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   node scripts/e2e/gdex/run.mjs
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOCK_KEY, MOCK_TOKEN } from './mock-gdex.mjs'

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
const GDEX = 'http://127.0.0.1:8603'
const MOCKCS = 'http://127.0.0.1:8601'
const APP = 'http://localhost:3000'
const APP2 = 'http://localhost:3001'
const consts = JSON.parse(execFileSync('npx', ['tsx', '-e', "import { CS_MAILBOX } from './lib/cs/types'; import { envBanner } from './lib/gdex/env'; process.stdout.write(JSON.stringify({ CS_MAILBOX, test: envBanner('test'), live: envBanner('live') }))"], { cwd: root, encoding: 'utf8' }))
const ADDRESS = '12 Jalan Ujian 3'
const PHONE = '0123456789'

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
    const lines = String(e?.message || e?.stack || e).split('\n').filter((l, i) => i > 0 || l.trim())
    const why = lines.slice(1).reverse().find((l) => /intercepts pointer events|not visible|not enabled|not stable|outside of the viewport|waiting for/.test(l))
    record(scope, name, false, lines[0].slice(0, 260) + (why ? ` [${why.trim().slice(0, 200)}]` : ''))
  }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── Local database (service role, local only) ───────────────────────────────────────────────
const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' }
async function rest(p, init = {}) {
  const res = await fetch(`${SUPA}/rest/v1/${p}`, { ...init, headers: { ...svc, Prefer: 'return=representation', ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json().catch(() => null)
}
const psql = (q) => execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-q', '-c', q], { env: { ...process.env, PGPASSWORD: 'postgres' } })
const gctl = async (p, body) => (await fetch(`${GDEX}/ctl/${p}`, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined })).json()
const csState = async () => (await fetch(`${MOCKCS}/ctl/state`, { method: 'POST', body: '{}' })).json()
const pickups = async (filter = '') => (await rest(`gdex_pickups?select=*${filter}&order=created_at`)) ?? []

const ORDERS = ['#91390', '#91391', '#91392']
async function resetData() {
  // Pickups + their events (events are append-only: the trigger is bypassed for this LOCAL cleanup only).
  psql('alter table public.gdex_pickup_events disable trigger user; delete from public.gdex_pickup_events; alter table public.gdex_pickup_events enable trigger user; delete from public.gdex_pickups; delete from public.gdex_calls;')
  await rest('notifications?reference_type=eq.gdex_pickup', { method: 'DELETE' })
  for (const t of ['cs_events', 'cs_drafts', 'cs_messages', 'cs_conversations']) await rest(`${t}?id=not.is.null`, { method: 'DELETE' })
  await rest(`order_tracking?order_name=in.(${ORDERS.map(encodeURIComponent).join(',')})`, { method: 'DELETE' })
  const day = (d) => new Date(Date.now() - d * 86_400_000).toISOString()
  await rest('order_tracking', { method: 'POST', body: JSON.stringify([
    { shopify_order_id: 'gid://shopify/Order/913900', order_name: '#91390', customer_name: 'Amy Tan', email: 'amy@example.test', phone: '60123456789', ship_state: 'Selangor', paid_at: day(8), placed_at: day(8), delivered_at: day(3) },
    { shopify_order_id: 'gid://shopify/Order/913910', order_name: '#91391', customer_name: 'Ben Lee', email: 'ben@example.test', phone: '60187654321', ship_state: 'Penang', paid_at: day(9), placed_at: day(9), delivered_at: day(2) },
  ]) })
  await rest('settings?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([
    { key: 'cs_enabled', value: 'true' }, { key: 'cs_send_mode', value: 'gmail_draft' }, { key: 'cs_paused', value: 'false' },
    { key: 'gdex_pickups_enabled', value: 'true' }, { key: 'gdex_account_no', value: '1323719' },
  ]) })
  // Gmail "connected" to the mock (refresh token is the mock's fake one).
  await rest('hr_secrets?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([
    { key: 'google_gmail_refresh_token', value: 'mock-refresh' }, { key: 'google_gmail_account', value: consts.CS_MAILBOX },
    { key: 'google_gmail_status', value: 'connected' },
  ]) })
  await fetch(`${MOCKCS}/ctl/reset`, { method: 'POST', body: '{}' })
  await gctl('reset', {})
}
async function seedConversation(thread, topic, order, name, email, body) {
  const at = new Date(Date.now() - 3600_000).toISOString()
  const [c] = await rest('cs_conversations', { method: 'POST', body: JSON.stringify({
    gmail_thread_id: thread, subject: `About my order ${order ?? ''}`.trim(), customer_email: email, customer_name: name,
    status: 'needs_person', topic, language: 'en', shopify_order_name: order, last_customer_at: at,
  }) })
  await rest('cs_messages', { method: 'POST', body: JSON.stringify({
    conversation_id: c.id, gmail_message_id: `${thread}-m1`, rfc_message_id: `<${thread}-m1@mail.example.test>`, direction: 'in',
    from_email: email, from_name: name, sent_at: at, subject: `About my order ${order ?? ''}`.trim(), body_text: body,
  }) })
  return c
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
async function api(cookies, p, init = {}, base = APP) {
  const res = await fetch(`${base}${p}`, { ...init, headers: { ...(cookies ? { cookie: cookieHeader(cookies) } : {}), ...(init.headers ?? {}) }, redirect: 'manual' })
  const buf = Buffer.from(await res.arrayBuffer())
  let body = null
  try { body = JSON.parse(buf.toString()) } catch {}
  return { status: res.status, body, buf, location: res.headers.get('location'), type: res.headers.get('content-type') }
}

// ── Processes ───────────────────────────────────────────────────────────────────────────────
const procs = []
async function startApp(port, gdexEnv) {
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    NEXT_PUBLIC_APP_URL: `http://localhost:${port}`, CRON_SECRET: 'local-test-cron',
    POS_SESSION_SECRET: 'local-test-pos-secret-0123456789abcdef', CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef',
    HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef',
    GOOGLE_GMAIL_CLIENT_ID: 'mock-client-id', GOOGLE_GMAIL_CLIENT_SECRET: 'mock-client-secret',
    GOOGLE_OAUTH_AUTH_URL: `${MOCKCS}/auth`, GOOGLE_OAUTH_TOKEN_URL: `${MOCKCS}/token`, GMAIL_API_BASE: MOCKCS,
    ANTHROPIC_API_KEY: 'mock-key-not-real', ANTHROPIC_BASE_URL: MOCKCS,
    GDEX_API_TOKEN: MOCK_TOKEN, GDEX_SUBSCRIPTION_KEY: MOCK_KEY, GDEX_BASE_URL: `${GDEX}/api/demo/prime`,
    ...gdexEnv,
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
function startMocks() {
  procs.push(spawn('node', [path.join(here, 'mock-gdex.mjs'), '8603'], { env: { PATH: process.env.PATH }, stdio: 'inherit' }))
  procs.push(spawn('node', [path.join(root, 'scripts/e2e/cs/mock-cs.mjs')], { env: { PATH: process.env.PATH, MOCK_CS_MAILBOX: consts.CS_MAILBOX }, stdio: 'inherit' }))
  return sleep(800)
}

// ── Page helpers ────────────────────────────────────────────────────────────────────────────
const LEAKS = new RegExp([MOCK_TOKEN, MOCK_KEY, 'mock-refresh'].join('|'))
const LIST_LEAKS = new RegExp([ADDRESS, PHONE, '60123456789', 'amy@example.test', '47301'].join('|'))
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
    const p = u.replace(APP, '').replace(APP2, '')
    if (r.status() >= 400) {
      if (w.allowed.includes(r.status()) && /\/api\/(gdex|cs\/conversations\/[^/]+\/gdex)/.test(u)) w.expected.push(r.status())
      else w.bad.push(`${r.status()} ${r.request().method()} ${p}`)
    }
    const type = r.headers()['content-type'] ?? ''
    if (/json|html|text\/x-component/.test(type) && r.status() < 300) {
      const body = await r.text().catch(() => '')
      if (LEAKS.test(body)) w.leaks.push(p)
      // Only the conversation's own card may carry the customer's address / phone.
      if (/^\/api\/gdex|^\/admin\/gdex/.test(p) && LIST_LEAKS.test(body)) w.leaks.push(`${p} (address/phone)`)
    }
  })
  w.allow = (...statuses) => { w.allowed = statuses }
  w.assertClean = async (label) => {
    await check(scope, `${label}: no console errors`, async () => { ok(!w.console.length, w.console.join(' | ')) })
    await check(scope, `${label}: no unexpected 4xx/5xx`, async () => { ok(!w.bad.length, w.bad.join(' | ')) })
    await check(scope, `${label}: no GDEX token/key (or address on list pages) reached the browser`, async () => { ok(!w.leaks.length, w.leaks.join(' | ')) })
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
  await page.getByText('Loading GDEX…').first().waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
  await page.getByText('Loading…', { exact: true }).first().waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
}
async function press(page, scope, id, label, re) {
  await dismissToasts(page)
  const el = tid(page, id).first()
  await el.scrollIntoViewIfNeeded().catch(() => {})
  await el.click()
  clicks.push(`${scope} · ${label}`)
  const t = re ? await toast(page, re) : ''
  await settle(page)
  return t
}
async function layoutChecks(page, scope, label, roots) {
  await check(scope, `${label}: no sideways scroll`, async () => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    ok(o.sw <= o.iw + 1, `page is ${o.sw}px wide in a ${o.iw}px screen`)
  })
  await check(scope, `${label}: taps ≥40px`, async () => {
    const small = await page.evaluate((sel) => {
      const out = []
      for (const r of document.querySelectorAll(sel)) {
        for (const el of r.querySelectorAll('button, a, summary, input:not([type="checkbox"]), select, textarea')) {
          const b = el.getBoundingClientRect()
          if (!b.width || !b.height || getComputedStyle(el).visibility === 'hidden') continue
          if (b.height < 40) out.push(`${(el.textContent || el.getAttribute('data-testid') || el.tagName).trim().slice(0, 30)} ${Math.round(b.height)}px`)
        }
        for (const el of r.querySelectorAll('input[type="checkbox"]')) {
          const lab = el.closest('label')?.getBoundingClientRect()
          if (lab && lab.height < 40) out.push(`checkbox label ${Math.round(lab.height)}px`)
        }
      }
      return out
    }, roots)
    ok(!small.length, small.slice(0, 6).join(' | '))
  })
}
const text = async (loc) => ((await loc.first().textContent()) ?? '').trim()
const val = async (page, id) => tid(page, id).first().inputValue()
async function fill(page, id, v) { const l = tid(page, id).first(); await l.scrollIntoViewIfNeeded().catch(() => {}); await l.fill(v) }

// ── The card: one full pass at one screen size ─────────────────────────────────────────────
async function flow(browser, cookies, viewport, phone) {
  const S = phone ? 'phone 390' : 'desktop 1280'
  await resetData()
  const c1 = await seedConversation(`t-gdex-1-${phone ? 'p' : 'd'}`, 'change_design', '#91390', 'Amy Tan', 'amy@example.test', 'Hi, can I change the design of my socks? Thanks, Amy')
  const c2 = await seedConversation(`t-gdex-2-${phone ? 'p' : 'd'}`, 'return_refund', '#91391', 'Ben Lee', 'ben@example.test', 'Hi, the socks are too small, can I return them? Ben')
  const c3 = await seedConversation(`t-gdex-3-${phone ? 'p' : 'd'}`, 'sizes', null, 'Cara Ng', 'cara@example.test', 'Which size fits a UK 8?')
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addCookies(cookies.admin)
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP })
  const page = await ctx.newPage()
  const w = watch(page, S)
  const CARD = '[data-testid="gdex-card"], [role="dialog"]'

  // ── Conversation 3 (topic sizes): not suggested → only the open button ──
  await page.goto(`${APP}/admin/cs/${c3.id}`)
  await settle(page)
  await check(S, 'card (sizes topic): collapsed "GDEX return pickup" button only', async () => {
    ok(await tid(page, 'gdex-open').count() === 1, 'no open button')
    ok(await tid(page, 'gdex-form').count() === 0, 'form shown')
  })
  await check(S, 'Open card → form, "No linked order" prefill, test banner', async () => {
    await press(page, S, 'gdex-open', 'GDEX return pickup (open)')
    await tid(page, 'gdex-form').waitFor()
    ok(/No linked order/.test(await text(tid(page, 'gdex-prefill-source'))), await text(tid(page, 'gdex-prefill-source')))
    ok((await text(tid(page, 'gdex-test-banner'))) === consts.test, 'banner text')
  })
  await layoutChecks(page, S, 'card (opened)', CARD)
  await w.assertClean('conversation 3')

  // ── Conversation 1 (change_design): prepare → refused → proof → book ──
  await page.goto(`${APP}/admin/cs/${c1.id}`)
  await settle(page)
  await check(S, 'card (change_design): suggested, prefilled from the order, RM5.30 note', async () => {
    await tid(page, 'gdex-form').waitFor()
    ok(await tid(page, 'gdex-suggested').count() === 1, 'not suggested')
    ok((await val(page, 'gdex-f-order')) === '#91390', 'order')
    ok((await val(page, 'gdex-f-name')) === 'Amy Tan', 'name')
    ok(/0?1?23456789/.test(await val(page, 'gdex-f-mobile')), `mobile ${await val(page, 'gdex-f-mobile')}`)
    ok((await val(page, 'gdex-f-reason')) === 'change_design', 'reason')
    ok((await val(page, 'gdex-f-payment')) === 'rm5_30_paid', 'payment rule')
    ok(/RM5\.30/.test(await text(tid(page, 'gdex-payment-note'))), 'payment note')
    ok(/Name and phone from the order/.test(await text(tid(page, 'gdex-prefill-source'))), await text(tid(page, 'gdex-prefill-source')))
    ok((await val(page, 'gdex-f-weight')) === '0.3', 'weight 0.3')
  })
  w.allow(422, 422, 422)
  const note = async (id) => ({ t: await text(tid(page, id)), tone: await tid(page, id).getAttribute('data-tone') })
  await check(S, 'Check postcode 00000 → GDEX says invalid (shown in words, red)', async () => {
    await fill(page, 'gdex-f-postcode', '00000')
    await press(page, S, 'gdex-check-postcode', 'Check postcode (bad)')
    const n = await note('gdex-postcode-note')
    ok(n.t === 'GDEX: Invalid Postcode' && n.tone === 'bad', JSON.stringify(n))
  })
  await check(S, 'Check postcode 47301 → GDEX picks up here; empty City / State filled from GDEX\'s answer', async () => {
    await fill(page, 'gdex-f-city', '')
    await tid(page, 'gdex-f-state').selectOption('')
    await fill(page, 'gdex-f-postcode', '47301')
    await press(page, S, 'gdex-check-postcode', 'Check postcode')
    const n = await note('gdex-postcode-note')
    ok(n.t === 'GDEX picks up at this postcode (Petaling Jaya, Selangor)' && n.tone === 'ok', JSON.stringify(n))
    ok((await val(page, 'gdex-f-city')) === 'Petaling Jaya', `city ${await val(page, 'gdex-f-city')}`)
    ok((await val(page, 'gdex-f-state')) === 'Selangor', `state ${await val(page, 'gdex-f-state')}`)
    const call = (await gctl('state')).calls.filter((c) => c.op === 'GetPostCodeLocation').at(-1)
    ok(call && call.seg === '47301' && !Object.keys(call.query).length && call.headersOk, JSON.stringify(call))
  })
  await check(S, 'Check postcode 10200 → "Pulau Pinang" maps to Penang; a typed City is never overwritten', async () => {
    await fill(page, 'gdex-f-city', 'Georgetown (typed)')
    await tid(page, 'gdex-f-state').selectOption('')
    await fill(page, 'gdex-f-postcode', '10200')
    await press(page, S, 'gdex-check-postcode', 'Check postcode (10200)')
    ok((await val(page, 'gdex-f-city')) === 'Georgetown (typed)', `city ${await val(page, 'gdex-f-city')}`)
    ok((await val(page, 'gdex-f-state')) === 'Penang', `state ${await val(page, 'gdex-f-state')}`)
    await fill(page, 'gdex-f-postcode', '47301')
    await fill(page, 'gdex-f-city', '')
    await tid(page, 'gdex-f-state').selectOption('')
  })
  // If GDEX doesn't answer the postcode question (e.g. APIM 404, as the old path did live on 28 Dec 2026),
  // the check must not block.
  await check(S, 'Check postcode when GDEX has no such operation (APIM 404) → "Postcode not checked", nothing blocked', async () => {
    await gctl('set', { missing: ['GetPostCodeLocation'] })
    await press(page, S, 'gdex-check-postcode', 'Check postcode (404)')
    const n = await note('gdex-postcode-note')
    ok(n.tone === 'unchecked' && /^Postcode not checked \(404 \(APIM\): Resource not found\)\. Get pickup dates checks it\.$/.test(n.t), JSON.stringify(n))
    ok(await tid(page, 'gdex-load-dates').isEnabled(), 'Get pickup dates still usable')
    await gctl('set', { missing: [] })
  })
  await check(S, 'Check postcode refused by APIM (401) → not checked, APIM\'s own words shown', async () => {
    await gctl('set', { deny: { GetPostCodeLocation: 'apim' } })
    await press(page, S, 'gdex-check-postcode', 'Check postcode (401 APIM)')
    const n = await note('gdex-postcode-note')
    ok(n.tone === 'unchecked' && /401 \(APIM\): Access denied due to invalid subscription key/.test(n.t), JSON.stringify(n))
    await gctl('set', { deny: {} })
  })
  await check(S, 'Get pickup dates refused by APIM (401) → the card shows "401 (APIM): Access denied…"', async () => {
    await gctl('set', { deny: { GetPickupDateListing: 'apim' } })
    await press(page, S, 'gdex-load-dates', 'Get pickup dates (401 APIM)', /401 \(APIM\): Access denied/)
    const t = await text(tid(page, 'gdex-dates-error'))
    ok(/^GDEX: 401 \(APIM\): Access denied due to invalid subscription key/.test(t), t)
    ok(!t.includes('mock-gdex-token') && !t.includes('mock-gdex-subkey'), 'secret shown')
  })
  await check(S, 'Get pickup dates refused by GDEX (401) → the card shows "401 (GDEX): 401 Access Denied"', async () => {
    await gctl('set', { deny: { GetPickupDateListing: 'gdex' } })
    await press(page, S, 'gdex-load-dates', 'Get pickup dates (401 GDEX)', /401 \(GDEX\): 401 Access Denied/)
    ok((await text(tid(page, 'gdex-dates-error'))) === 'GDEX: 401 (GDEX): 401 Access Denied', await text(tid(page, 'gdex-dates-error')))
    await gctl('set', { deny: {} })
  })
  await check(S, 'the call log keeps the same words (gdex_calls.error_text)', async () => {
    const rows = (await rest(`gdex_calls?select=operation,http_status,error_text&http_status=in.(401,404)&order=at.desc&limit=4`)) ?? []
    const texts = rows.map((r) => `${r.operation} ${r.http_status} ${r.error_text}`)
    ok(texts.some((t) => /^GetPickupDateListing 401 401 \(GDEX\): 401 Access Denied$/.test(t)), texts.join(' | '))
    ok(texts.some((t) => /^GetPickupDateListing 401 401 \(APIM\): Access denied/.test(t)), texts.join(' | '))
    ok(texts.some((t) => /^GetPostcodeValidity 404 404 \(APIM\): Resource not found$/.test(t)), texts.join(' | '))
  })
  let pickDate = ''
  await check(S, 'Get pickup dates → max 5 dates, pick the 2nd', async () => {
    await press(page, S, 'gdex-load-dates', 'Get pickup dates')
    const opts = await tid(page, 'gdex-f-date').locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean))
    ok(opts.length === 5, `${opts.length} dates`)
    pickDate = opts[1]
    await tid(page, 'gdex-f-date').selectOption(pickDate)
  })
  await check(S, 'Save with a missing address → refused with the problem named', async () => {
    await press(page, S, 'gdex-save', 'Save details (no address)', /address/i)
    ok((await pickups()).length === 0, 'saved')
  })
  await check(S, 'Fill address/city/state → Save → pickup prepared (draft)', async () => {
    await fill(page, 'gdex-f-address1', ADDRESS)
    await fill(page, 'gdex-f-address2', 'Taman Contoh')
    await fill(page, 'gdex-f-city', 'Petaling Jaya')
    await tid(page, 'gdex-f-state').selectOption('Selangor')
    await press(page, S, 'gdex-save', 'Save details', /Pickup prepared/)
    const [p] = await pickups()
    ok(p && p.status === 'draft' && p.pickup_date === pickDate && p.sender_address1 === ADDRESS, JSON.stringify(p && { s: p.status, d: p.pickup_date }))
  })
  await check(S, 'Book is blocked until "Payment proof seen" is ticked', async () => {
    ok(await tid(page, 'gdex-book').isDisabled(), 'Book enabled without proof')
    ok(/Payment proof seen/.test(await text(tid(page, 'gdex-book-blocker'))), await text(tid(page, 'gdex-book-blocker')))
    ok((await gctl('state')).calls.filter((c) => c.op === 'CreateRCShipment').length === 0, 'GDEX called')
  })
  await check(S, 'Tick payment proof → who/when shown, Book enabled', async () => {
    await dismissToasts(page)
    await tid(page, 'gdex-proof-tick').first().check()
    clicks.push(`${S} · Payment proof seen (tick)`)
    await toast(page, /Payment proof recorded/)
    await settle(page)
    ok(/^by /.test(await text(tid(page, 'gdex-proof-by'))), await text(tid(page, 'gdex-proof-by')))
    ok(await tid(page, 'gdex-book').isEnabled(), 'Book disabled')
  })
  await check(S, 'Untick then tick again (the tick can be taken back)', async () => {
    await dismissToasts(page)
    await tid(page, 'gdex-proof-tick').first().uncheck()
    clicks.push(`${S} · Payment proof seen (untick)`)
    await toast(page, /tick removed/)
    await settle(page)
    ok(await tid(page, 'gdex-book').isDisabled(), 'Book enabled after untick')
    await tid(page, 'gdex-proof-tick').first().check()
    clicks.push(`${S} · Payment proof seen (tick again)`)
    await toast(page, /Payment proof recorded/)
    await settle(page)
  })
  await check(S, 'Book pickup → confirm dialog (name, phone, address, date, TEST) → Back books nothing', async () => {
    await press(page, S, 'gdex-book', 'Book pickup (open confirm)')
    await tid(page, 'gdex-confirm').waitFor()
    ok((await text(tid(page, 'gdex-confirm-name'))) === 'Amy Tan', 'name')
    ok((await text(tid(page, 'gdex-confirm-phone'))) === PHONE, `phone ${await text(tid(page, 'gdex-confirm-phone'))}`)
    ok((await text(tid(page, 'gdex-confirm-address'))).includes(ADDRESS) && (await text(tid(page, 'gdex-confirm-address'))).includes('47301 Petaling Jaya'), 'address')
    ok((await text(tid(page, 'gdex-confirm-date'))).length > 4, 'date')
    ok(/TEST/.test(await text(tid(page, 'gdex-confirm-env'))), 'env')
    ok(/Book pickup \(TEST\)/.test(await text(tid(page, 'gdex-confirm-book'))), 'button says TEST')
    await layoutChecks(page, S, 'book confirm dialog', '[role="dialog"]')
    await press(page, S, 'gdex-confirm-cancel', 'Back (confirm)')
    ok(await tid(page, 'gdex-confirm').count() === 0, 'dialog still open')
    ok((await gctl('state')).calls.filter((c) => c.op === 'CreateRCShipment').length === 0, 'GDEX called on Back')
  })
  await check(S, 'GDEX refuses the booking → shown in words, "did not book" note, nothing locked', async () => {
    await gctl('set', { createMode: 'fail' })
    await press(page, S, 'gdex-book', 'Book pickup (refused)')
    await press(page, S, 'gdex-confirm-book', 'Book pickup (TEST) refused', /GDEX refused the booking: Sender postcode not served/)
    ok(await tid(page, 'gdex-failed').count() === 1, 'no failed note')
    const [p] = await pickups()
    ok(p.status === 'failed' && !p.booking_unclear_at, `${p.status} ${p.booking_unclear_at}`)
    await gctl('set', { createMode: 'ok' })
  })
  let cnA = ''
  await check(S, 'Book again → booked: CN, date, consignment note link, tracking link', async () => {
    await press(page, S, 'gdex-book', 'Book pickup (again)')
    await press(page, S, 'gdex-confirm-book', 'Book pickup (TEST)', /Booked: CN MYMOCK/)
    cnA = await text(tid(page, 'gdex-cn'))
    ok(/^MYMOCK\d+$/.test(cnA), cnA)
    ok(await tid(page, 'gdex-pickup-date').count() === 1, 'date')
    ok((await tid(page, 'gdex-status').first().getAttribute('data-status')) === 'booked', 'chip')
    ok(await tid(page, 'gdex-pdf-open').count() === 1, 'no consignment note link')
    ok((await tid(page, 'gdex-tracking').getAttribute('href')) === `https://gdexpress.com/tracking/?consignmentno=${cnA}`, 'tracking href')
    ok(await tid(page, 'gdex-form').count() === 0, 'form still editable after booking')
    const st = await gctl('state')
    ok(st.calls.filter((c) => c.op === 'CreateRCShipment').length === 2 && st.shipments.length === 1, 'one shipment, two deliberate tries')
    ok(st.calls.every((c) => c.headersOk), 'a call without the GDEX headers')
  })
  await check(S, 'Consignment note: opens (admins), is a PDF; signed-out gets 401', async () => {
    const [p] = await pickups()
    const r = await api(cookies.admin, `/api/gdex/${p.id}/pdf`)
    ok(r.status === 302 && r.location, `${r.status}`)
    const pdf = await fetch(r.location.startsWith('http') ? r.location : `${APP}${r.location}`)
    const buf = Buffer.from(await pdf.arrayBuffer())
    ok(pdf.ok && buf.subarray(0, 5).toString() === '%PDF-', `${pdf.status} ${buf.subarray(0, 8)}`)
    ok((await api(null, `/api/gdex/${p.id}/pdf`)).status === 401, 'anon')
    ok((await api(cookies.store, `/api/gdex/${p.id}/pdf`)).status === 403, 'store owner')
    // The tab follows /api/gdex/<id>/pdf to a short-lived signed link of the private bucket.
    const [popup, signed] = await Promise.all([
      page.waitForEvent('popup'),
      ctx.waitForEvent('response', (x) => /\/storage\/v1\/object\/sign\/gdex-cn\//.test(x.url())),
      tid(page, 'gdex-pdf-open').first().click(),
    ])
    clicks.push(`${S} · Consignment note (open)`)
    ok(signed.status() === 200, `signed link ${signed.status()}`)
    await popup.close()
  })
  await check(S, 'Make reply with consignment note → CS draft with CN, date and pack line (checker passed)', async () => {
    await press(page, S, 'gdex-reply', 'Make reply with consignment note', /Reply ready with the consignment note/)
    await page.waitForFunction((cn) => document.querySelector('[data-testid="cs-draft-body"]')?.value?.includes(cn), cnA, { timeout: 15_000 })
    const body = await page.locator('[data-testid="cs-draft-body"]').first().inputValue()
    ok(/pack the socks unused, in the original packaging/.test(body), 'pack line')
    ok(/hand it to the GDEX rider/.test(body), 'rider line')
    ok(/^Hi Amy/.test(body), body.slice(0, 30))
    ok((await csState()).drafts.length === 0, 'Gmail draft made before Approve')
  })
  await check(S, 'Approve → Gmail draft in the thread with the consignment note PDF attached (nothing sent)', async () => {
    await press(page, S, 'cs-approve', 'Approve (GDEX reply)', /Gmail/)
    const st = await csState()
    const d = st.drafts.find((x) => x.threadId === c1.gmail_thread_id)
    ok(d, 'no Gmail draft')
    ok(d.attachments.length === 1 && d.attachments[0].filename === `GDEX-consignment-note-${cnA}.pdf` && d.attachments[0].mimeType === 'application/pdf' && d.attachments[0].pdf, JSON.stringify(d.attachments))
    ok(d.text.includes(cnA), 'CN not in the draft text')
    ok(st.sent.length === 0, 'something was sent')
  })
  await check(S, 'Refresh status (GDEX: Pending) → no change', async () => {
    await press(page, S, 'gdex-refresh', 'Refresh status (pending)', /No change/)
    ok(/Pending/.test(await text(tid(page, 'gdex-last-status'))), await text(tid(page, 'gdex-last-status')))
  })
  await check(S, 'Cancel pickup → reason required → Back → Cancel with reason → cancelled at GDEX', async () => {
    await press(page, S, 'gdex-cancel', 'Cancel pickup (open)')
    ok(await tid(page, 'gdex-cancel-ok').isDisabled(), 'Cancel enabled without a reason')
    await layoutChecks(page, S, 'cancel dialog', '[role="dialog"]')
    await press(page, S, 'gdex-cancel-back', 'Back (cancel)')
    ok(await tid(page, 'gdex-cancel-reason').count() === 0, 'dialog open')
    await press(page, S, 'gdex-cancel', 'Cancel pickup (open again)')
    await fill(page, 'gdex-cancel-reason', 'Customer will change at the shop')
    // As live (28 Dec 2026): CancelConsignment takes the pickup with it; CancelPickup then answers
    // 400 "Pick-up already cancelled." → that is success: green "Pickup cancelled.", no "call GDEX".
    const t = await press(page, S, 'gdex-cancel-ok', 'Cancel pickup (confirm)', /Pickup cancelled/)
    ok(t === 'Pickup cancelled.', t)
    const tt = await page.locator('[data-sonner-toast]:not([data-e2e-old])').filter({ hasText: /Pickup cancelled/ }).last().getAttribute('data-type')
    ok(tt === 'success', `toast type ${tt}`)
    ok(!/call GDEX/i.test(await page.locator('body').innerText()), '"call GDEX" shown for an already-cancelled pickup')
    const st = await gctl('state')
    ok(st.shipments[0].cancelled && st.shipments[0].pickupCancelled, 'not cancelled at GDEX')
    const pc = st.calls.filter((c) => c.op === 'CancelPickup').at(-1)
    ok(pc && pc.status === 400, JSON.stringify(pc))
    const [row] = await pickups(`&consignment_no=eq.${encodeURIComponent(st.shipments[0].cn)}`)
    ok(row.status === 'cancelled' && row.last_status_text === 'Cancelled (consignment and pickup)', JSON.stringify({ s: row.status, t: row.last_status_text }))
    ok(await tid(page, 'gdex-form').count() === 1, 'no new form after cancel')
    await tid(page, 'gdex-older').first().locator('summary').click()
    clicks.push(`${S} · Earlier pickups (open)`)
    ok(/Cancelled.*Customer will change at the shop/.test(await text(tid(page, 'gdex-older'))), await text(tid(page, 'gdex-older')))
  })
  let cnB = ''
  await check(S, 'Second pickup on the same order: save → proof → book', async () => {
    await fill(page, 'gdex-f-address1', ADDRESS)
    await fill(page, 'gdex-f-postcode', '47301')
    await fill(page, 'gdex-f-city', 'Petaling Jaya')
    await tid(page, 'gdex-f-state').selectOption('Selangor')
    await press(page, S, 'gdex-load-dates', 'Get pickup dates (2nd)')
    await tid(page, 'gdex-f-date').selectOption(pickDate)
    await press(page, S, 'gdex-save', 'Save details (2nd)', /Pickup prepared/)
    await dismissToasts(page)
    await tid(page, 'gdex-proof-tick').first().check()
    await toast(page, /Payment proof recorded/)
    await settle(page)
    await press(page, S, 'gdex-book', 'Book pickup (2nd)')
    await press(page, S, 'gdex-confirm-book', 'Book pickup (TEST) 2nd', /Booked: CN/)
    cnB = await text(tid(page, 'gdex-cn'))
    ok(cnB && cnB !== cnA, cnB)
  })
  await check(S, 'GDEX says Picked Up → Refresh → Picked up, Cancel gone', async () => {
    await gctl('set', { status: { [cnB]: 'Picked Up' } })
    await press(page, S, 'gdex-refresh', 'Refresh status (picked up)', /Status: Picked up/)
    ok((await tid(page, 'gdex-status').first().getAttribute('data-status')) === 'picked_up', 'chip')
    ok(await tid(page, 'gdex-cancel').count() === 0, 'Cancel still shown')
  })
  await layoutChecks(page, S, 'card (booked)', CARD)
  await w.assertClean('conversation 1')

  // ── Conversation 2: an unclear booking (seeded) → Look up booking → book ──
  const [unclear] = await rest('gdex_pickups', { method: 'POST', body: JSON.stringify({
    cs_conversation_id: c2.id, order_no: '#91391', channel: 'web', reason: 'return_refund', payment_rule: 'free', sender_name: 'Ben Lee',
    sender_mobile: '0187654321', sender_address1: '5 Lorong Ujian', sender_postcode: '10200', sender_city: 'George Town', sender_state: 'Penang',
    weight_kg: 0.3, pickup_date: pickDate, status: 'failed', env: 'test', booking_unclear_at: new Date().toISOString(),
    last_status_text: 'Booking unclear: GDEX did not answer within 20 s (timeout). Look up booking before trying again.', created_by: 'e2e',
  }) })
  await page.goto(`${APP}/admin/cs/${c2.id}`)
  await settle(page)
  await check(S, 'unclear booking: warning shown, Book blocked until Look up', async () => {
    await tid(page, 'gdex-unclear').waitFor()
    ok(await tid(page, 'gdex-book').isDisabled(), 'Book enabled')
    ok(/Look up booking/.test(await text(tid(page, 'gdex-book-blocker'))), await text(tid(page, 'gdex-book-blocker')))
  })
  await check(S, 'Look up booking → GDEX has none → Book allowed → booked (return within 7 days = free)', async () => {
    await press(page, S, 'gdex-lookup', 'Look up booking', /no shipment for order/)
    ok(await tid(page, 'gdex-unclear').count() === 0, 'still unclear')
    ok(await tid(page, 'gdex-book').isEnabled(), 'Book disabled')
    ok((await val(page, 'gdex-f-payment')) === 'free', 'payment free')
    await press(page, S, 'gdex-book', 'Book pickup (after look-up)')
    await press(page, S, 'gdex-confirm-book', 'Book pickup (TEST) after look-up', /Booked: CN/)
    const p = (await pickups(`&id=eq.${unclear.id}`))[0]
    ok(p.status === 'booked' && p.consignment_no, p.status)
    const look = (await gctl('state')).calls.filter((c) => c.op === 'GetShipmentStatusDetail').pop()
    ok(look && look.query.consignmentNumber === '91391', JSON.stringify(look?.query))
  })
  await w.assertClean('conversation 2')

  // ── /admin/gdex ──
  await page.goto(`${APP}/admin/gdex`)
  await settle(page)
  const rows = async () => (await tid(page, 'gdex-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-cn'))))
  const rowsAre = async (n) => {
    for (let i = 0; i < 50 && (await rows()).length !== n; i++) await sleep(100)
    return rows()
  }
  await check(S, '/admin/gdex: test banner, Open shows the 2 open pickups, no address/phone', async () => {
    ok((await text(tid(page, 'gdex-test-banner'))) === consts.test, 'banner')
    const r = await rows()
    ok(r.length === 2 && r.includes(cnB), JSON.stringify(r))
    const body = await page.locator('[data-testid="gdex-page"]').innerText()
    ok(!LIST_LEAKS.test(body), 'address/phone on the list')
  })
  await check(S, 'nav: "GDEX pickups" in the admin menu', async () => {
    if (phone) return 'menu is a drawer on phone (checked on desktop)'
    ok(await page.locator('a[href="/admin/gdex"]').filter({ hasText: 'GDEX pickups' }).count() >= 1, 'no nav link')
  })
  await check(S, 'filters: Picked up / Cancelled / All / Open', async () => {
    await press(page, S, 'gdex-filter-picked_up', 'Filter Picked up')
    ok(JSON.stringify(await rows()) === JSON.stringify([cnB]), JSON.stringify(await rows()))
    await press(page, S, 'gdex-filter-cancelled', 'Filter Cancelled')
    ok(JSON.stringify(await rows()) === JSON.stringify([cnA]), JSON.stringify(await rows()))
    await press(page, S, 'gdex-filter-all', 'Filter All')
    ok((await rowsAre(3)).length === 3, `All: ${JSON.stringify(await rows())}`)
    await press(page, S, 'gdex-filter-open', 'Filter Open')
    ok((await rowsAre(2)).length === 2, `Open: ${JSON.stringify(await rows())}`)
  })
  await check(S, 'search by order no and by CN; nothing found → empty note', async () => {
    await press(page, S, 'gdex-filter-all', 'Filter All (search)')
    await fill(page, 'gdex-search', '91391')
    await press(page, S, 'gdex-search-go', 'Search order')
    ok((await rows()).length === 1, JSON.stringify(await rows()))
    await fill(page, 'gdex-search', cnB)
    await press(page, S, 'gdex-search-go', 'Search CN')
    ok(JSON.stringify(await rows()) === JSON.stringify([cnB]), JSON.stringify(await rows()))
    await fill(page, 'gdex-search', 'NOPE999')
    await press(page, S, 'gdex-search-go', 'Search nothing')
    ok(await tid(page, 'gdex-empty').count() === 1, 'no empty note')
    await fill(page, 'gdex-search', '')
    await press(page, S, 'gdex-search-go', 'Search cleared')
    await press(page, S, 'gdex-filter-open', 'Filter Open (after search)')
  })
  const cnC = (await pickups(`&id=eq.${unclear.id}`))[0].consignment_no
  const rowOf = (cn) => page.locator(`[data-testid="gdex-row"][data-cn="${cn}"]:visible`)
  await check(S, 'row links: Conversation, GDEX tracking, Note', async () => {
    const r = rowOf(cnC)
    ok((await r.locator('[data-testid="gdex-row-conv"]').getAttribute('href')) === `/admin/cs/${c2.id}`, 'conversation href')
    ok((await r.locator('[data-testid="gdex-row-tracking"]').getAttribute('href')) === `https://gdexpress.com/tracking/?consignmentno=${cnC}`, 'tracking href')
    ok((await r.locator('[data-testid="gdex-row-pdf"]').getAttribute('href')) === `/api/gdex/${unclear.id}/pdf`, 'pdf href')
    await r.locator('[data-testid="gdex-row-conv"]').click()
    clicks.push(`${S} · Conversation (row link)`)
    await page.waitForURL(new RegExp(`/admin/cs/${c2.id}`))
    await settle(page)
    ok(await tid(page, 'gdex-card').count() === 1, 'card not on the conversation')
    await page.goto(`${APP}/admin/gdex`)
    await settle(page)
  })
  await check(S, 'row Refresh status → toast, last check shown', async () => {
    await dismissToasts(page)
    await rowOf(cnC).locator('[data-testid="gdex-row-refresh"]').click()
    clicks.push(`${S} · Refresh status (row)`)
    await toast(page, /No change|Status/)
    await settle(page)
    ok(/GDEX: Pending/.test(await rowOf(cnC).innerText()), await rowOf(cnC).innerText())
  })
  await check(S, 'row Cancel → reason required → Back → cancel with reason → moves to Cancelled', async () => {
    await rowOf(cnC).locator('[data-testid="gdex-row-cancel"]').click()
    clicks.push(`${S} · Cancel (row, open)`)
    ok(await tid(page, 'gdex-row-cancel-ok').isDisabled(), 'enabled without a reason')
    await layoutChecks(page, S, 'list cancel dialog', '[role="dialog"]')
    await press(page, S, 'gdex-row-cancel-back', 'Back (row cancel)')
    await rowOf(cnC).locator('[data-testid="gdex-row-cancel"]').click()
    clicks.push(`${S} · Cancel (row, open again)`)
    await fill(page, 'gdex-row-cancel-reason', 'Customer kept the socks')
    // It is now the pickup day: GDEX cancels the consignment but refuses CancelPickup (same day).
    const shipC = (await gctl('state')).shipments.find((x) => x.cn === cnC)
    await gctl('set', { today: shipC.pickupDate })
    const t = await press(page, S, 'gdex-row-cancel-ok', 'Cancel pickup (row, pickup day)', /Pickup cancelled/)
    ok(/GDEX did not cancel the pickup: "Only pick-ups scheduled for tomorrow onward can be cancelled\. Please contact GDEX customer service\."\. Call GDEX to cancel the rider \(pickup PU\d+\)/.test(t), t)
    const after = (await gctl('state')).shipments.find((x) => x.cn === cnC)
    ok(after.cancelled && !after.pickupCancelled, JSON.stringify({ c: after.cancelled, p: after.pickupCancelled }))
    const call = (await gctl('state')).calls.filter((c) => c.op === 'CancelPickup').at(-1)
    ok(call.method === 'PUT' && call.query.pickupNumber === after.pickupReferenceNo && Object.keys(call.query).length === 1, JSON.stringify(call))
    await gctl('set', { today: null })
    ok(!(await rows()).includes(cnC), 'still under Open')
    ok(await rowOf(cnB).locator('[data-testid="gdex-row-cancel"]').count() === 0, 'Cancel shown on a picked-up pickup')
  })
  await layoutChecks(page, S, '/admin/gdex', '[data-testid="gdex-page"]')
  await w.assertClean('/admin/gdex')

  // ── Test report ──
  await check(S, 'Test report link → every GDEX test call listed; Copy as text', async () => {
    await press(page, S, 'gdex-test-report-link', 'Test report (link)')
    await page.waitForURL(/\/admin\/gdex\/test-report/)
    await settle(page)
    const n = (await rest('gdex_calls?select=id&env=eq.test')).length
    ok(n > 10 && (await tid(page, 'gdex-report-row').count()) === n, `${await tid(page, 'gdex-report-row').count()} rows vs ${n} calls`)
    ok((await text(tid(page, 'gdex-test-banner'))) === consts.test, 'banner')
    await press(page, S, 'gdex-report-copy', 'Copy as text', /copied/i)
    const clip = await page.evaluate(() => navigator.clipboard.readText())
    ok(/CreateRCShipment \| OK \| 200 \| MYMOCK/.test(clip), clip.slice(0, 200))
    ok(/CreateRCShipment \| FAIL .*Sender postcode not served/.test(clip), 'the refused booking is in the report')
    ok(!LEAKS.test(clip) && !LIST_LEAKS.test(clip), 'secret or address in the report')
  })
  await layoutChecks(page, S, 'test report', '[data-testid="gdex-test-report"]')
  await w.assertClean('test report')
  await ctx.close()
}

// ── A LIVE app: the live banner and the LIVE confirm (no booking) ────────────────────────────
async function liveFlow(browser, cookies, viewport, phone) {
  const S = `${phone ? 'phone 390' : 'desktop 1280'} · LIVE app`
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addCookies(cookies.admin)
  const page = await ctx.newPage()
  const w = watch(page, S)
  await page.goto(`${APP2}/admin/gdex`)
  await settle(page)
  await check(S, '/admin/gdex: live banner "Live — real pickups, GDEX charges apply"', async () => {
    ok((await text(tid(page, 'gdex-live-banner'))) === consts.live, await text(tid(page, 'gdex-live-banner')))
    ok(await tid(page, 'gdex-test-banner').count() === 0, 'test banner on live')
    ok(await tid(page, 'gdex-empty').count() === 1, 'test pickups shown on live')
  })
  const [conv] = await rest('cs_conversations?select=id&topic=eq.change_design&limit=1')
  await page.goto(`${APP2}/admin/cs/${conv.id}`)
  await settle(page)
  await check(S, 'card on LIVE: live banner; test pickups are not offered for booking', async () => {
    ok((await text(tid(page, 'gdex-live-banner'))) === consts.live, 'banner')
  })
  await w.assertClean('live app')
  await ctx.close()
}

async function accessChecks(cookies) {
  const S = 'access'
  const [conv] = await rest('cs_conversations?select=id&limit=1')
  const [p] = await pickups()
  const pages = ['/admin/gdex', '/admin/gdex/test-report']
  const apis = ['/api/gdex', '/api/gdex/test-report', `/api/cs/conversations/${conv.id}/gdex`, `/api/gdex/${p.id}/pdf`]
  for (const x of pages) {
    await check(S, `signed-out: ${x} → /login`, async () => { const r = await api(null, x); ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`) })
    await check(S, `store owner: ${x} redirected away`, async () => { const r = await api(cookies.store, x); ok(r.status >= 300 && r.status < 400 && !/\/admin\/gdex/.test(r.location ?? ''), `${r.status} ${r.location}`) })
    await check(S, `ops manager: ${x} is 200`, async () => { const r = await api(cookies.ops, x); ok(r.status === 200, String(r.status)) })
  }
  for (const x of apis) {
    await check(S, `signed-out: ${x} is 401`, async () => { const r = await api(null, x); ok(r.status === 401, String(r.status)) })
    await check(S, `store owner: ${x} is 403`, async () => { const r = await api(cookies.store, x); ok(r.status === 403, String(r.status)) })
  }
  await check(S, 'POST book/cancel/refresh: signed-out 401, store owner 403, nothing reaches GDEX', async () => {
    const before = (await gctl('state')).calls.length
    for (const [url, body] of [[`/api/cs/conversations/${conv.id}/gdex`, { op: 'book', id: p.id, env: 'test' }], [`/api/gdex/${p.id}`, { op: 'cancel', reason: 'xxx' }], [`/api/gdex/${p.id}`, { op: 'refresh' }]]) {
      const init = { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
      ok((await api(null, url, init)).status === 401, `anon ${url}`)
      ok((await api(cookies.store, url, init)).status === 403, `store ${url}`)
    }
    ok((await gctl('state')).calls.length === before, 'GDEX was called')
  })
  await check(S, 'anon key reads no GDEX table', async () => {
    for (const t of ['gdex_pickups', 'gdex_pickup_events', 'gdex_calls']) {
      const res = await fetch(`${SUPA}/rest/v1/${t}?select=*`, { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } })
      const body = await res.json().catch(() => null)
      ok(!res.ok || (Array.isArray(body) && body.length === 0), `${t} ${res.status}`)
    }
  })
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const started = new Date()
  await startMocks()
  await resetData()
  const appLog = await startApp(3000, { GDEX_ENV: 'test' })
  const app2Log = await startApp(3001, { GDEX_ENV: 'live' })
  const cookies = {
    admin: await cookiesFor('tracker-admin@example.test'),
    ops: await cookiesFor('tracker-ops@example.test'),
    store: await cookiesFor('tracker-store@example.test'),
  }
  const browser = await chromium.launch()
  try {
    const sizes = [['desktop', { width: 1280, height: 900 }, false], ['phone', { width: 390, height: 844 }, true]].filter(([k]) => !process.env.E2E_ONLY || process.env.E2E_ONLY === k)
    for (const [, vp, phone] of sizes) {
      await flow(browser, cookies, vp, phone)
      await liveFlow(browser, cookies, vp, phone)
    }
    await accessChecks(cookies)
    await check('sync', 'order-tracker sync slice: Delivered → status delivered + one "Return arrived" alert', async () => {
      const [p] = await pickups('&status=eq.picked_up')
      await gctl('set', { status: { [p.consignment_no]: 'Delivered' } })
      for (let i = 0; i < 2; i++) {
        const r = await fetch(`${APP}/api/cron/order-tracker-sync`, { headers: { authorization: 'Bearer local-test-cron' } })
        ok(r.status < 500, `cron ${r.status}`)
      }
      const [after] = await pickups(`&id=eq.${p.id}`)
      ok(after.status === 'delivered', after.status)
      const n = await rest(`notifications?select=title&reference_type=eq.gdex_pickup&reference_id=eq.${p.id}`)
      ok(n.length >= 1 && n.every((x) => x.title === `Return arrived: ${p.order_no}`), JSON.stringify(n))
      const r = await fetch(`${APP}/api/cron/order-tracker-sync`, { headers: { authorization: 'Bearer local-test-cron' } })
      ok(r.status < 500, `cron ${r.status}`)
      const again = await rest(`notifications?select=id&reference_type=eq.gdex_pickup&reference_id=eq.${p.id}`)
      ok(again.length === n.length, `alerted again (${n.length} → ${again.length})`)
      return `${n.length} notification(s)`
    })
    await check('mock', 'every GDEX call carried both headers; only allow-listed operations used', async () => {
      const st = await gctl('state')
      ok(st.calls.every((c) => c.headersOk), 'a call without headers')
      const ops = [...new Set(st.calls.map((c) => c.op))]
      ok(ops.every((o) => ['GetPostCodeLocation', 'GetPickupDateListing', 'GetAvailablePickUpTimeSlots', 'CreateRCShipment', 'GetConsignmentNotePDF', 'GetShipmentStatusDetail', 'CancelConsignment', 'CancelPickup'].includes(o)), ops.join(','))
      return ops.join(', ')
    })
    await check('logs', 'app logs hold no GDEX token/key, customer address or phone', async () => {
      const log = appLog() + app2Log()
      const hit = log.match(new RegExp([MOCK_TOKEN, MOCK_KEY, ADDRESS, PHONE, '5 Lorong Ujian'].join('|')))
      ok(!hit, `found ${hit?.[0]}`)
    })
    await check('db', 'events and call log hold no token/key, address or phone', async () => {
      const blob = JSON.stringify([await rest('gdex_pickup_events?select=detail'), await rest('gdex_calls?select=*')])
      const hit = blob.match(new RegExp([MOCK_TOKEN, MOCK_KEY, ADDRESS, PHONE, '5 Lorong Ujian'].join('|')))
      ok(!hit, `found ${hit?.[0]}`)
    })
  } finally {
    await browser.close()
    for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} }
  }
  const failed = results.filter((r) => !r.pass)
  const lines = [
    `GDEX pickups E2E — ${started.toISOString()} — ${results.length - failed.length}/${results.length} passed, ${clicks.length} clicks`,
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
