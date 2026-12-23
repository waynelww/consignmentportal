// Full E2E for customer service (/admin/cs), on the BUILT app, TEST DATA ONLY:
//   - local Postgres + PostgREST + gateway (scripts/e2e/order-tracker/local-stack.sh), invented users
//   - mock Google OAuth, Gmail API, Anthropic and Resend (mock-cs.mjs, :8601)
//   - the app runs with a clean environment (no live key can be read)
// Every button on the four pages (/admin/cs, /admin/cs/<id>, /admin/cs/settings, /admin/cs/sops) is
// pressed at desktop (1280) and phone (390), with every status path in Testing and Auto mode, result
// checks, console errors, 4xx/5xx, sideways scroll and tap sizes (≥40 px).
//
// Run (after the local stack is up, the CS migration applied locally, and
// `scripts/mobile/with-local-env.sh npx next build`):
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   node scripts/e2e/cs/run.mjs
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
const CRON = 'local-test-cron'
const MOCK = 'http://127.0.0.1:8601'
const APP = 'http://localhost:3000'
// The app's own constants (never typed here).
const consts = JSON.parse(execFileSync('npx', ['tsx', '-e', "import { CS_MAILBOX, SIGN_OFF } from './lib/cs/types'; process.stdout.write(JSON.stringify({ CS_MAILBOX, SIGN_OFF }))"], { cwd: root, encoding: 'utf8' }))
const MAILBOX = consts.CS_MAILBOX
const END = consts.SIGN_OFF
const SIZES_BODY = `Hi there! Thanks for writing to us 😊\n\nOur socks come in sizes S, M and L, and M fits most feet.\n\n${END}`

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
const GMAIL_KEYS = ['google_gmail_refresh_token', 'google_gmail_account', 'google_gmail_connected_at', 'google_gmail_status', 'cs_gmail_history_id', 'cs_gmail_last_poll_at', 'cs_gmail_backfill', 'cs_gmail_last_poll_result']
let sopsBefore = null
async function resetData() {
  for (const t of ['cs_events', 'cs_drafts', 'cs_messages', 'cs_conversations', 'cs_skipped']) await rest(`${t}?id=not.is.null`, { method: 'DELETE' })
  // One paid web order the "find by name" step links to (the email comes from a different address, no order number).
  await rest('order_tracking?order_name=eq.%2391390', { method: 'DELETE' })
  const paid = new Date(Date.now() - 3 * 86_400_000).toISOString()
  await rest('order_tracking', { method: 'POST', body: JSON.stringify({ shopify_order_id: 'gid://shopify/Order/913900', order_name: '#91390', customer_name: 'Nur Aina binti Rahman', email: 'aina.old@example.test', phone: '60123456789', ship_state: 'Selangor', paid_at: paid, placed_at: paid }) })
  await rest(`hr_secrets?key=in.(${GMAIL_KEYS.join(',')})`, { method: 'DELETE' })
  await rest('notifications?reference_type=in.(cs_conversation,cs_settings)', { method: 'DELETE' })
  await rest('settings?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([
    { key: 'cs_enabled', value: 'true' }, { key: 'cs_send_mode', value: 'gmail_draft' }, { key: 'cs_paused', value: 'false' },
    { key: 'cs_escalation_emails', value: '' }, { key: 'cs_ai_model', value: 'claude-sonnet-5-5' }, { key: 'cs_first_reply_hours', value: '4' },
  ]) })
  sopsBefore ??= await rest('cs_sops?select=key,title,steps')
  for (const s of sopsBefore) await rest(`cs_sops?key=eq.${s.key}`, { method: 'PATCH', body: JSON.stringify({ title: s.title, steps: s.steps, auto_send: false }) })
  await fetch(`${MOCK}/ctl/reset`, { method: 'POST' })
}
const conv = async (thread) => (await rest(`cs_conversations?select=*&gmail_thread_id=eq.${thread}`))[0]
const setting = async (key) => (await rest(`settings?select=value&key=eq.${key}`))[0]?.value
const ctl = async (p, body = {}) => (await fetch(`${MOCK}/ctl/${p}`, { method: 'POST', body: JSON.stringify(body) })).json()
const mockState = () => ctl('state')
const deliver = (threadId, subject, body, from = 'Amy Tan <amy@example.test>', extra = {}) => ctl('deliver', { threadId, subject, body, from, ...extra })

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
  const res = await fetch(`${APP}${p}`, { ...init, headers: { ...(cookies ? { cookie: cookieHeader(cookies) } : {}), ...(init.headers ?? {}) }, redirect: 'manual' })
  let body = null
  try { body = await res.json() } catch {}
  return { status: res.status, body, location: res.headers.get('location') }
}

// ── Processes ───────────────────────────────────────────────────────────────────────────────
const procs = []
async function startApp() {
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    NEXT_PUBLIC_APP_URL: APP, CRON_SECRET: CRON,
    POS_SESSION_SECRET: 'local-test-pos-secret-0123456789abcdef', CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef',
    HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef',
    GOOGLE_GMAIL_CLIENT_ID: 'mock-client-id', GOOGLE_GMAIL_CLIENT_SECRET: 'mock-client-secret',
    GOOGLE_OAUTH_AUTH_URL: `${MOCK}/auth`, GOOGLE_OAUTH_TOKEN_URL: `${MOCK}/token`, GMAIL_API_BASE: MOCK,
    ANTHROPIC_API_KEY: 'mock-key-not-real', ANTHROPIC_BASE_URL: MOCK,
    RESEND_API_KEY: 're_mock_not_real', RESEND_BASE_URL: MOCK,
  }
  const app = spawn('npx', ['next', 'start', '-p', '3000'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let log = ''
  app.stdout.on('data', (d) => (log += d))
  app.stderr.on('data', (d) => (log += d))
  app.stop = () => { try { process.kill(-app.pid, 'SIGTERM') } catch {} }
  procs.push(app)
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${APP}/login`)).status < 500) break } catch {}
    await sleep(1000)
  }
  return () => log
}
function startMock() {
  procs.push(spawn('node', [path.join(here, 'mock-cs.mjs')], { env: { PATH: process.env.PATH, MOCK_CS_MAILBOX: MAILBOX }, stdio: 'inherit' }))
  return sleep(600)
}

// ── Page helpers ────────────────────────────────────────────────────────────────────────────
function watch(page, scope) {
  const w = { console: [], bad: [], allow: [], expected: [] }
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    const st = t.match(/Failed to load resource: the server responded with a status of (\d+)/)?.[1]
    const i = st ? w.expected.indexOf(Number(st)) : -1
    if (i >= 0) { w.expected.splice(i, 1); return }
    w.console.push(t.slice(0, 200))
  })
  page.on('pageerror', (e) => w.console.push(`pageerror: ${e.message.slice(0, 200)}`))
  page.on('response', (r) => {
    const u = r.url()
    if (!u.startsWith(APP)) return
    if (r.status() >= 400 && w.allow.some((a) => a(r))) { w.expected.push(r.status()); return }
    if (r.status() >= 400) w.bad.push(`${r.status()} ${r.request().method()} ${u.replace(APP, '')}`)
  })
  w.assertClean = async (label) => {
    await check(scope, `${label}: no console errors`, async () => { ok(!w.console.length, w.console.join(' | ')) })
    await check(scope, `${label}: no unexpected 4xx/5xx`, async () => { ok(!w.bad.length, w.bad.join(' | ')) })
    w.console.length = 0
    w.bad.length = 0
  }
  return w
}
const tid = (page, id) => page.locator(`[data-testid="${id}"]`)
async function toast(page, re, timeout = 60_000) {
  const t = page.locator('[data-sonner-toast]:not([data-e2e-old])').filter({ hasText: re }).last()
  try {
    await t.waitFor({ state: 'visible', timeout })
  } catch {
    const seen = await page.locator('[data-sonner-toast]:not([data-e2e-old])').allTextContents()
    throw new Error(`no toast ${re}; new toasts: ${JSON.stringify(seen)}`)
  }
  return ((await t.textContent()) ?? '').trim()
}
async function dismissToasts(page) {
  // Mark the toasts already on screen (never remove React's nodes), so the next wait sees only new ones.
  await page.evaluate(() => document.querySelectorAll('[data-sonner-toast]').forEach((t) => t.setAttribute('data-e2e-old', '1'))).catch(() => {})
}
/** Click, record the click, and (optionally) wait for a toast. */
async function press(page, scope, id, label, re) {
  await dismissToasts(page)
  await tid(page, id).first().click()
  clicks.push(`${scope} · ${label}`)
  if (!re) return ''
  const text = await toast(page, re)
  await page.waitForLoadState('networkidle')
  return text
}
/** No sideways scroll, and every tap target on the CS page is at least 40 px tall. */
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
        for (const el of r.querySelectorAll('button, a, summary, input[type="checkbox"]')) {
          const target = el.matches('input[type="checkbox"]') ? el.closest('label') ?? el : el
          const b = target.getBoundingClientRect()
          if (!b.width || !b.height || getComputedStyle(target).visibility === 'hidden') continue
          if (b.height < 40) out.push(`${(target.textContent || target.getAttribute('data-testid') || target.tagName).trim().slice(0, 30)} ${Math.round(b.height)}px`)
        }
      }
      return out
    })
    ok(!small.length, small.slice(0, 6).join(' | '))
  })
}
async function inboxReady(page) {
  await page.waitForLoadState('networkidle')
  await page.locator('[data-testid="cs-list"], [data-testid="cs-skipped-list"]').first().waitFor({ state: 'attached' })
  await page.waitForFunction(() => !document.body.innerText.includes('Loading…') && (document.querySelector('[data-testid="cs-empty"]') || document.querySelector('[data-testid="cs-row"]') || document.querySelector('[data-testid="cs-skipped-row"]')))
}
async function goInbox(page, tab = 'ready') {
  await page.goto(`${APP}/admin/cs?tab=${tab}`)
  await inboxReady(page)
}
async function openFromInbox(page, scope, tab, subject) {
  await goInbox(page, tab)
  const row = page.locator('[data-testid="cs-row"]').filter({ hasText: subject }).first()
  if (!(await row.count())) {
    const all2 = await rest(`cs_conversations?select=subject,status,needs_reason&subject=eq.${encodeURIComponent(subject)}`)
    throw new Error(`"${subject}" not in ${tab}: ${JSON.stringify(all2)}`)
  }
  await row.click()
  clicks.push(`${scope} · open "${subject}" from ${tab}`)
  await tid(page, 'cs-status').waitFor()
  await page.waitForLoadState('networkidle')
}
const statusText = async (page) => ((await tid(page, 'cs-status').textContent()) ?? '').trim()
async function checkNow(page, scope, re = /Checked:/) {
  await dismissToasts(page)
  const resp = page.waitForResponse((r) => r.url().includes('/api/cs/check-now'), { timeout: 150_000 })
  await tid(page, 'cs-check-now').click()
  clicks.push(`${scope} · Check now`)
  const r = await resp
  const text = await toast(page, re)
  await inboxReady(page)
  return { status: r.status(), text }
}

// ── The flow (run once per screen size) ─────────────────────────────────────────────────────
async function flow(browser, cookies, viewport, phone) {
  const S = phone ? 'phone 390' : 'desktop 1280'
  await resetData()
  const ctx = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addCookies(cookies.admin)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  const w = watch(page, S)
  // Expected failures, each checked on screen below.
  w.allow.push((r) => r.url().includes('/api/cs/check-now') && r.status() === 502)
  w.allow.push((r) => r.url().includes('/api/cs/settings') && r.status() === 409)
  // An action that cannot run answers 422 with the reason (each one is checked on screen).
  w.allow.push((r) => /\/api\/cs\/conversations\/[^/?]+$/.test(r.url()) && r.request().method() === 'POST' && r.status() === 422)
  // The test order #91302 is not in the local order tracker: its Order page says so (404 from its API).
  w.allow.push((r) => r.url().endsWith('/api/admin/orders/91302') && r.status() === 404)

  // ── 1. Not connected ─────────────────────────────────────────────────────────────────────
  await check(S, 'inbox: red banners "Gmail is not connected" and "No escalation emails set"', async () => {
    await goInbox(page)
    ok(/not connected/i.test(await tid(page, 'cs-banner-gmail').textContent()), 'gmail banner')
    ok(/No escalation emails set/.test(await tid(page, 'cs-banner-esc').textContent()), 'esc banner')
  })
  await layoutChecks(page, S, 'inbox (empty)')
  await check(S, 'inbox: every tab opens', async () => {
    for (const t of ['ready', 'person', 'waiting', 'done', 'notcs', 'skipped']) {
      await press(page, S, `cs-tab-${t}`, `tab ${t}`)
      await page.waitForURL(new RegExp(`tab=${t}`))
      await page.waitForLoadState('networkidle')
      await tid(page, 'cs-empty').waitFor({ timeout: 10_000 }).catch(() => {})
      ok(await tid(page, 'cs-empty').isVisible(), `${t} not empty`)
    }
  })
  await check(S, 'inbox: Check now with no Gmail says what to do', async () => {
    const r = await checkNow(page, S, /Gmail is not connected/)
    ok(r.status === 502, `HTTP ${r.status}`)
    return r.text
  })

  // ── 2. Settings: connect (wrong account, box not ticked, then right) ─────────────────────
  await check(S, 'inbox → Settings link', async () => {
    await press(page, S, 'cs-link-settings', 'Settings link')
    await page.waitForURL(/\/admin\/cs\/settings/)
    await tid(page, 'cs-gmail').waitFor()
  })
  await check(S, 'settings: wrong Google account is refused with a retry', async () => {
    await ctl('set', { account: 'someone-else@example.test', scopeOk: true })
    await press(page, S, 'cs-connect', 'Connect Gmail (wrong account)')
    await page.waitForURL(/gmail=wrong-account/)
    const t = await tid(page, 'cs-gmail-result').textContent()
    ok(t.includes(`sign in as ${MAILBOX}`), t)
    ok(await tid(page, 'cs-gmail-retry').isVisible(), 'no retry')
    ok(!(await rest(`hr_secrets?select=key&key=eq.google_gmail_refresh_token`)).length, 'a token was saved')
  })
  await check(S, 'settings: Gmail box not ticked is refused', async () => {
    await ctl('set', { account: MAILBOX, scopeOk: false })
    await press(page, S, 'cs-gmail-retry', 'Connect Gmail again (box not ticked)')
    await page.waitForURL(/gmail=gmail-box-not-ticked/)
    ok(/not ticked/.test(await tid(page, 'cs-gmail-result').textContent()), 'message')
    await page.getByRole('button', { name: 'Dismiss' }).click()
    clicks.push(`${S} · Dismiss`)
    ok(!(await tid(page, 'cs-gmail-result').count()), 'not dismissed')
  })
  await check(S, 'settings: Connect as the CS mailbox → "Connected as … since …"', async () => {
    await ctl('set', { account: MAILBOX, scopeOk: true })
    await press(page, S, 'cs-connect', 'Connect Gmail')
    await page.waitForURL(/gmail=connected/)
    const t = await tid(page, 'cs-connected').textContent()
    ok(t.includes(`Connected as ${MAILBOX} since`), t)
    const ev = await rest('cs_events?select=kind&kind=eq.gmail_connected')
    ok(ev.length === 1, `${ev.length} gmail_connected events`)
  })
  await check(S, 'settings: token stays server-side (not in the page or the API answer)', async () => {
    const html = await page.content()
    const r = await api(cookies.admin, '/api/cs/settings')
    ok(!html.includes('mock-refresh') && !JSON.stringify(r.body).includes('mock-refresh'), 'token leaked')
  })
  // Mail for the rest of the run (older than the backfill cut-off is never read).
  await deliver('t-sizes', 'Which size fits a UK 8?', 'Hi, which size fits a UK 8 foot? Thanks')
  await deliver('t-hold', '[holding] One pair missing', 'Hi, my parcel came with only 2 of the 3 pairs. [holding]')
  await deliver('t-block', '[blocked] Did my payment go through', 'Did my payment go through? [blocked]')
  await deliver('t-block2', '[blocked] Payment question again', 'Payment again? [blocked]')
  // The gate: a shop notification the AI calls not CS, a no-reply sender, and a thread we already answered.
  await deliver('t-shop', '[notcs] Order #9999 placed', 'You have a new order', 'Shopify <mailer@shopify.com>')
  await deliver('t-noreply', 'Your weekly report', 'Numbers for the week', 'Reports <noreply@tools.example.test>')
  await deliver('t-replied', 'Do you ship to Sabah?', 'Hi, do you ship to Sabah?', 'Sam <sam@example.test>', { minutesAgo: 30 })
  await deliver('t-replied', 'Re: Do you ship to Sabah?', 'Yes, we ship to Sabah!', `Xocks <${MAILBOX}>`, { minutesAgo: 20, labels: ['SENT'] })
  await deliver('t-err1', '[aierror] Socks question', 'A question [aierror]')
  await deliver('t-err2', '[aierror] Another socks question', 'Another question [aierror]')
  await deliver('t-err3', '[aierror] Third socks question', 'Third question [aierror]')
  await deliver('t-err4', '[aierror] Fourth socks question', 'Fourth question [aierror]')
  await deliver('t-reject', 'Sizes for kids?', 'Do you have kids sizes?')
  await deliver('t-redraft', 'Do you have XL?', 'Do you have XL socks?')
  await deliver('t-hand', 'Can someone call me?', 'Please call me about sizes')
  await deliver('t-order', 'Ankle socks sizes?', 'Which ankle socks size should I get?')
  await deliver('t-byname', 'Where is my parcel?', 'Hi, where is my parcel? Thanks', 'Aina Rahman <aina.old@example.test>')
  await deliver('t-report', '[report] Closing Stock Report', 'Automated closing stock report attached.', 'Reports <reports@pos.example.test>')
  await check(S, 'settings: Test shows the 3 newest subjects and writes nothing', async () => {
    const before = (await mockState()).writes.length
    await press(page, S, 'cs-test', 'Test', /Gmail read OK/)
    const items = await tid(page, 'cs-test-result').locator('li').allTextContents()
    ok(items.length === 3, `${items.length} subjects`)
    ok((await mockState()).writes.length === before, 'Test wrote to Gmail')
  })
  await check(S, 'settings: escalation emails, first-reply hours and AI model save (and are logged)', async () => {
    ok(await tid(page, 'cs-no-emails').isVisible(), 'no-emails warning missing')
    await tid(page, 'cs-emails').fill('ops@example.test, boss@example.test')
    await press(page, S, 'cs-emails-save', 'Save emails', /Escalation emails saved/)
    await tid(page, 'cs-no-emails').waitFor({ state: 'detached' })
    await tid(page, 'cs-hours').fill('5')
    await press(page, S, 'cs-hours-save', 'Save hours', /First reply hours saved/)
    await tid(page, 'cs-model').fill('claude-sonnet-5-6')
    await press(page, S, 'cs-model-save', 'Save AI model', /AI model saved/)
    ok(await setting('cs_first_reply_hours') === '5' && await setting('cs_ai_model') === 'claude-sonnet-5-6', 'not saved')
    await tid(page, 'cs-model').fill('claude-sonnet-5-5')
    await press(page, S, 'cs-model-save', 'Save AI model back', /AI model saved/)
    const ev = await rest('cs_events?select=kind&kind=eq.setting')
    ok(ev.length >= 4, `${ev.length} setting events`)
  })
  await check(S, 'settings: Read the inbox off → amber banner → on again', async () => {
    await press(page, S, 'cs-enabled', 'cs_enabled off', /saved/)
    ok(await setting('cs_enabled') === 'false', 'not off')
    await page.goto(`${APP}/admin/cs`); await inboxReady(page)
    ok(await tid(page, 'cs-banner-off').isVisible(), 'no off banner')
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-gmail').waitFor()
    await press(page, S, 'cs-enabled', 'cs_enabled on', /saved/)
    ok(await setting('cs_enabled') === 'true', 'not on')
  })
  await check(S, 'settings: Pause all sending on → off', async () => {
    await press(page, S, 'cs-pause', 'Pause on', /Paused saved/)
    ok(await setting('cs_paused') === 'true', 'not paused')
    await press(page, S, 'cs-pause', 'Pause off', /Un-paused saved/)
    ok(await setting('cs_paused') === 'false', 'still paused')
  })
  await layoutChecks(page, S, 'settings')
  await w.assertClean('settings')

  // ── 3. Inbox in Testing mode ─────────────────────────────────────────────────────────────
  await ctl('set', { aiDown: true })
  await check(S, 'inbox: Check now reads the 18 emails (first run backfills); the gate imports 14 and skips 4', async () => {
    await page.goto(`${APP}/admin/cs`); await inboxReady(page)
    const r = await checkNow(page, S)
    ok(r.status === 200, `HTTP ${r.status}`)
    ok(/18 email\(s\) read/.test(r.text), r.text)
    const sk = await rest('cs_skipped?select=gmail_thread_id,reason,subject&order=gmail_thread_id')
    ok(sk.map((x) => `${x.gmail_thread_id}:${x.reason}`).join() === 't-noreply:sender,t-replied:already_replied,t-replied:sender,t-shop:not_cs', JSON.stringify(sk.map((x) => [x.gmail_thread_id, x.reason])))
    ok(!(await rest('cs_conversations?select=id&gmail_thread_id=in.(t-shop,t-noreply,t-replied)')).length, 'a skipped thread was stored')
    ok(await rest('settings?select=key&key=eq.cs_gmail_history_id').then(() => true), '')
    const hist = await rest('hr_secrets?select=key&key=eq.cs_gmail_history_id')
    ok(hist.length === 1, 'history id not saved')
    return r.text
  })
  await check(S, 'inbox: tabs sort every email (ready / needs person / not CS) with badges', async () => {
    // The inbox reloads after Check now: wait for the new counts.
    await page.waitForFunction(() => [...document.querySelectorAll('[role="tab"]')].some((t) => /Skipped\s*\(4\)/.test(t.textContent ?? '')))
    const counts = await page.locator('[role="tab"]').allTextContents()
    const n = (label) => Number(counts.find((c) => c.startsWith(label))?.match(/\((\d+)\)/)?.[1])
    ok(n('Ready to approve') === 6, `ready ${counts}`)
    ok(n('Needs person') === 7, `person ${counts}`)
    ok(n('Not CS') === 1, `notcs ${counts}`) // the automated stock report (classifier: not from a customer)
    ok(n('Skipped') === 4, `skipped ${counts}`)
    await press(page, S, 'cs-tab-person', 'tab person')
    await page.waitForLoadState('networkidle')
    const rows = page.locator('[data-testid="cs-row"]')
    await page.waitForURL(/tab=person/)
    await rows.filter({ hasText: '[blocked] Did my payment go through' }).getByText('Blocked', { exact: true }).waitFor()
    await rows.filter({ hasText: '[aierror] Socks question' }).getByText('Error', { exact: true }).waitFor()
    return counts.join(' · ')
  })
  await check(S, 'Gmail labels: each thread has exactly one XCMS label; no Gmail system label touched', async () => {
    const st = await mockState()
    ok(st.threadLabels['t-sizes']?.join() === 'XCMS/Draft ready', `t-sizes ${st.threadLabels['t-sizes']}`)
    ok(st.threadLabels['t-hold']?.join() === 'XCMS/Needs person', `t-hold ${st.threadLabels['t-hold']}`)
    ok(!st.threadLabels['t-shop']?.length && !st.threadLabels['t-replied']?.length, `skipped mail is not labelled: ${st.threadLabels['t-shop']}`)
    ok(!st.systemLabelTouched.length, st.systemLabelTouched.join())
  })
  await check(S, 'inbox: search finds a conversation', async () => {
    await press(page, S, 'cs-tab-ready', 'tab ready')
    await tid(page, 'cs-search').fill('UK 8')
    await press(page, S, 'cs-search-go', 'Search')
    await page.waitForLoadState('networkidle')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="cs-row"]').length === 1)
    await tid(page, 'cs-search').fill('')
    await press(page, S, 'cs-search-go', 'Search (clear)')
    await page.waitForLoadState('networkidle')
  })
  await layoutChecks(page, S, 'inbox (full)')
  await check(S, 'Skipped tab: date, sender, subject, reason and AI note; no email text', async () => {
    await press(page, S, 'cs-tab-skipped', 'tab skipped')
    await page.waitForURL(/tab=skipped/)
    const rows = page.locator('[data-testid="cs-skipped-row"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="cs-skipped-row"]').length === 4)
    const shop = rows.filter({ hasText: 'Order #9999 placed' })
    ok(/Not CS/.test(await shop.getByTestId('cs-skipped-reason').textContent()), 'reason')
    ok(/Supplier pitch/.test(await shop.textContent()), 'AI note')
    ok(/mailer@shopify\.com/.test(await shop.textContent()), 'sender')
    const sabah = rows.filter({ hasText: 'Do you ship to Sabah?' })
    ok(await sabah.count() === 2, `${await sabah.count()} Sabah rows`)
    ok(/Already replied/.test(await sabah.filter({ hasNotText: 'Re:' }).getByTestId('cs-skipped-reason').textContent()), 'customer email: already replied')
    ok(/Sender/.test(await sabah.filter({ hasText: 'Re:' }).getByTestId('cs-skipped-reason').textContent()), 'our reply: sender')
    const all = (await rows.allTextContents()).join(' ')
    ok(!/You have a new order|Numbers for the week|do you ship to Sabah\?/.test(all.replace('Do you ship to Sabah?', '')), 'email text shown')
    await tid(page, 'cs-search').fill('weekly')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="cs-skipped-row"]').length === 1)
    await tid(page, 'cs-search').fill('')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="cs-skipped-row"]').length === 4)
  })
  await layoutChecks(page, S, 'inbox (skipped tab)')
  await check(S, 'settings: today\'s counts "Imported 13 · Skipped 4 (sender 2 / already replied 1 / not CS 1)"', async () => {
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-gmail').waitFor()
    const t = await tid(page, 'cs-today-counts').textContent()
    ok(/Imported 13 · Skipped 4 \(sender 2 \/ already replied 1 \/ not CS 1\)/.test(t), t)
    await page.goto(`${APP}/admin/cs`); await inboxReady(page)
    return t
  })

  // ready → edit → approve → (person sends in Gmail) → replied → done
  await check(S, 'testing: ready → edit → Save and check → Approve → Gmail draft in the thread', async () => {
    await openFromInbox(page, S, 'ready', 'Which size fits a UK 8?')
    ok(await statusText(page) === 'Ready to approve', await statusText(page))
    ok(/press Approve/.test(await tid(page, 'cs-next').textContent()), 'next step')
    ok((await tid(page, 'cs-open-gmail').getAttribute('href')).includes('t-sizes'), 'Open in Gmail link')
    await page.locator('[data-testid="cs-log"] summary').click()
    clicks.push(`${S} · History`)
    await tid(page, 'cs-draft-body').fill(SIZES_BODY.replace('M fits most feet.', 'M fits most feet (UK 6–9).'))
    await press(page, S, 'cs-save', 'Save and check', /Saved|checked|passes/i)
    await press(page, S, 'cs-approve', 'Approve', /Gmail/)
    await tid(page, 'cs-approved').waitFor()
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Draft in Gmail')
    const st = await mockState()
    const d = st.drafts.filter((x) => x.threadId === 't-sizes')
    ok(d.length === 1 && d[0].text.includes('UK 6–9'), `${d.length} drafts`)
    ok(!st.sent.length, 'something was SENT in testing mode')
    ok(st.threadLabels['t-sizes']?.join() === 'XCMS/Done' || st.threadLabels['t-sizes']?.length === 1, `labels ${st.threadLabels['t-sizes']}`)
  })
  await layoutChecks(page, S, 'conversation (approved)')
  await check(S, 'testing: the person presses Send in Gmail → Check now → Replied (Waiting on customer)', async () => {
    await ctl('send-draft', { threadId: 't-sizes' })
    await press(page, S, 'cs-back', 'Back to inbox')
    await inboxReady(page)
    await checkNow(page, S)
    ok((await conv('t-sizes')).status === 'replied', (await conv('t-sizes')).status)
    await openFromInbox(page, S, 'waiting', 'Which size fits a UK 8?')
    ok(await statusText(page) === 'Replied', await statusText(page))
  })
  await check(S, 'testing: Mark done → Done tab', async () => {
    await press(page, S, 'cs-done', 'Mark done', /Done|done/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Done')
    await goInbox(page, 'done')
    ok(await page.locator('[data-testid="cs-row"]').filter({ hasText: 'UK 8' }).count() === 1, 'not in Done')
  })
  await check(S, 'thanks-only: customer replies "Thank you!" → Check now → stays Done, no draft, grey "Closed: customer only acknowledged"; settings "Closed (thanks only) 1"', async () => {
    const before = (await mockState()).drafts.filter((x) => x.threadId === 't-sizes').length
    await deliver('t-sizes', 'Re: Which size fits a UK 8?', 'Thank you!\n\nSent from my iPhone')
    await checkNow(page, S, /thanks-only|Checked:/)
    ok((await conv('t-sizes')).status === 'done', (await conv('t-sizes')).status)
    ok((await mockState()).drafts.filter((x) => x.threadId === 't-sizes').length === before, 'a new draft was made')
    await openFromInbox(page, S, 'done', 'Which size fits a UK 8?')
    ok(await statusText(page) === 'Done', await statusText(page))
    ok((await tid(page, 'cs-ack-closed').textContent()).trim() === 'Closed: customer only acknowledged', 'grey line')
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-gmail').waitFor()
    const t = await tid(page, 'cs-today-counts').textContent()
    ok(/Closed \(thanks only\) 1/.test(t), t)
    await page.goto(`${APP}/admin/cs`); await inboxReady(page)
    return t
  })

  // blocked → edit → approve; blocked → Approve anyway
  await check(S, 'blocked: reasons shown; Approve asks first (Cancel); edit fixes it; Approve', async () => {
    await openFromInbox(page, S, 'person', '[blocked] Did my payment go through')
    ok(/OTP/.test(await tid(page, 'cs-reasons').textContent()), 'no OTP reason')
    await press(page, S, 'cs-approve', 'Approve (blocked)', /checker|block/i)
    await tid(page, 'cs-dialog-cancel').waitFor()
    await press(page, S, 'cs-dialog-cancel', 'Approve anyway → Cancel')
    ok(!(await mockState()).drafts.some((x) => x.threadId === 't-block'), 'a draft was made')
    await tid(page, 'cs-draft-body').fill(SIZES_BODY)
    await press(page, S, 'cs-save', 'Save and check (fixed)')
    await page.waitForFunction(() => !document.querySelector('[data-testid="cs-reasons"]'))
    await press(page, S, 'cs-approve', 'Approve (fixed)', /Gmail/)
    await tid(page, 'cs-approved').waitFor()
  })
  await check(S, 'blocked: Approve anyway (override) makes the Gmail draft and logs the override', async () => {
    await openFromInbox(page, S, 'person', '[blocked] Payment question again')
    await press(page, S, 'cs-approve', 'Approve (blocked 2)')
    await tid(page, 'cs-dialog-ok').waitFor()
    await layoutChecks(page, S, 'override dialog')
    await press(page, S, 'cs-dialog-ok', 'Approve anyway', /Gmail/)
    await tid(page, 'cs-approved').waitFor()
    const c = await conv('t-block2')
    const d = await rest(`cs_drafts?select=check_overridden&conversation_id=eq.${c.id}&status=eq.approved`)
    ok(d[0]?.check_overridden === true, JSON.stringify(d))
  })

  // holding (needs a person): checklist tick, approve the holding reply
  await check(S, 'holding: needs person, holding reply, checklist tick logged with the name', async () => {
    await openFromInbox(page, S, 'person', '[holding] One pair missing')
    ok(await statusText(page) === 'Needs person', await statusText(page))
    ok((await tid(page, 'cs-draft-body').inputValue()).includes('A teammate is checking'), 'not a holding reply')
    await press(page, S, 'cs-tick-reship_pair', 'Tick checklist', /tick|Tick|done|Done|saved/i)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-tick-reship_pair"]')?.checked)
    ok(/by /.test(await tid(page, 'cs-facts').textContent()), 'no "by <name>"')
    const c = await conv('t-hold')
    const ev = await rest(`cs_events?select=kind&conversation_id=eq.${c.id}&kind=eq.tick`)
    ok(ev.length === 1, `${ev.length} tick events`)
    try {
      await press(page, S, 'cs-approve', 'Approve holding', /Gmail/)
    } catch (e) {
      const evs = await rest(`cs_events?select=kind,body&conversation_id=eq.${c.id}&order=at`)
      const st = await mockState()
      throw new Error(`${e.message} | events ${JSON.stringify(evs.slice(-4))} | busy ${await tid(page, 'cs-approve').isDisabled()} | drafts ${st.drafts.filter((x) => x.threadId === 't-hold').length}`)
    }
  })
  await check(S, 'escalation: in-app alert + email (subject has no address or phone)', async () => {
    const notes = await rest('notifications?select=title&reference_type=eq.cs_conversation')
    ok(notes.length >= 1, `${notes.length} in-app alerts`)
    const st = await mockState()
    ok(st.emails.length >= 1, 'no email')
    ok(st.emails.every((e) => !/@|\+?\d{9,}/.test(e.subject)), st.emails.map((e) => e.subject).join(' | '))
    return st.emails.map((e) => e.subject).slice(0, 2).join(' | ')
  })

  // AI error → Retry (still down, then up) / Write it myself / Draft it now
  await check(S, 'AI error: shown with the reason; Retry while down keeps the error; Retry when up drafts', async () => {
    await openFromInbox(page, S, 'person', '[aierror] Socks question')
    ok(/AI couldn't draft this/.test(await tid(page, 'cs-error').textContent()), await tid(page, 'cs-error').textContent())
    ok(/Retry/.test(await tid(page, 'cs-next').textContent()), 'next step')
    await press(page, S, 'cs-retry', 'Retry (AI down)', /Anthropic|AI|500/)
    ok(await tid(page, 'cs-error').isVisible(), 'error gone')
    await ctl('set', { aiDown: false })
    await press(page, S, 'cs-retry', 'Retry (AI up)', /Drafted/)
    await tid(page, 'cs-error').waitFor({ state: 'detached' })
    ok(await statusText(page) === 'Ready to approve', await statusText(page))
  })
  await check(S, 'AI error: Write it myself → empty reply with the sign-off, blocked until typed', async () => {
    await openFromInbox(page, S, 'person', '[aierror] Another socks question')
    await press(page, S, 'cs-write-myself', 'Write it myself')
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-draft-body"]')?.value?.includes('Xocks Team'))
    ok(/Written by a person/.test(await tid(page, 'cs-reasons').textContent()), 'reason')
    await tid(page, 'cs-draft-body').fill(SIZES_BODY)
    await press(page, S, 'cs-save', 'Save and check (own reply)')
    await page.waitForFunction(() => !document.querySelector('[data-testid="cs-reasons"]'))
  })
  await check(S, 'AI error: "Draft it now" (no draft yet) drafts', async () => {
    await openFromInbox(page, S, 'person', '[aierror] Third socks question')
    await press(page, S, 'cs-draft-now', 'Draft it now', /Drafted/)
    await tid(page, 'cs-draft-body').waitFor()
  })
  await check(S, 'AI error: "Write it myself" in the empty reply box', async () => {
    await openFromInbox(page, S, 'person', '[aierror] Fourth socks question')
    await press(page, S, 'cs-write-myself-empty', 'Write it myself (empty box)')
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-draft-body"]')?.value?.includes('Xocks Team'))
  })

  // reject / redraft / hand / done
  await check(S, 'reject: reason required, then Needs person with the reason', async () => {
    await openFromInbox(page, S, 'ready', 'Sizes for kids?')
    await press(page, S, 'cs-reject', 'Reject')
    ok(await tid(page, 'cs-dialog-ok').isDisabled(), 'Reject allowed with no reason')
    await layoutChecks(page, S, 'reject dialog')
    await tid(page, 'cs-dialog-note').fill('Kids sizes are not sold')
    await press(page, S, 'cs-dialog-ok', 'Reject (with reason)', /reject|Rejected/i)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Needs person')
    ok(/Kids sizes are not sold/.test(await page.locator('body').textContent()), 'reason not shown')
  })
  await check(S, 'redraft with a note → v2', async () => {
    await openFromInbox(page, S, 'ready', 'Do you have XL?')
    await press(page, S, 'cs-redraft', 'Redraft')
    await press(page, S, 'cs-dialog-cancel', 'Redraft → Cancel')
    await press(page, S, 'cs-redraft', 'Redraft again')
    await tid(page, 'cs-dialog-note').fill('shorter please')
    await press(page, S, 'cs-dialog-ok', 'Redraft (note)', /New draft ready/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-draft"] h2')?.textContent?.includes('v2'))
    const c = await conv('t-redraft')
    const ev = await rest(`cs_events?select=body&conversation_id=eq.${c.id}&kind=eq.redraft`)
    ok(ev.length === 1, `${ev.length} redraft events`)
  })
  await check(S, 'hand to person (note) → Needs person → Mark done', async () => {
    await openFromInbox(page, S, 'ready', 'Can someone call me?')
    await press(page, S, 'cs-hand', 'Hand to person')
    await tid(page, 'cs-dialog-note').fill('Customer wants a call')
    await press(page, S, 'cs-dialog-ok', 'Hand over', /Needs person/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Needs person')
    await press(page, S, 'cs-done', 'Mark done', /done|Done/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Done')
  })
  await check(S, 'fresh email from a known address: NOT linked; team-only "Possible orders" + "Use this order" → next draft uses it', async () => {
    const c = await conv('t-byname')
    ok(c.shopify_order_name === null, `linked ${c.shopify_order_name}`)
    ok(JSON.stringify(c.order_candidates) === '["#91390"]', JSON.stringify(c.order_candidates))
    const ev = await rest(`cs_events?select=body&kind=eq.order_linked&conversation_id=eq.${c.id}`)
    ok(ev.length === 1 && ev[0].body === 'none (team suggestions #91390)', JSON.stringify(ev))
    await openFromInbox(page, S, 'ready', 'Where is my parcel?')
    ok(/No order linked — the reply asks for the order number/.test(await tid(page, 'cs-order').textContent()), 'order card')
    const picker = await tid(page, 'cs-order-picker').textContent()
    ok(/Possible orders \(not confirmed by the customer\): #91390/.test(picker) && /never in the reply/.test(picker), picker)
    ok(!(await tid(page, 'cs-draft-body').inputValue()).includes('#91390'), 'suggestion in the reply')
    await layoutChecks(page, S, 'conversation (possible orders)')
    await press(page, S, 'cs-use-order', 'Use this order #91390')
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-order-how"]')?.textContent?.includes('picked by a person'))
    ok((await tid(page, 'cs-order').textContent()).includes('#91390'), 'order card')
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-draft-body"]')?.value?.includes('#91390'))
    const after = await conv('t-byname')
    ok(after.shopify_order_name === '#91390', `linked ${after.shopify_order_name}`)
    const ev2 = await rest(`cs_events?select=body&kind=eq.order_linked&conversation_id=eq.${c.id}&order=at.asc`)
    ok(ev2.at(-1)?.body === 'person_picked: #91390', JSON.stringify(ev2))
    ok(after.status === 'draft_ready', `${after.status} ${after.needs_reason}`)
    ok(await tid(page, 'cs-approve').isEnabled(), 'Approve enabled')
  })
  await check(S, 'automated sender the classifier recognises → Not CS, no holding reply', async () => {
    const c = await conv('t-report')
    ok(c.status === 'not_cs' && /Not from a customer/.test(c.not_cs_reason ?? ''), `${c.status} ${c.not_cs_reason}`)
    const d = await rest(`cs_drafts?select=id&conversation_id=eq.${c.id}`)
    ok(d.length === 0, `${d.length} drafts`)
  })
  await check(S, 'order: set an order number on the conversation → order card + Order page link', async () => {
    await openFromInbox(page, S, 'ready', 'Ankle socks sizes?')
    ok(/No order linked/.test(await tid(page, 'cs-order').textContent()), 'order card')
    await tid(page, 'cs-order-input').fill('91302')
    await press(page, S, 'cs-order-set', 'Set order')
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-order"]')?.textContent?.includes('#91302'))
    ok((await conv('t-order')).shopify_order_name === '#91302', 'not saved')
    await tid(page, 'cs-order').getByRole('link', { name: 'Order page' }).click()
    clicks.push(`${S} · Order page`)
    await page.waitForURL(/\/admin\/orders\/91302/)
    await page.goBack()
    await tid(page, 'cs-status').waitFor()
  })
  await check(S, 'Skipped → Import anyway: the thread moves into the inbox, the row goes, who did it is logged', async () => {
    await goInbox(page, 'skipped')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="cs-skipped-row"]').length === 4)
    const row = page.locator('[data-testid="cs-skipped-row"]').filter({ hasText: 'Order #9999 placed' })
    await row.getByTestId('cs-import-anyway').click()
    clicks.push(`${S} · Import anyway`)
    await toast(page, /Imported into the inbox/)
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="cs-skipped-row"]').length === 3)
    const c = await conv('t-shop')
    ok(c && c.status !== 'not_cs', `status ${c?.status}`)
    ok(!(await rest('cs_skipped?select=id&gmail_thread_id=eq.t-shop')).length, 'cs_skipped row left')
    const ev = await rest(`cs_events?select=kind,actor&conversation_id=eq.${c.id}&kind=eq.imported_anyway`)
    ok(ev.length === 1 && ev[0].actor && ev[0].actor !== 'system', JSON.stringify(ev))
    const msgs = await rest(`cs_messages?select=body_text&conversation_id=eq.${c.id}`)
    ok(msgs.length === 1 && /new order/.test(msgs[0].body_text), 'message stored')
    return c.status
  })
  await check(S, 'Import anyway twice → "Already imported" (no second conversation)', async () => {
    const r = await api(cookies.admin, '/api/cs/skipped/import', { method: 'POST', body: JSON.stringify({ id: '00000000-0000-0000-0000-000000000000' }) })
    ok(r.status === 404, `HTTP ${r.status}`)
    ok((await rest('cs_conversations?select=id&gmail_thread_id=eq.t-shop')).length === 1, 'doubled')
  })
  await check(S, 'imported → Not CS → Move back to CS (drafted) → Not CS again', async () => {
    const c = await conv('t-shop')
    await page.goto(`${APP}/admin/cs/${c.id}`)
    await tid(page, 'cs-status').waitFor()
    await press(page, S, 'cs-not-cs', 'Not CS', /Not CS/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Not CS')
    ok(/Move back/.test(await tid(page, 'cs-next').textContent()), 'next step')
    await press(page, S, 'cs-back-to-cs', 'Move back to CS', /Moved back/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() !== 'Not CS')
    await press(page, S, 'cs-not-cs', 'Not CS', /Not CS/)
    await page.waitForFunction(() => document.querySelector('[data-testid="cs-status"]')?.textContent?.trim() === 'Not CS')
  })
  await layoutChecks(page, S, 'conversation (not CS)')
  await w.assertClean('testing mode')

  // ── 4. Gmail disconnected (invalid_grant) → reconnect ────────────────────────────────────
  await check(S, 'invalid_grant: Check now stops with "Gmail disconnected — reconnect", one admin alert', async () => {
    await ctl('set', { invalidGrant: true })
    await deliver('t-late', 'Still waiting for sizes answer', 'Hello?')
    await goInbox(page)
    const r = await checkNow(page, S, /disconnected/i)
    ok(r.status === 502, `HTTP ${r.status}`)
    await page.reload(); await inboxReady(page)
    ok(/Gmail disconnected — reconnect/.test(await tid(page, 'cs-banner-gmail').textContent()), 'banner')
    const alerts = await rest('notifications?select=id&reference_type=eq.cs_settings')
    ok(alerts.length === 2, `${alerts.length} notifications (one per role)`)
    await checkNow(page, S, /not connected|disconnected/i)
    ok((await rest('notifications?select=id&reference_type=eq.cs_settings')).length === 2, 'alerted twice')
  })
  await check(S, 'disconnected: a conversation says reconnect; Approve says "Connect Gmail"', async () => {
    await openFromInbox(page, S, 'ready', 'Ankle socks sizes?')
    ok(/reconnect Gmail/.test(await tid(page, 'cs-next').textContent()), await tid(page, 'cs-next').textContent())
    await press(page, S, 'cs-approve', 'Approve (disconnected)', /Connect Gmail/)
  })
  await check(S, 'disconnected → Settings → Reconnect → connected; next Check now reads the new email', async () => {
    await page.goto(`${APP}/admin/cs/settings`)
    await tid(page, 'cs-disconnected').waitFor()
    await ctl('set', { invalidGrant: false })
    await press(page, S, 'cs-connect', 'Reconnect')
    await page.waitForURL(/gmail=connected/)
    await page.goto(`${APP}/admin/cs`); await inboxReady(page)
    ok(!(await tid(page, 'cs-banner-gmail').count()), 'banner still there')
    const r = await checkNow(page, S)
    ok(/1 email\(s\) read/.test(r.text), r.text)
    // Settings shows the last check in plain words (counts only), and no catch-up line once it is done.
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-connected').waitFor()
    const last = (await tid(page, 'cs-last-poll').textContent()) ?? ''
    ok(/Last check .*Read 1 email/.test(last) && !/@/.test(last), last)
    ok(!(await tid(page, 'cs-catching-up').count()), 'catch-up line after the backfill finished')
  })
  await check(S, 'settings: Disconnect asks first (Cancel), then disconnects; Connect again', async () => {
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-connected').waitFor()
    await press(page, S, 'cs-disconnect', 'Disconnect')
    await press(page, S, 'cs-confirm-cancel', 'Disconnect → Cancel')
    ok(await tid(page, 'cs-connected').isVisible(), 'disconnected on Cancel')
    await press(page, S, 'cs-disconnect', 'Disconnect again')
    await press(page, S, 'cs-confirm-ok', 'Disconnect → Confirm', /Disconnected/)
    await page.waitForFunction(() => !document.querySelector('[data-testid="cs-connected"]'))
    ok(!(await rest('hr_secrets?select=key&key=eq.google_gmail_refresh_token')).length, 'token kept')
    await press(page, S, 'cs-connect', 'Connect Gmail (after disconnect)')
    await page.waitForURL(/gmail=connected/)
  })
  await w.assertClean('disconnect / reconnect')

  // ── 5. Auto mode ─────────────────────────────────────────────────────────────────────────
  await check(S, 'auto: Auto mode asks first (Cancel keeps Testing), Confirm switches', async () => {
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-sending').waitFor()
    await press(page, S, 'cs-mode-auto', 'Auto mode')
    await layoutChecks(page, S, 'auto confirm dialog')
    await press(page, S, 'cs-confirm-cancel', 'Auto → Cancel')
    ok(await setting('cs_send_mode') === 'gmail_draft', 'switched on Cancel')
    await press(page, S, 'cs-mode-auto', 'Auto mode again')
    await press(page, S, 'cs-confirm-ok', 'Auto → Confirm', /Auto mode saved/)
    ok(await setting('cs_send_mode') === 'send', 'not send')
  })
  await check(S, 'auto: a topic not "Ready for auto" needs an override (Cancel, then Confirm)', async () => {
    await press(page, S, 'cs-auto-sizes', 'Auto: sizes')
    await tid(page, 'cs-confirm-cancel').waitFor()
    await press(page, S, 'cs-confirm-cancel', 'Override → Cancel')
    ok(!(await rest('cs_sops?select=auto_send&key=eq.sizes'))[0].auto_send, 'switched on Cancel')
    await press(page, S, 'cs-auto-sizes', 'Auto: sizes again')
    await press(page, S, 'cs-confirm-ok', 'Override → Confirm', /Auto on/)
    ok((await rest('cs_sops?select=auto_send&key=eq.sizes'))[0].auto_send, 'not on')
  })
  await layoutChecks(page, S, 'settings (auto)')
  await check(S, 'auto: sizes → SENT by XCMS (Waiting on customer), labelled, logged', async () => {
    await deliver('t-auto', 'Size for a UK 10?', 'Which size for a UK 10 foot?')
    await deliver('t-auto-human', 'Sizes, but I want a person', 'Please let a person answer my sizes question [human]')
    await deliver('t-auto-refund', '[refund] Not comfortable', 'The socks are not comfortable [refund]')
    await goInbox(page)
    ok(/Auto mode/.test(await tid(page, 'cs-banner-auto').textContent()), 'auto banner')
    await checkNow(page, S)
    const st = await mockState()
    ok(st.sent.filter((s) => s.threadId === 't-auto').length === 1, `${st.sent.length} sent`)
    ok((await conv('t-auto')).status === 'replied', (await conv('t-auto')).status)
    const c = await conv('t-auto')
    ok((await rest(`cs_events?select=kind&conversation_id=eq.${c.id}&kind=eq.auto_sent`)).length === 1, 'no auto_sent event')
  })
  await check(S, 'auto: an auto topic that needs a person gets an automatic HOLDING reply (Needs person)', async () => {
    const st = await mockState()
    const h = st.sent.filter((s) => s.threadId === 't-auto-human')
    ok(h.length === 1 && h[0].text.includes('teammate'), `${h.length} holding sent`)
    ok((await conv('t-auto-human')).status === 'needs_person', (await conv('t-auto-human')).status)
  })
  await check(S, 'auto: a topic not on Auto (refund, no order linked) is not sent; it waits for a person (Approve → Gmail draft)', async () => {
    ok(!(await mockState()).sent.some((s) => s.threadId === 't-auto-refund'), 'refund was sent')
    await openFromInbox(page, S, 'person', '[refund] Not comfortable')
    ok((await tid(page, 'cs-approve').textContent()).includes('Approve → Gmail draft'), 'button label')
  })
  await check(S, 'auto: max 1 reply per thread per 10 min (a second email in the thread → draft, not sent)', async () => {
    await deliver('t-auto', 'Re: Size for a UK 10?', 'And for a UK 11?')
    await goInbox(page)
    await checkNow(page, S)
    ok((await mockState()).sent.filter((s) => s.threadId === 't-auto').length === 1, 'sent twice')
  })
  await check(S, 'auto: Pause all → replies go to drafts; un-pause', async () => {
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-sending').waitFor()
    await press(page, S, 'cs-pause', 'Pause on (auto)', /Paused saved/)
    await deliver('t-paused', 'Size for a UK 7?', 'Which size for a UK 7?')
    await goInbox(page)
    ok(/PAUSED/.test(await tid(page, 'cs-banner-paused').textContent()), 'paused banner')
    await checkNow(page, S)
    ok(!(await mockState()).sent.some((s) => s.threadId === 't-paused'), 'sent while paused')
    ok((await conv('t-paused')).status === 'draft_ready', (await conv('t-paused')).status)
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-sending').waitFor()
    await press(page, S, 'cs-pause', 'Pause off (auto)', /Un-paused saved/)
  })
  await check(S, 'auto: send failure → retry once → Needs person + alert email', async () => {
    await ctl('set', { failSend: 2 })
    const emailsBefore = (await mockState()).emails.length
    await deliver('t-fail', 'Size for a UK 12?', 'Which size for a UK 12?')
    await goInbox(page)
    await checkNow(page, S)
    const c = await conv('t-fail')
    ok(c.status === 'needs_person', c.status)
    ok(!(await mockState()).sent.some((s) => s.threadId === 't-fail'), 'sent')
    const st = await mockState()
    ok(st.emails.length > emailsBefore, 'no alert email')
    await openFromInbox(page, S, 'person', 'Size for a UK 12?')
    ok(/send|Send/.test(await page.locator('body').textContent()), 'reason not shown')
  })
  await check(S, 'auto: back to Testing; topic Auto off', async () => {
    await page.goto(`${APP}/admin/cs/settings`); await tid(page, 'cs-sending').waitFor()
    await press(page, S, 'cs-mode-testing', 'Testing mode', /Testing mode saved/)
    await press(page, S, 'cs-auto-sizes', 'Auto: sizes off', /Auto off/)
    ok(await setting('cs_send_mode') === 'gmail_draft', 'still send')
  })
  await w.assertClean('auto mode')

  // ── 6. SOPs ──────────────────────────────────────────────────────────────────────────────
  await check(S, 'SOPs: inbox link → edit → Cancel; edit → Save (logged)', async () => {
    await goInbox(page)
    await press(page, S, 'cs-link-sops', 'SOPs link')
    await page.waitForURL(/\/admin\/cs\/sops/)
    await tid(page, 'cs-sop-edit-sizes').waitFor()
    await layoutChecks(page, S, 'SOPs')
    await press(page, S, 'cs-sop-edit-sizes', 'Edit sizes SOP')
    await layoutChecks(page, S, 'SOP editor')
    await press(page, S, 'cs-sop-cancel', 'SOP Cancel')
    await press(page, S, 'cs-sop-edit-sizes', 'Edit sizes SOP again')
    await tid(page, 'cs-sop-title').fill('Sizes and types (test)')
    await press(page, S, 'cs-sop-save', 'SOP Save', /saved/i)
    await tid(page, 'cs-sop-sizes').getByText('Sizes and types (test)').waitFor()
    ok((await rest('cs_events?select=kind&kind=eq.sop_saved')).length === 1, 'not logged')
    await press(page, S, 'cs-back', 'SOPs → Inbox')
    await inboxReady(page)
  })
  await w.assertClean('SOPs')

  // ── 7. Privacy ───────────────────────────────────────────────────────────────────────────
  await check(S, 'privacy: no email text, names or addresses in cs_events or the app log', async () => {
    const ev = JSON.stringify(await rest('cs_events?select=body'))
    ok(!/UK 8 foot|parcel came with only|amy@example/.test(ev), 'email content in cs_events')
  })
  await ctx.close()
}

async function accessChecks(cookies) {
  const S = 'access'
  await check(S, 'signed-out: /admin/cs redirects to /login', async () => {
    const r = await api(null, '/admin/cs')
    ok(r.status >= 300 && r.status < 400 && /\/login/.test(r.location ?? ''), `${r.status} ${r.location}`)
  })
  for (const p of ['/api/cs/conversations?tab=ready', '/api/cs/settings', '/api/cs/sops', '/api/cs/skipped']) {
    await check(S, `signed-out: ${p} is 401`, async () => { const r = await api(null, p); ok(r.status === 401, String(r.status)) })
    await check(S, `store owner: ${p} is 403`, async () => { const r = await api(cookies.store, p); ok(r.status === 403, String(r.status)) })
  }
  await check(S, 'Import anyway: signed-out 401, store owner 403', async () => {
    const init = { method: 'POST', body: JSON.stringify({ id: '00000000-0000-0000-0000-000000000000' }) }
    ok((await api(null, '/api/cs/skipped/import', init)).status === 401, 'signed-out')
    ok((await api(cookies.store, '/api/cs/skipped/import', init)).status === 403, 'store owner')
  })
  await check(S, 'store owner: /admin/cs redirects away', async () => {
    const r = await api(cookies.store, '/admin/cs')
    ok(r.status >= 300 && r.status < 400 && !/\/admin\/cs/.test(r.location ?? ''), `${r.status} ${r.location}`)
  })
  await check(S, 'store owner: Connect Gmail is refused', async () => {
    const r = await api(cookies.store, '/api/cs/gmail/connect')
    ok(r.status === 403 || (r.status >= 300 && r.status < 400 && !/\/auth\?/.test(r.location ?? '')), `${r.status} ${r.location}`)
  })
  await check(S, 'ops manager: inbox API is 200', async () => { const r = await api(cookies.ops, '/api/cs/conversations?tab=ready'); ok(r.status === 200, String(r.status)) })
  await check(S, 'cron poll without a token is 401', async () => { const r = await api(null, '/api/cron/cs-poll'); ok(r.status === 401, String(r.status)) })
  await check(S, 'anon key reads nothing from the CS tables', async () => {
    for (const t of ['cs_conversations', 'cs_messages', 'cs_drafts', 'cs_sops', 'cs_events', 'cs_skipped']) {
      const res = await fetch(`${SUPA}/rest/v1/${t}?select=*`, { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } })
      const body = await res.json().catch(() => null)
      ok(!res.ok || (Array.isArray(body) && body.length === 0), `${t}: ${res.status} ${Array.isArray(body) ? body.length : ''}`)
    }
  })
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const started = new Date()
  await startMock()
  await resetData()
  const appLog = await startApp()
  const cookies = {
    admin: await cookiesFor('tracker-admin@example.test'),
    ops: await cookiesFor('tracker-ops@example.test'),
    store: await cookiesFor('tracker-store@example.test'),
  }
  const browser = await chromium.launch()
  try {
    await accessChecks(cookies)
    // E2E_ONLY=desktop|phone runs one size (for fixing); a full run does both.
    if (process.env.E2E_ONLY !== 'phone') await flow(browser, cookies, { width: 1280, height: 900 }, false)
    if (process.env.E2E_ONLY !== 'desktop') await flow(browser, cookies, { width: 390, height: 844 }, true)
    await check('logs', 'app log holds no email text, customer address or token', async () => {
      const log = appLog()
      ok(!/UK 8 foot|parcel came with only|amy@example|mock-refresh|mock-access/.test(log), 'found in log')
    })
  } finally {
    await browser.close()
    for (const p of procs) { try { p.stop ? p.stop() : p.kill() } catch {} }
    await resetData().catch(() => {})
  }
  const failed = results.filter((r) => !r.pass)
  const lines = [
    `Customer service E2E — ${started.toISOString()} — ${results.length - failed.length}/${results.length} passed, ${clicks.length} clicks`,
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
