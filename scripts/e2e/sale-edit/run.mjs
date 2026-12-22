// Full E2E for store sale edits, on the built app against the LOCAL test database only
// (scripts/e2e/order-tracker/local-stack.sh: real schema + RLS, invented data, test stores TST-001/TST-002).
// Logs in as the local test store owner (tracker-store@example.test → TST-001).
//
// Run:
//   scripts/e2e/order-tracker/local-stack.sh start
//   eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   scripts/mobile/with-local-env.sh npx next build
//   scripts/mobile/with-local-env.sh node scripts/e2e/sale-edit/run.mjs [outDir]
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../..')
const require = createRequire(path.join(root, 'package.json'))
// with-local-env.sh clears the environment; point Playwright back at the pre-installed browsers.
import { existsSync } from 'node:fs'
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync('/opt/pw-browsers')) process.env.PLAYWRIGHT_BROWSERS_PATH = '/opt/pw-browsers'
// Playwright is pre-installed globally on the test machine, not a project dependency.
const { chromium } = (() => { try { return require('playwright') } catch { return createRequire(path.join(process.env.PLAYWRIGHT_ROOT ?? '/opt/node22/lib/node_modules', 'x.js'))('playwright') } })()
const { createServerClient } = require('@supabase/ssr')

const SUPA = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(SUPA)) { console.error('Refusing: not the local test database.'); process.exit(1) }
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY
const outDir = process.argv[2] ?? path.join(here, '.out')
mkdirSync(outDir, { recursive: true })
const APP = 'http://localhost:3000'
const OWNER = { id: '00000000-0000-4000-8000-00000000a003', email: 'tracker-store@example.test', password: 'local-test-only-123' }
const TST1 = '88888888-0000-4000-8000-000000000001'
const TST2 = '88888888-0000-4000-8000-000000000002'
const P_EDIT = '22222222-0000-4000-8000-000000000001'
const P_DEL = '22222222-0000-4000-8000-000000000002'
const RATE = 30, PRICE = 29.9

const results = []
const record = (scope, name, pass, detail = '') => {
  results.push({ scope, name, pass: !!pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${scope} | ${name}${detail ? ` | ${detail}` : ''}`)
}
async function check(scope, name, fn) {
  try { const d = await fn(); record(scope, name, true, typeof d === 'string' ? d : '') }
  catch (e) { record(scope, name, false, String(e?.message ?? e).slice(0, 300)) }
}
const ok = (c, msg) => { if (!c) throw new Error(msg) }
const eqv = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const money = (n) => Number(Number(n).toFixed(2))

const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json', Prefer: 'return=representation' }
async function rest(p, init = {}) {
  const res = await fetch(`${SUPA}/rest/v1/${p}`, { ...init, headers: { ...svc, ...(init.headers ?? {}) } })
  const text = await res.text()
  if (!res.ok) throw new Error(`${p}: ${res.status} ${text}`)
  return text ? JSON.parse(text) : null
}
const del = (p) => rest(p, { method: 'DELETE' })
const ins = (t, row) => rest(t, { method: 'POST', body: JSON.stringify(row) })
const amounts = (q) => { const t = money(q * PRICE); const c = money(t * RATE / 100); return { total_amount: t, commission_amount: c, xocks_revenue: money(t - c) } }

async function reset() {
  await rest(`profiles?id=eq.${OWNER.id}`, { method: 'PATCH', body: JSON.stringify({ store_id: TST1, tour_status: 'completed' }) })
  await rest(`stores?id=in.(${TST1},${TST2})`, { method: 'PATCH', body: JSON.stringify({ commission_rate: RATE }) })
  for (const s of [TST1, TST2]) {
    await del(`stock_movements?store_id=eq.${s}`)
    await del(`sales?store_id=eq.${s}`)
    await del(`store_inventory?store_id=eq.${s}&product_id=in.(${P_EDIT},${P_DEL})`)
    await ins('store_inventory', [{ store_id: s, product_id: P_EDIT, quantity_on_hand: 10 }, { store_id: s, product_id: P_DEL, quantity_on_hand: 10 }])
  }
  const mk = (store, product, q, ago) => ({ store_id: store, product_id: product, quantity: q, unit_price: PRICE, ...amounts(q), payment_method: 'cash',
    created_at: new Date(Date.now() - ago * 60000).toISOString() })
  const [a] = await ins('sales', mk(TST1, P_EDIT, 2, 5))
  const [b] = await ins('sales', mk(TST1, P_DEL, 3, 10))
  const [other] = await ins('sales', mk(TST2, P_EDIT, 2, 5))
  return { a: a.id, b: b.id, other: other.id }
}
async function snap(saleId, store = TST1, product = P_EDIT) {
  const [sale] = await rest(`sales?id=eq.${saleId}&select=quantity,total_amount,commission_amount,xocks_revenue`)
  const [inv] = await rest(`store_inventory?store_id=eq.${store}&product_id=eq.${product}&select=quantity_on_hand`)
  const movs = await rest(`stock_movements?reference_id=eq.${saleId}&select=id`)
  return { sale: sale ? { quantity: sale.quantity, total_amount: Number(sale.total_amount), commission_amount: Number(sale.commission_amount), xocks_revenue: Number(sale.xocks_revenue) } : null, stock: inv.quantity_on_hand, movs: movs.length }
}
async function storeTotals() {
  const rows = await rest(`sales?store_id=eq.${TST1}&select=quantity,total_amount,commission_amount`)
  return { pairs: rows.reduce((s, r) => s + r.quantity, 0), revenue: money(rows.reduce((s, r) => s + Number(r.total_amount), 0)), commission: money(rows.reduce((s, r) => s + Number(r.commission_amount), 0)) }
}

async function ownerCookies() {
  const jar = new Map()
  const client = createServerClient(SUPA, ANON, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (l) => l.forEach((c) => jar.set(c.name, c.value)) } })
  const { error } = await client.auth.signInWithPassword({ email: OWNER.email, password: OWNER.password })
  if (error) throw error
  return [...jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }))
}
const cookieHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join('; ')

async function startApp() {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE, NEXT_PUBLIC_APP_URL: APP,
    POS_SESSION_SECRET: 'local-test-pos-secret-0123456789abcdef', CM_SESSION_SECRET: 'local-test-cm-secret-0123456789abcdef', HR_PORTAL_SECRET: 'local-test-hr-secret-0123456789abcdef' }
  const app = spawn('npx', ['next', 'start', '-p', '3000'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let log = ''
  app.stdout.on('data', (d) => (log += d)); app.stderr.on('data', (d) => (log += d))
  app.stop = () => { try { process.kill(-app.pid, 'SIGTERM') } catch {} }
  for (let i = 0; i < 60; i++) { try { if ((await fetch(APP + '/login')).status < 500) break } catch {} await sleep(1000) }
  return { app, log: () => log }
}

// Sales history: the row for a product, its "Qty N", and the summary strip.
async function readHistory(page, productName) {
  const row = page.locator('div.bg-white.rounded-xl.shadow-sm', { hasText: productName }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).first()
  await row.waitFor({ timeout: 15000 })
  const rowText = await row.innerText()
  const qty = Number(/Qty (\d+)/.exec(rowText)?.[1])
  const rowTotal = Number(/RM ([\d,.]+)/.exec(rowText)?.[1].replace(/,/g, ''))
  const strip = page.locator('div.bg-\\[\\#0A0A0A\\].rounded-xl.grid')
  const t = await strip.innerText()
  const nums = [...t.matchAll(/RM ([\d,.]+)/g)].map((m) => Number(m[1].replace(/,/g, '')))
  const pairs = Number(/Pairs\s+(\d+)/.exec(t)?.[1])
  return { row, qty, rowTotal, summary: { pairs, revenue: nums[0], commission: nums[1] } }
}
async function editInHistory(page, productName, clicks) {
  const { row } = await readHistory(page, productName)
  await row.getByRole('button', { name: 'Edit' }).click()
  const btn = page.getByRole('button', { name: clicks > 0 ? '+' : '−', exact: true })
  for (let i = 0; i < Math.abs(clicks); i++) await btn.click()
  const resP = page.waitForResponse((r) => r.url().includes('/api/sales/') && r.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  const res = await resP
  return { status: res.status(), body: await res.json().catch(() => null) }
}
async function noOverflow(page) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
  ok(w[0] <= w[1] + 1, `horizontal overflow ${w[0]} > ${w[1]}`)
}

async function main() {
  const { app, log } = await startApp()
  const browser = await chromium.launch()
  try {
    const cookies = await ownerCookies()
    const H = { Cookie: cookieHeader(cookies), 'content-type': 'application/json' }
    const patch = (id, quantity) => fetch(`${APP}/api/sales/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ quantity }) })

    // ── API ────────────────────────────────────────────────────────────────────────────────
    let ids = await reset()
    await check('api', "store_owner edits another store's sale → 403, nothing changes", async () => {
      const before = await snap(ids.other, TST2)
      const r = await patch(ids.other, 5)
      eqv(r.status, 403, 'status')
      eqv(await snap(ids.other, TST2), before, 'other store sale/stock/movements')
    })
    await check('api', 'quantity increase beyond stock → 400, nothing changes', async () => {
      const before = await snap(ids.a)
      const r = await patch(ids.a, 2 + 11) // needs 11, 10 on hand
      eqv(r.status, 400, 'status')
      eqv(await snap(ids.a), before, 'sale/stock/movements')
    })
    await check('api', 'store_owner edits own sale 2 → 5 → sale, totals, commission, stock all change', async () => {
      const r = await patch(ids.a, 5)
      const body = await r.json()
      eqv(r.status, 200, 'status')
      eqv(body.new_quantity, 5, 'new_quantity')
      eqv(await snap(ids.a), { sale: { quantity: 5, ...amounts(5) }, stock: 7, movs: 1 }, 'db')
    })
    await check('api', 'signed out → 401, nothing changes', async () => {
      const before = await snap(ids.a)
      const r = await fetch(`${APP}/api/sales/${ids.a}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"quantity":1}' })
      eqv(r.status, 401, 'status'); eqv(await snap(ids.a), before, 'db')
    })

    // ── UI at two widths ───────────────────────────────────────────────────────────────────
    const [pEdit] = await rest(`products?id=eq.${P_EDIT}&select=name`)
    const [pDel] = await rest(`products?id=eq.${P_DEL}&select=name`)
    for (const vp of [{ name: 'desktop-1280', width: 1280, height: 900 }, { name: 'phone-390', width: 390, height: 844 }]) {
      ids = await reset()
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      await ctx.addCookies(cookies)
      const page = await ctx.newPage()
      const consoleErrors = []
      let expecting400 = false // the deliberate beyond-stock edit logs one 400 for /api/sales/
      page.on('console', (m) => {
        if (m.type() !== 'error') return
        if (expecting400 && /status of 400/.test(m.text()) && /\/api\/sales\//.test(m.location()?.url ?? '')) return
        consoleErrors.push(`${m.text()} @ ${m.location()?.url ?? ''}`)
      })
      const S = vp.name
      await page.goto(`${APP}/store/sales-history`, { waitUntil: 'networkidle' })

      const verify = async (label, wantQty, wantStock, wantMovs) => {
        const h = await readHistory(page, pEdit.name)
        const db = await snap(ids.a)
        const tot = await storeTotals()
        eqv(db.sale.quantity, wantQty, `${label} db quantity`)
        eqv(db.sale, { quantity: wantQty, ...amounts(wantQty) }, `${label} db totals/commission`)
        eqv(db.stock, wantStock, `${label} db stock`)
        eqv(db.movs, wantMovs, `${label} movement rows`)
        eqv(h.qty, wantQty, `${label} list Qty`)
        eqv(h.rowTotal, db.sale.total_amount, `${label} list total`)
        eqv(h.summary, tot, `${label} summary (pairs/revenue/commission)`)
        return `qty ${wantQty}, total RM ${db.sale.total_amount}, commission RM ${db.sale.commission_amount}, stock ${wantStock}, summary ${JSON.stringify(tot)}`
      }

      await check(S, 'starting list matches the database', () => verify('start', 2, 10, 0))
      await check(S, 'edit UP 2 → 4: list, totals, commission, stock match', async () => {
        const r = await editInHistory(page, pEdit.name, +2)
        eqv(r.status, 200, 'PATCH status')
        await page.getByText('Sale updated').waitFor({ timeout: 5000 })
        return verify('up', 4, 8, 1)
      })
      await page.screenshot({ path: path.join(outDir, `${S}-after-up.png`), fullPage: true })
      await check(S, 'edit DOWN 4 → 1: list, totals, commission, stock match', async () => {
        const r = await editInHistory(page, pEdit.name, -3)
        eqv(r.status, 200, 'PATCH status')
        return verify('down', 1, 11, 2)
      })
      await check(S, 'after reload the list still shows the saved values', async () => {
        await page.reload({ waitUntil: 'networkidle' })
        return verify('reload', 1, 11, 2)
      })
      await check(S, 'failed edit shows the error and the list keeps the saved quantity', async () => {
        // Take stock away behind the page's back so +12 is beyond stock: server says 400.
        await rest(`store_inventory?store_id=eq.${TST1}&product_id=eq.${P_EDIT}`, { method: 'PATCH', body: JSON.stringify({ quantity_on_hand: 3 }) })
        expecting400 = true
        const r = await editInHistory(page, pEdit.name, +4)
        eqv(r.status, 400, 'PATCH status')
        await sleep(300)
        expecting400 = false
        await page.getByText('Insufficient stock for quantity increase').waitFor({ timeout: 5000 })
        await page.screenshot({ path: path.join(outDir, `${S}-error.png`) })
        await page.locator('button:has(svg.lucide-x)').last().click()
        const h = await readHistory(page, pEdit.name)
        eqv(h.qty, 1, 'list Qty unchanged')
        eqv(await snap(ids.a), { sale: { quantity: 1, ...amounts(1) }, stock: 3, movs: 2 }, 'db unchanged')
        await rest(`store_inventory?store_id=eq.${TST1}&product_id=eq.${P_EDIT}`, { method: 'PATCH', body: JSON.stringify({ quantity_on_hand: 11 }) })
      })
      await check(S, 'no horizontal overflow on sales history', () => noOverflow(page))

      await check(S, 'delete (dashboard → Edit → remove → Save) still works: sale gone, stock returned', async () => {
        await page.goto(`${APP}/store/dashboard`, { waitUntil: 'networkidle' })
        const row = page.locator('div.bg-white.rounded-xl.shadow-sm', { hasText: pDel.name }).filter({ has: page.getByRole('button', { name: 'Edit' }) }).first()
        await row.getByRole('button', { name: 'Edit' }).click()
        await page.locator('button:has(svg.lucide-trash2), button:has(svg.lucide-trash-2)').first().click()
        const resP = page.waitForResponse((r) => r.url().includes(`/api/sales/${ids.b}`) && r.request().method() === 'DELETE')
        await page.getByRole('button', { name: 'Save Changes' }).click()
        eqv((await resP).status(), 200, 'DELETE status')
        const db = await snap(ids.b, TST1, P_DEL)
        eqv(db.sale, null, 'sale row'); eqv(db.stock, 13, 'stock returned (10 + 3)'); eqv(db.movs, 1, 'movement rows')
        await page.goto(`${APP}/store/sales-history`, { waitUntil: 'networkidle' })
        const listed = page.locator('div.bg-white.rounded-xl.shadow-sm', { hasText: pDel.name }).filter({ has: page.getByRole('button', { name: 'Edit' }) })
        ok(await listed.count() === 0, 'deleted sale still listed')
        const h = await readHistory(page, pEdit.name)
        eqv(h.summary, await storeTotals(), 'summary after delete')
      })
      await page.screenshot({ path: path.join(outDir, `${S}-after-delete.png`), fullPage: true })
      await check(S, 'no console errors', () => ok(consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | ')))
      await ctx.close()
    }
    if (/Error|error/.test(log()) && results.some((r) => !r.pass)) writeFileSync(path.join(outDir, 'app.log'), log())
  } finally {
    await browser.close()
    app.stop()
  }
  const lines = ['scope        | result | check', '-------------+--------+------', ...results.map((r) => `${r.scope.padEnd(12)} | ${r.pass ? 'PASS' : 'FAIL'}   | ${r.name}${r.detail ? ` (${r.detail})` : ''}`)]
  writeFileSync(path.join(here, 'last-run.txt'), lines.join('\n') + '\n')
  const failed = results.filter((r) => !r.pass).length
  console.log(`\n${results.length - failed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
