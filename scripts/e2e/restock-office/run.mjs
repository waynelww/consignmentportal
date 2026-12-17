// Full E2E for the store Restock Request Office (HQ) check, on the built app.
// TEST DATA ONLY: Shopify is a local mock (mock-shopify.mjs), the logins are the
// test stores AGK-001 (Wayne Store) and STR-009 (Vaernand store), signed in with a
// one-time admin-generated session (no passwords). Submitted requests carry the
// note "E2E TEST (automated) - safe to reject".
//
// Run (after `npx next build`):
//   node scripts/e2e/restock-office/run.mjs [outDir]
// Needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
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
const APP = 'http://localhost:3000'
const CONTROL = 'http://127.0.0.1:8444'
const SUPA = process.env.NEXT_PUBLIC_SUPABASE_URL
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY
const TEST_STORES = { 'AGK-001': 'Wayne Store', 'STR-009': 'Vaernand store' }
const E2E_NOTE = 'E2E TEST (automated) - safe to reject'
// Office (HQ) stock in the mock: every colour 20 pairs except these.
const OFFICE = { A19: 0, A18: 3, A17: 4, A12: 0, A16: 2, H26: 0, C27: 3 }

const results = []
const record = (scope, name, pass, detail = '') => {
  results.push({ scope, name, pass: !!pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${scope} | ${name}${detail ? ` | ${detail}` : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fullShopifyLog = [] // every request the mock got, across the whole run
const control = async (body, p = '/set') => {
  const r = await (await fetch(CONTROL + p, { method: 'POST', body: JSON.stringify(body ?? {}) })).json()
  if (p === '/clearlog') fullShopifyLog.push(...r.log)
  return r
}
const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` }
async function rest(p, init = {}) {
  const res = await fetch(`${SUPA}/rest/v1/${p}`, { ...init, headers: { ...svc, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`)
  return res
}
// Row count + latest change time: any insert or update would move one of them.
async function fingerprint(table, tsCol) {
  const head = await rest(`${table}?select=${tsCol}`, { method: 'HEAD', headers: { Prefer: 'count=exact' } })
  const rows = Number((head.headers.get('content-range') ?? '*/0').split('/')[1])
  const [latest] = await (await rest(`${table}?select=${tsCol}&order=${tsCol}.desc.nullslast&limit=1`)).json()
  return `${rows} rows, latest ${latest?.[tsCol] ?? 'none'}`
}

// One-time session for a TEST store's owner (admin magic link, verified here; no email is sent).
async function sessionCookies(storeCode) {
  if (!(storeCode in TEST_STORES)) throw new Error('only test stores')
  const [store] = await (await rest(`stores?select=id,is_test&store_code=eq.${storeCode}`)).json()
  if (!store?.is_test) throw new Error(`${storeCode} is not flagged as a test store`)
  const [profile] = await (await rest(`profiles?select=id&role=eq.store_owner&store_id=eq.${store.id}`)).json()
  const user = await (await fetch(`${SUPA}/auth/v1/admin/users/${profile.id}`, { headers: svc })).json()
  const link = await (await fetch(`${SUPA}/auth/v1/admin/generate_link`, {
    method: 'POST', headers: { ...svc, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', email: user.email }),
  })).json()
  const tokenHash = link.properties?.hashed_token ?? link.hashed_token
  if (!tokenHash) throw new Error(`generate_link gave no token (keys: ${Object.keys(link).join(', ')})`)
  const jar = new Map()
  const client = createServerClient(SUPA, ANON, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (list) => list.forEach((c) => jar.set(c.name, c.value)) },
  })
  const { error } = await client.auth.verifyOtp({ type: 'magiclink', token_hash: tokenHash })
  if (error) throw error
  return { storeId: store.id, cookies: [...jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' })) }
}

// Every value in a store-facing JSON: no numbers anywhere, no quantity-like keys.
function quantityFree(json) {
  const bad = []
  const walk = (v, p) => {
    if (typeof v === 'number') bad.push(`${p}=${v}`)
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (/qty|quantity|hq_available|deltae|pairs/i.test(k)) bad.push(`${p}.${k}`)
      walk(x, `${p}.${k}`)
    }
  }
  walk(json, '$')
  return bad
}

async function startProcesses() {
  const certDir = mkdtempSync(path.join(tmpdir(), 'mock-shopify-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(certDir, 'mock-key.pem'),
    '-out', path.join(certDir, 'mock-cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' })
  // Trust the mock's cert on top of whatever the machine already trusts.
  const extra = process.env.NODE_EXTRA_CA_CERTS ? readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8') : ''
  const bundle = path.join(certDir, 'ca.pem')
  writeFileSync(bundle, extra + '\n' + readFileSync(path.join(certDir, 'mock-cert.pem'), 'utf8'))

  const mock = spawn('node', [path.join(here, 'mock-shopify.mjs')], { env: { ...process.env, MOCK_CERT_DIR: certDir }, stdio: 'inherit' })
  const app = spawn('npx', ['next', 'start', '-p', '3000'], {
    cwd: root,
    env: { ...process.env, SHOPIFY_STORE_DOMAIN: 'localhost:8443', SHOPIFY_ADMIN_TOKEN: 'mock-token-not-real', NODE_EXTRA_CA_CERTS: bundle },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  app.kill = (sig) => { try { process.kill(-app.pid, sig) } catch {} return true }
  let appLog = ''
  app.stdout.on('data', (d) => (appLog += d))
  app.stderr.on('data', (d) => (appLog += d))
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(APP + '/login')).status < 500) break } catch {}
    await sleep(1000)
  }
  return { mock, app, log: () => appLog }
}

async function runStore(browser, storeCode, vpName, viewport, opts) {
  const ctx = { page: null }
  try {
    await runStoreInner(browser, storeCode, vpName, viewport, opts, ctx)
  } catch (e) {
    if (ctx.page) await ctx.page.screenshot({ path: path.join(outDir, `FAILED-${storeCode}-${vpName}.png`), fullPage: true }).catch(() => {})
    throw e
  }
}

async function runStoreInner(browser, storeCode, vpName, viewport, { submit }, ctx) {
  const scope = `${storeCode} @ ${vpName}`
  const { cookies } = await sessionCookies(storeCode)
  const context = await browser.newContext({ viewport })
  await context.addCookies(cookies)
  // The owner tour prompt shows once per browser session; mark it as already shown
  // (as the app does) so it neither covers the page nor changes the test owner's tour status.
  await context.addInitScript(() => { try { sessionStorage.setItem('xcms-tour-prompted', '1') } catch {} })
  const page = await context.newPage()
  ctx.page = page

  let forced = false // while true, the failures we cause on purpose are expected
  const consoleErrors = []
  const failed = []
  const storeJson = []
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    if (forced && /Failed to load resource/.test(m.text())) return
    consoleErrors.push(m.text())
  })
  page.on('pageerror', (e) => consoleErrors.push(String(e)))
  page.on('requestfailed', (r) => { if (!/_rsc=|\/_next\/.*prefetch/.test(r.url())) failed.push(`${r.url()} ${r.failure()?.errorText}`) })
  page.on('response', async (r) => {
    const u = r.url()
    if (r.status() >= 400 && !forced) failed.push(`${r.status()} ${u}`)
    if (/\/api\/restock\/(office-availability|request)/.test(u)) {
      try { storeJson.push({ url: u, status: r.status(), json: await r.json() }) } catch {}
    }
  })
  const overflow = async (label) => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }))
    record(scope, `nothing overflows (${label})`, o.sw <= o.w, `${o.sw} <= ${o.w}`)
  }
  const row = (sku) => page.locator(`[data-testid="restock-item"][data-sku="${sku}"]`)

  // ── Retry: Shopify down on open, then back ─────────────────────────────────
  await control({ overrides: OFFICE, fail: true })
  forced = true
  await page.goto(`${APP}/store/restock-request`)
  const err = page.getByTestId('office-error')
  await err.waitFor({ timeout: 30_000 }).catch(async (e) => {
    await page.screenshot({ path: path.join(outDir, `debug-${storeCode}-${vpName}.png`) })
    console.log('DEBUG url', page.url(), (await page.locator('body').innerText()).slice(0, 500))
    throw e
  })
  record(scope, 'Shopify read fails on open: shows "Couldn\'t load stock from Shopify, try again" + Retry',
    (await err.innerText()).includes("Couldn't load stock from Shopify, try again") && await err.getByRole('button', { name: 'Retry' }).isVisible())
  record(scope, 'Shopify read fails: no products can be requested (list and submit hidden)', (await page.getByTestId('restock-item').count()) === 0)
  await control({ fail: false })
  await control({}, '/clearlog')
  await err.getByRole('button', { name: 'Retry' }).click()
  await page.getByTestId('restock-item').first().waitFor({ timeout: 30_000 })
  forced = false
  record(scope, 'Retry works: products load after Shopify is back', (await page.getByTestId('restock-item').count()) > 0)
  const log1 = (await control({}, '/clearlog')).log
  record(scope, 'one Office read per open/Retry (1 product lookup, 5 variant reads)',
    log1.filter((l) => l.query.startsWith('query CatalogueProducts')).length === 1 && log1.filter((l) => l.query.startsWith('query CatalogueVariants')).length === 5,
    `${log1.length} queries`)

  // Fresh open as well (the normal path).
  await page.reload()
  await page.getByTestId('restock-item').first().waitFor({ timeout: 30_000 })
  await overflow('page open')

  const outSkus = storeCode === 'AGK-001' ? ['A19', 'A18', 'A12', 'A16'] : ['H26', 'C27', 'A16']
  for (const sku of outSkus) {
    const r = row(sku)
    record(scope, `${sku} greyed with "Out of stock at Office"`,
      (await r.getAttribute('data-out')) === 'true' && (await r.getByTestId('office-out').innerText()) === 'Out of stock at Office')
    record(scope, `${sku} cannot be added (toggle disabled, no quantity box)`,
      await r.getByTestId('item-toggle').isDisabled() && (await r.locator('input[type=number]').count()) === 0)
  }
  if (storeCode === 'AGK-001') {
    record(scope, 'cutoff: A18 with 3 pairs blocked', (await row('A18').getAttribute('data-out')) === 'true')
    record(scope, 'cutoff: A17 with 4 pairs allowed', (await row('A17').getAttribute('data-out')) === 'false' && await row('A17').getByTestId('item-toggle').isEnabled())
  } else {
    record(scope, 'cutoff: C27 with 3 pairs blocked', (await row('C27').getAttribute('data-out')) === 'true')
    record(scope, 'cutoff: C26 with 20 pairs allowed', (await row('C26').getAttribute('data-out')) === 'false')
  }

  // ── Suggestions ────────────────────────────────────────────────────────────
  for (const sku of outSkus) {
    const s = row(sku).getByTestId('suggestions')
    const tiles = s.getByTestId('suggestion')
    const n = await tiles.count()
    const codes = await tiles.evaluateAll((els) => els.map((e) => e.getAttribute('data-sku')))
    const flush = await tiles.evaluateAll((els) => els.map((e) => e.getAttribute('data-flush') === 'true'))
    const heading = n ? await s.locator('p').first().innerText() : ''
    record(scope, `${sku}: up to 3 suggestions under "Similar colours in stock:"`, n >= 1 && n <= 3 && /^(Similar colours in stock:|Closest available:)$/.test(heading), `${codes.join(', ')} (${heading})`)
    record(scope, `${sku}: same cut only`, codes.every((c) => c[0] === sku[0]))
    record(scope, `${sku}: only colours available at Office (none of the out ones)`, codes.every((c) => !(c in OFFICE) || OFFICE[c] >= 4))
    record(scope, `${sku}: regular before flush`, flush.every((f, i) => i === 0 || !flush[i - 1] || f))
    const flushTags = await s.locator('text=Flush').count()
    record(scope, `${sku}: flush ones carry the Flush tag`, flushTags === flush.filter(Boolean).length)
    const text = await s.innerText()
    record(scope, `${sku}: suggestions show codes only, no quantities`, !/\bpairs?\b|\bqty\b/i.test(text) && !/\d/.test(text.replace(/[AHCKV]\d{1,2}/g, '')), text.replace(/\s+/g, ' '))
  }
  if (storeCode === 'AGK-001') {
    const codes = await row('A12').getByTestId('suggestion').evaluateAll((els) => els.map((e) => e.getAttribute('data-sku')))
    record(scope, 'A12 Deem Blue: blues offered, no grey/white (A17 Light Grey, A9 Grey Blue, A26)', !codes.some((c) => ['A17', 'A9', 'A26'].includes(c)), codes.join(', '))
  }
  await overflow('suggestions')

  // ── Tap a suggestion: swapped in with the same quantity ────────────────────
  const from = outSkus[0]
  const onHand = Number(/In stock: (\d+)/.exec(await row(from).innerText())?.[1] ?? 0)
  const fromDefault = Math.max(0, 24 - onHand) || 12 // the page's default request
  const firstTile = row(from).getByTestId('suggestion').first()
  const to = await firstTile.getAttribute('data-sku')
  const existedBefore = await row(to).count()
  const prevQty = existedBefore ? Number(await row(to).locator('input[type=number]').inputValue().catch(() => '0')) : 0
  const wasIncluded = existedBefore ? (await row(to).locator('input[type=number]').count()) > 0 : false
  await firstTile.click()
  await row(to).locator('input[type=number]').waitFor()
  const qtyNow = Number(await row(to).locator('input[type=number]').inputValue())
  const expected = wasIncluded ? prevQty + fromDefault : fromDefault
  record(scope, `tap ${to} under ${from}: ${to} is added to the request with the same quantity`, qtyNow === expected, `qty ${qtyNow}, expected ${expected}`)
  record(scope, `swapped-in ${to} shows its product name`, /Plain Series/.test(await row(to).innerText()) || existedBefore > 0)
  record(scope, `after the swap ${from} stays out and unselected`, (await row(from).getAttribute('data-out')) === 'true' && (await row(from).locator('input[type=number]').count()) === 0)
  await overflow('after swap')

  // ── Forced API refusal: the swapped-in colour goes out at Office before submit ─
  // Also select one available colour, so the request still has 12+ pairs after the forced refusal.
  const keep = storeCode === 'AGK-001' ? 'A17' : 'C26'
  if ((await row(keep).locator('input[type=number]').count()) === 0) await row(keep).getByTestId('item-toggle').click()
  record(scope, `available ${keep} can be selected`, (await row(keep).locator('input[type=number]').count()) === 1)
  const notes = page.locator('textarea')
  await notes.fill(E2E_NOTE)
  await control({ overrides: { ...OFFICE, [to]: 0 }, fail: false })
  forced = true
  await page.getByRole('button', { name: 'Submit Restock Request' }).click()
  const refusal = page.getByText(`${to} is out of stock at Office. Pick a similar colour.`)
  await refusal.waitFor({ timeout: 30_000 }).catch(() => {})
  record(scope, `API refusal shows "${to} is out of stock at Office. Pick a similar colour."`, await refusal.isVisible())
  await page.waitForTimeout(300)
  record(scope, `refused ${to} is greyed out on the page`, (await row(to).getAttribute('data-out')) === 'true')

  // ── Forced Shopify failure on submit ───────────────────────────────────────
  await control({ overrides: OFFICE, fail: true })
  await page.getByRole('button', { name: 'Submit Restock Request' }).click()
  const readErr = page.getByText("Couldn't check Office stock, try again")
  await readErr.waitFor({ timeout: 30_000 }).catch(() => {})
  record(scope, 'Shopify read fails on submit: "Couldn\'t check Office stock, try again", nothing saved', await readErr.isVisible())
  await control({ overrides: OFFICE, fail: false })
  await page.waitForTimeout(500)
  forced = false
  await overflow('after refusals')
  await page.screenshot({ path: path.join(outDir, `${storeCode}-${vpName}.png`), fullPage: true })

  // ── Submit for real (test store, E2E note) ─────────────────────────────────
  if (submit) {
    await page.getByRole('button', { name: 'Submit Restock Request' }).click()
    const ok = page.getByText('Request Submitted!')
    await ok.waitFor({ timeout: 30_000 }).catch(() => {})
    record(scope, 'request submits (success screen)', await ok.isVisible())
  }

  // ── Store responses carry no quantities ────────────────────────────────────
  const bad = storeJson.flatMap((r) => quantityFree(r.json).map((b) => `${r.status} ${r.url}: ${b}`))
  record(scope, `no quantities in any store API response (${storeJson.length} responses checked)`, storeJson.length > 0 && bad.length === 0, bad.slice(0, 3).join('; '))
  const refusalJson = storeJson.find((r) => r.status === 409)
  record(scope, 'API returned 409 with the refused product for the out colour', !!refusalJson && refusalJson.json.blocked_product_ids?.length === 1)
  const failJson = storeJson.find((r) => r.status === 503 && /office-availability/.test(r.url) === false)
  record(scope, 'API returned 503 when the Shopify read failed', !!failJson && failJson.json.error === "Couldn't check Office stock, try again")

  record(scope, 'no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))
  record(scope, 'no failed requests (other than the ones forced on purpose)', failed.length === 0, failed.slice(0, 3).join(' | '))
  await context.close()
}

const startedAt = new Date().toISOString()
let procs = null
try {
  procs = await startProcesses()
  const snap = async () => ({ location_stock: await fingerprint('location_stock', 'updated_at'), stock_transfers: await fingerprint('stock_transfers', 'created_at') })
  const before = await snap()
  const browser = await chromium.launch()
  const VP = { desktop: { width: 1280, height: 900 }, phone390: { width: 390, height: 844 } }
  await runStore(browser, 'AGK-001', 'desktop', VP.desktop, { submit: true })
  await runStore(browser, 'AGK-001', 'phone390', VP.phone390, { submit: false })
  await runStore(browser, 'STR-009', 'desktop', VP.desktop, { submit: false })
  await runStore(browser, 'STR-009', 'phone390', VP.phone390, { submit: true })
  await browser.close()

  const after = await snap()
  record('global', 'no rows added to location_stock / stock_transfers', after.location_stock === before.location_stock && after.stock_transfers === before.stock_transfers, JSON.stringify({ before, after }))
  await control({}, '/clearlog')
  const mockLog = fullShopifyLog
  record('global', 'Shopify got read-only queries only (no mutation ever sent)', mockLog.length > 0 && mockLog.every((l) => !l.mutation && l.query.startsWith('query ')), `${mockLog.length} requests`)
  record('global', 'app used the mock token, never a real Shopify token', mockLog.every((l) => l.token === 'mock-token-not-real'))
  const e2eReqs = await (await rest(`restock_requests?select=id,store_id,status,created_at,restock_request_items(quantity_requested,product:products(sku))&notes=eq.${encodeURIComponent(E2E_NOTE)}&created_at=gte.${encodeURIComponent(startedAt)}&order=created_at.desc`)).json()
  record('global', 'the 2 submitted test requests are saved with only available colours',
    e2eReqs.length === 2 && e2eReqs.every((r) => r.restock_request_items.every((i) => !(i.product.sku in OFFICE) || OFFICE[i.product.sku] >= 4)),
    e2eReqs.map((r) => `${r.id} (${r.restock_request_items.map((i) => i.product.sku).join(' ')})`).join('; '))
} catch (e) {
  record('global', 'run finished without crashing', false, String(e?.message ?? e).split('\n')[0])
} finally {
  if (procs) {
    procs.app.kill('SIGTERM')
    procs.mock.kill('SIGTERM')
    writeFileSync(path.join(outDir, 'app.log'), procs.log())
  }
}

const lines = results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} | ${r.scope} | ${r.name}${r.detail ? ` | ${r.detail}` : ''}`)
writeFileSync(path.join(outDir, 'results.txt'), lines.join('\n') + '\n')
const failedCount = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failedCount}/${results.length} passed`)
process.exit(failedCount ? 1 : 0)
