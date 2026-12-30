// E2E for the kiosks (Central Market at /cm, Sunway Pyramid at /sunway): one till and one set of admin
// pages, two kiosks. On the BUILT app, LOCAL TEST STACK ONLY, invented PTs ("Test PT Kiosk E2E …").
// Runs twice, at desktop (1280) and phone (390):
//   admin:  Sunway Settings → Go-live opening count → Paste a list (SKU + qty) → Read list → Display →
//           Preview → Confirm (once) → Sunway live; CM stock untouched
//   till:   PT A at /cm, PT B at /sunway (separate phones, one PIN each): the header names the kiosk,
//           Start shift (the kiosk's own float), a cash sale, then every home button opened and Back
//   cross:  A signs in at /sunway too: "still on a shift at Central Market" (BM/EN), cookie per kiosk
//   offline:/sunway goes offline, a sale is queued (IndexedDB xcms-cm-pos-sunway), Sync list shows it,
//           back online → Sync now → the sale is on the server at Sunway, not CM
//   admin:  every /admin/central-market/* and /admin/sunway/* page: title "<kiosk> · …", the other
//           kiosk's PT never shown, every safe button clicked (tabs, filters, toggles that only show),
//           no console errors, no 5xx, no sideways scroll at 390
// Run (local stack up, kiosk migration applied LOCALLY, app built with `npm run build` and started on :3100):
//   eval "$(STATE_DIR=/tmp/xcms-local scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   BASE_URL=http://localhost:3100 node scripts/e2e/cm-kiosks/run.mjs
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../..')
const require = createRequire(path.join(root, 'package.json'))
const { chromium } = require('playwright')
const { createClient } = require('@supabase/supabase-js')
const { createServerClient } = require('@supabase/ssr')

const SUPA = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_ANON_KEY ?? ''
const SERVICE = process.env.LOCAL_SERVICE_KEY ?? ''
if (!ANON || !SERVICE) { console.error('LOCAL_ANON_KEY / LOCAL_SERVICE_KEY required (local-stack.sh env)'); process.exit(1) }
const APP = (process.env.BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '')
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(SUPA) || !/^http:\/\/(127\.0\.0\.1|localhost):/.test(APP)) {
  console.error('Refusing: this E2E only runs against the local test stack.'); process.exit(1)
}
const db = createClient(SUPA, SERVICE, { auth: { persistSession: false } })
const ADMIN = { email: 'tracker-admin@example.test', password: 'local-test-only-123' }
const NAME_A = 'Test PT Kiosk E2E Aina', NAME_B = 'Test PT Kiosk E2E Bella'
const PIN_A = '6143', PIN_B = '7254'
const KIOSK = { cm: { name: 'Central Market', till: '/cm', admin: '/admin/central-market' }, sunway: { name: 'Sunway Pyramid', till: '/sunway', admin: '/admin/sunway' } }
const ADMIN_PAGES = ['', '/shifts', '/variance', '/stock', '/writeoffs', '/exchanges', '/restock', '/parked', '/pt-pay', '/pt-pay/week',
  '/pt-pay/history', '/pt-pay/payout', '/pt-pay/staff', '/pt-pay/import', '/settings', '/test-activity']
const TITLE = { '': '', '/shifts': 'Shifts', '/variance': 'Variance', '/stock': 'Stock', '/writeoffs': 'Write-offs', '/exchanges': 'Exchanges',
  '/restock': 'Restock counts', '/parked': 'Parked sync', '/pt-pay': 'PT roster', '/pt-pay/week': 'PT pay week', '/pt-pay/history': 'PT pay history',
  '/pt-pay/payout': 'PT payout list', '/pt-pay/staff': 'PTs', '/pt-pay/import': 'Import PTs', '/settings': 'Settings', '/test-activity': 'Test activity' }
// Buttons the generic clicker never presses: they change or send something (each has its own test).
const UNSAFE = /delete|void|remove|reset|approve|confirm|save|write|reopen|sign ?out|log ?out|take off|put on|clear|cancel|import|add|end|calculat|send|paste|sheet|shopify|refresh sales|suggest|mark|resolve|dismiss|start|stop|transfer|move|receive|record|apply|upload|photo|scan|edit|new|pin|deactivat|activat|archive|undo|retry|sync|download|print|copy|share|test mode|practice|disable|enable/i

const results = []
let clicks = 0
const record = (scope, name, pass, detail = '') => {
  results.push({ scope, name, pass: !!pass })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${scope} | ${name}${detail ? ` | ${detail}` : ''}`)
}
// The page a failing step was on, for a screenshot (SHOTS=dir).
let onPage = null
async function check(scope, name, fn) {
  try { const d = await fn(); record(scope, name, true, typeof d === 'string' ? d : '') }
  catch (e) {
    if (process.env.SHOTS && onPage) await onPage.screenshot({ path: path.join(process.env.SHOTS, `${scope}-${name.replace(/[^a-z0-9]+/gi, '_').slice(0, 60)}.png`) }).catch(() => {})
    const lines = String(e?.message ?? e).split('\n')
    const why = lines.find((l) => /waiting for|intercepts|not visible|not enabled|locator\(/.test(l)) ?? ''
    record(scope, name, false, lines[0].slice(0, 300) + (why ? ` [${why.trim().slice(0, 200)}]` : ''))
  }
}
const ok = (c, m) => { if (!c) throw new Error(m) }
const psql = (q) => execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', q],
  { env: { ...process.env, PGPASSWORD: 'postgres' }, encoding: 'utf8' }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tap = async (loc) => { await loc.click(); clicks++ }
const KID = (code) => `(select id from public.cm_kiosks where code = '${code}')`

// ── Local data: snapshot once, put back after each run and at the end ──────
const PTS = `(select id from public.cm_staff where name like 'Test PT Kiosk E2E %')`
const SH = `(select id from public.cm_shifts where staff_id in ${PTS})`
const CLEAN_PTS = `select set_config('xcms.cm_internal', 'on', true);
  delete from public.cm_flags where sale_id in (select id from public.cm_sales where shift_id in ${SH});
  delete from public.cm_sale_audit where shift_id in ${SH};
  delete from public.cm_sale_items where sale_id in (select id from public.cm_sales where shift_id in ${SH});
  delete from public.cm_sales where shift_id in ${SH};
  delete from public.cm_refills where shift_id in ${SH};
  delete from public.cm_adjustments where shift_id in ${SH};
  delete from public.cm_start_checks where shift_id in ${SH};
  delete from public.cm_opening_draft_lines where counted_by_staff in ${PTS};
  update public.cm_kiosks set baseline_by_staff = null where baseline_by_staff in ${PTS};
  delete from public.cm_shift_counts where shift_id in ${SH};
  delete from public.cm_shift_staff where shift_id in ${SH} or staff_id in ${PTS};
  delete from public.cm_shifts where id in ${SH};
  delete from public.cm_staff_pins where staff_id in ${PTS};
  delete from public.cm_staff where id in ${PTS};`
function snapshot() {
  psql(`create table if not exists public._e2e_kio_kiosks as select * from public.cm_kiosks;
        create table if not exists public._e2e_kio_zones as select * from public.cm_stock_zones;
        create table if not exists public._e2e_kio_ls as select * from public.location_stock;
        create table if not exists public._e2e_kio_days as select id, business_day from public.cm_shifts
          where business_day = (now() at time zone 'Asia/Kuala_Lumpur')::date and staff_id not in ${PTS};`)
  // Today's shifts by other (local test) PTs would close the day: park them ten years back for the run.
  psql(`update public.cm_shifts s set business_day = d.business_day - 3650 from public._e2e_kio_days d where d.id = s.id`)
}
function restore() {
  psql(`${CLEAN_PTS}
        delete from public.cm_adjustments where kind = 'opening' and kiosk_id = ${KID('sunway')};
        delete from public.cm_opening_draft_lines where kiosk_id = ${KID('sunway')};
        delete from public.stock_transfers where created_at > now() - interval '3 hours' and (reason like 'Sunway%' or reason like 'Kiosk%');
        update public.cm_kiosks k set baseline_at = s.baseline_at, baseline_by_staff = s.baseline_by_staff, baseline_by_user = s.baseline_by_user from public._e2e_kio_kiosks s where s.id = k.id;
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._e2e_kio_zones s where s.kiosk_id = z.kiosk_id and s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._e2e_kio_ls s where s.location_id = l.location_id and s.product_id = l.product_id;
        delete from public.location_stock l where not exists (select 1 from public._e2e_kio_ls s where s.location_id = l.location_id and s.product_id = l.product_id);`)
}
function unparkDays() { psql(`update public.cm_shifts s set business_day = d.business_day from public._e2e_kio_days d where d.id = s.id`) }
function dropSnapshot() { psql('drop table if exists public._e2e_kio_kiosks; drop table if exists public._e2e_kio_zones; drop table if exists public._e2e_kio_ls; drop table if exists public._e2e_kio_days;') }
// CM as live as it is on the real system; the run never changes its stock except the one test sale.
const cmStock = () => psql(`select coalesce(sum(display_qty), 0) || '/' || coalesce(sum(back_qty), 0) || '/' || count(*) from public.cm_stock_zones where kiosk_id = ${KID('cm')} and active`)
async function makePts() {
  const ids = {}
  for (const [name, pin] of [[NAME_A, PIN_A], [NAME_B, PIN_B]]) {
    const { data, error } = await db.from('cm_staff').insert({ name, is_test: false, active: true }).select('id').single()
    if (error) throw error
    execFileSync('npx', ['tsx', '-e', `import { createClient } from '@supabase/supabase-js'; import { setCmPin } from './lib/cm/session';
      setCmPin(createClient('${SUPA}', process.env.LOCAL_SERVICE_KEY!, { auth: { persistSession: false } }), '${data.id}', '${pin}').then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })`],
      { cwd: root, env: process.env, stdio: ['ignore', 'ignore', 'inherit'] })
    ids[name] = data.id
  }
  return ids
}
async function adminCookies() {
  // The local stack's seeded super_admin (scripts/e2e/order-tracker); invented, local only.
  const jar = new Map()
  const c = createServerClient(SUPA, ANON, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (l) => l.forEach((x) => jar.set(x.name, x.value)) } })
  const r = await c.auth.signInWithPassword({ email: ADMIN.email, password: ADMIN.password })
  if (r.error) throw r.error
  return [...jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }))
}

// ── Page helpers ───────────────────────────────────────────────────────────
function watch(page) {
  const w = { console: [], bad: [], expect: [], offline: false }
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = m.text()
    const st = Number(t.match(/status of (\d+)/)?.[1] ?? 0)
    if (st && st < 500 && w.expect.includes(st)) return
    if (w.offline && /ERR_INTERNET_DISCONNECTED|Failed to fetch|NetworkError|net::ERR/i.test(t)) return
    w.console.push(t.slice(0, 200))
  })
  page.on('pageerror', (e) => w.console.push(`pageerror: ${e.message.slice(0, 200)}`))
  page.on('response', (r) => {
    const u = r.url()
    if (!u.startsWith(APP)) return
    const st = r.status()
    if (st >= 500 || (st >= 400 && !w.expect.includes(st))) w.bad.push(`${st} ${r.request().method()} ${u.replace(APP, '')}`)
  })
  return w
}
function clean(w, what) {
  ok(w.console.length === 0, `${what}: console errors: ${w.console.join(' | ')}`)
  ok(w.bad.length === 0, `${what}: bad responses: ${w.bad.join(' | ')}`)
}
const noSideways = async (page) => ok(!(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'sideways scroll')
async function pressPin(page, pin) { for (const d of pin) await tap(page.getByRole('button', { name: d, exact: true })) }
async function signIn(page, kiosk, name, pin) {
  await page.goto(`${APP}${KIOSK[kiosk].till}`)
  await tap(page.getByRole('button', { name: new RegExp(name) }).first())
  await pressPin(page, pin)
  await page.getByRole('button', { name: /^Sell/ }).first().waitFor({ timeout: 15000 })
}
const homeBtn = (page, label) => page.getByRole('button', { name: new RegExp(`^${label}`) }).first()
async function backHome(page) {
  await tap(page.getByRole('button', { name: 'Back', exact: false }).first())
  await homeBtn(page, 'Sell').waitFor()
}
async function sellOne(page, sku) {
  await tap(homeBtn(page, 'Sell'))
  await page.getByPlaceholder('Search name or SKU').fill(sku)
  await tap(page.locator('button', { hasText: sku }).first())
  await tap(page.getByRole('button', { name: /^View cart/ }))
  await tap(page.getByRole('button', { name: /^Pay / }))
  await tap(page.getByRole('button', { name: 'Cash', exact: true }))
  await tap(page.getByRole('button', { name: 'Exact', exact: true }))
  await tap(page.getByRole('button', { name: /^Complete sale/ }))
  await tap(page.getByRole('button', { name: /^New sale/ }))
  await tap(page.getByRole('button', { name: /Home$/ }).first())
  await homeBtn(page, 'Sell').waitFor()
}
const salesAt = (kiosk, staffId) => Number(psql(`select count(*) from public.cm_sales where kiosk_id = ${KID(kiosk)} and staff_id = '${staffId}'`))
async function waitFor(fn, want, ms = 15000) {
  let v
  for (let t = 0; t < ms; t += 250) { v = fn(); if (v === want) return v; await sleep(250) }
  return v
}

// ── One full run at a width ───────────────────────────────────────────────
async function runAt(browser, width) {
  const S = `${width}px`
  const vp = { width, height: width === 390 ? 844 : 900 }
  restore()
  // CM is live on the real system: make sure it is here too (local only; its stock is not touched).
  psql(`update public.cm_kiosks set baseline_at = coalesce(baseline_at, now()) where code = 'cm'`)
  ok(psql(`select baseline_at is null from public.cm_kiosks where code = 'sunway'`) === 't', 'Sunway starts not live')
  const ids = await makePts()
  // A CM SKU on display to sell (local data may have everything in Back): move 5 pairs Back → Display.
  const cmSku = psql(`select p.sku from public.cm_stock_zones z join public.products p on p.id = z.product_id where z.kiosk_id = ${KID('cm')} and z.active and z.display_qty + z.back_qty >= 5 order by p.sku limit 1`)
  ok(cmSku, 'a CM SKU with 5 pairs')
  psql(`select set_config('xcms.cm_internal', 'on', true);
        update public.cm_stock_zones z set display_qty = display_qty + least(back_qty, 5), back_qty = back_qty - least(back_qty, 5)
        from public.products p where p.id = z.product_id and p.sku = '${cmSku}' and z.kiosk_id = ${KID('cm')};`)
  const cmBefore = cmStock()
  const swList = psql(`select p.sku from public.cm_stock_zones z join public.products p on p.id = z.product_id where z.kiosk_id = ${KID('sunway')} and z.active order by p.sku limit 3`).split('\n')
  ok(swList.length === 3, 'Sunway has SKUs on its list')
  const onList = Number(psql(`select count(*) from public.cm_stock_zones where kiosk_id = ${KID('sunway')} and active`))

  const newCtx = async (extra = {}) => {
    const c = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, ...extra })
    await c.addInitScript(() => { try { localStorage.setItem('cm-guide-walkthrough-seen', '1') } catch {} })
    return c
  }
  const ctxAd = await newCtx(); await ctxAd.addCookies(await adminCookies())
  const ctxA = await newCtx(), ctxB = await newCtx(), ctxA2 = await newCtx()
  const pAd = await ctxAd.newPage(), pA = await ctxA.newPage(), pB = await ctxB.newPage(), pA2 = await ctxA2.newPage()
  for (const p of [pAd, pA, pB, pA2]) p.setDefaultTimeout(8000)
  const wAd = watch(pAd), wA = watch(pA), wB = watch(pB), wA2 = watch(pA2)
  pAd.on('dialog', (d) => d.accept())

  // ── Admin: paste the Sunway opening list ──
  await check(S, 'admin: Sunway Settings → Go-live opening count → paste, Read list, Display, Preview', async () => {
    await pAd.goto(`${APP}/admin/sunway/settings`)
    await pAd.getByRole('heading', { name: 'Sunway Pyramid · Settings' }).waitFor()
    await tap(pAd.getByTestId('opening-paste-toggle'))
    await pAd.getByTestId('opening-paste').locator('textarea').fill(swList.map((s, i) => `${s}, ${10 + i}`).join('\n'))
    await tap(pAd.getByRole('button', { name: 'Read list', exact: true }))
    await tap(pAd.getByTestId('opening-zone-display'))
    await tap(pAd.getByTestId('opening-paste-preview'))
    const t = await pAd.getByTestId('opening-paste-summary').innerText()
    ok(t.includes(`33 pairs in 3 SKUs into Display · ${onList - 3} of ${onList} listed SKUs set to 0`), t.split('\n')[0])
    ok(psql(`select baseline_at is null from public.cm_kiosks where code = 'sunway'`) === 't', 'preview changes nothing')
    if (width === 390) await noSideways(pAd)
  })
  await check(S, 'admin: Confirm → Sunway is live with 33 pairs on Display; CM stock untouched', async () => {
    await tap(pAd.getByTestId('opening-paste-confirm'))
    await pAd.getByTestId('opening-confirmed').waitFor({ timeout: 15000 })
    ok(psql(`select baseline_at is not null and baseline_by_user is not null from public.cm_kiosks where code = 'sunway'`) === 't', 'Sunway baseline set by the admin')
    ok(psql(`select sum(display_qty) || '/' || sum(back_qty) from public.cm_stock_zones where kiosk_id = ${KID('sunway')}`) === '33/0', 'Sunway zones 33 display, 0 back')
    ok(cmStock() === cmBefore, `CM stock changed: ${cmBefore} → ${cmStock()}`)
    clean(wAd, 'admin')
  })

  // ── Tills ──
  const shiftId = {}
  for (const [kiosk, page, w, name, pin, sku] of [['cm', pA, wA, NAME_A, PIN_A, null], ['sunway', pB, wB, NAME_B, PIN_B, swList[0]]]) {
    const K = KIOSK[kiosk]
    const staff = ids[name]
    onPage = page
    await check(S, `${K.till}: sign in with the PIN; header names ${K.name}`, async () => {
      await signIn(page, kiosk, name, pin)
      ok((await page.locator('header').first().innerText()).includes(K.name), 'kiosk name in the header')
      const cookies = (await page.context().cookies()).map((c) => c.name)
      ok(cookies.includes(kiosk === 'cm' ? 'xcms_cm' : 'xcms_cm_sunway'), `cookie: ${cookies.join(',')}`)
    })
    await check(S, `${K.till}: Start shift with ${K.name}'s float; shift open at ${K.name} only`, async () => {
      const btn = page.getByRole('button', { name: /^Start shift · float/ })
      // The home buttons work once the till's state has loaded: tap again if the first tap was too early.
      for (let i = 0; i < 3 && !(await btn.isVisible()); i++) { await tap(homeBtn(page, 'Start shift')); await btn.waitFor({ timeout: 3000 }).catch(() => {}) }
      const float = psql(`select default_float from public.cm_kiosks where code = '${kiosk}'`)
      ok((await btn.innerText()).includes(Number(float).toFixed(2)), `float ${float}`)
      await tap(btn)
      await page.getByText('Shift open').first().waitFor()
      shiftId[kiosk] = psql(`select id from public.cm_shifts where staff_id = '${staff}' and status = 'open' and kiosk_id = ${KID(kiosk)}`)
      ok(shiftId[kiosk], 'open shift at this kiosk')
      ok(psql(`select count(*) from public.cm_shifts where staff_id = '${staff}' and kiosk_id <> ${KID(kiosk)}`) === '0', 'no shift at the other kiosk')
    })
    await check(S, `${K.till}: cash sale → on the server at ${K.name}`, async () => {
      await sellOne(page, sku ?? cmSku)
      ok(await waitFor(() => salesAt(kiosk, staff), 1) === 1, 'one sale at this kiosk')
      ok(salesAt(kiosk === 'cm' ? 'sunway' : 'cm', staff) === 0, 'none at the other kiosk')
    })
    for (const b of ['Refill', 'Void', 'Damaged sock', 'Online exchange', 'Restock count', 'Handover', 'End of day']) {
      await check(S, `${K.till}: ${b} opens, Back to home`, async () => {
        await tap(homeBtn(page, b))
        await page.getByRole('button', { name: 'Back' }).first().waitFor()
        if (width === 390) await noSideways(page)
        await backHome(page)
      })
    }
    await check(S, `${K.till}: Sync list opens and shows nothing waiting; home phone layout; clean`, async () => {
      await tap(homeBtn(page, 'Sync list'))
      await page.getByText('Nothing waiting').first().waitFor()
      await page.keyboard.press('Escape')
      await page.mouse.click(5, 5)
      if (width === 390) await noSideways(page)
      clean(w, K.till)
    })
  }

  // ── Cross-kiosk: A is on a shift at CM ──
  await check(S, '/sunway: A (on shift at CM) signs in: BM/EN message names Central Market; CM cookie kept apart', async () => {
    await signIn(pA2, 'sunway', NAME_A, PIN_A)
    const t = await pA2.getByText(/You are still on a shift at Central Market/).first().innerText()
    ok(/Anda masih dalam syif di Central Market/.test(t), 'BM text')
    ok((await pA2.context().cookies()).every((c) => c.name !== 'xcms_cm'), 'no CM cookie on this phone')
    ok(psql(`select count(*) from public.cm_shifts where staff_id = '${ids[NAME_A]}' and kiosk_id = ${KID('sunway')}`) === '0', 'no Sunway shift for A')
    clean(wA2, 'A at sunway')
  })

  // ── Offline at Sunway ──
  await check(S, '/sunway offline: a sale is queued (Sync list 1 waiting) in IndexedDB xcms-cm-pos-sunway', async () => {
    wB.offline = true
    await ctxB.setOffline(true)
    await pB.getByText('Offline').first().waitFor()
    await sellOne(pB, swList[1])
    await tap(homeBtn(pB, 'Sync list'))
    await pB.getByText(/1 waiting/).first().waitFor()
    const dbs = await pB.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))
    ok(dbs.includes('xcms-cm-pos-sunway') && !dbs.includes('xcms-cm-pos'), `IndexedDB: ${dbs.join(',')}`)
    ok(salesAt('sunway', ids[NAME_B]) === 1, 'not on the server yet')
  })
  await check(S, '/sunway back online: Sync now sends it to Sunway (2 sales there, none at CM)', async () => {
    await ctxB.setOffline(false)
    await pB.getByText('Online').first().waitFor()
    const sync = pB.getByRole('button', { name: 'Sync now' })
    // The till may already be sending it by itself once online: Sync now is pressed only if still there.
    if (await sync.isEnabled({ timeout: 1000 }).catch(() => false)) { await sync.click({ timeout: 2000 }).then(() => clicks++, () => {}) }
    ok(await waitFor(() => salesAt('sunway', ids[NAME_B]), 2, 20000) === 2, 'two Sunway sales')
    ok(salesAt('cm', ids[NAME_B]) === 0, 'none at CM')
    await pB.getByText('Nothing waiting').first().waitFor({ timeout: 20000 })
    wB.offline = false
    wB.console = []
  })

  // ── Admin: every page, both kiosks ──
  for (const kiosk of ['cm', 'sunway']) {
    const K = KIOSK[kiosk]
    const mine = kiosk === 'cm' ? NAME_A : NAME_B, other = kiosk === 'cm' ? NAME_B : NAME_A
    for (const p of [...ADMIN_PAGES, `/shifts/${shiftId[kiosk]}`]) {
      const url = `${K.admin}${p}`
      await check(S, `admin ${url}: title, isolation, safe buttons clicked, clean`, async () => {
        wAd.console = []; wAd.bad = []
        // A week not calculated yet has no payout list: the page shows that (404 from its API).
        wAd.expect = p === '/pt-pay/payout' ? [404] : []
        await pAd.goto(`${APP}${url}`)
        const want = p.startsWith('/shifts/') ? `${K.name} · Shift` : TITLE[p] ? `${K.name} · ${TITLE[p]}` : K.name
        await pAd.getByRole('heading', { name: want, exact: true }).waitFor()
        await pAd.waitForLoadState('networkidle').catch(() => {})
        const main = pAd.locator('main')
        if (p === '/shifts' || p === '') {
          const text = await main.innerText()
          if (p === '/shifts') ok(text.includes(mine), `${mine} listed`)
          ok(!text.includes(other), `${other} (other kiosk) shown`)
        }
        let n = 0
        const seen = new Set()
        for (let round = 0; round < 40; round++) {
          const btns = await main.locator('button:visible').all()
          let pressed = false
          for (const b of btns) {
            const label = ((await b.getAttribute('aria-label')) || (await b.innerText().catch(() => '')) || '').trim().replace(/\s+/g, ' ').slice(0, 40)
            if (!label || seen.has(label) || UNSAFE.test(label) || !(await b.isEnabled().catch(() => false))) continue
            seen.add(label)
            await b.click({ timeout: 4000 }).catch(() => {})
            clicks++; n++
            await pAd.waitForTimeout(150)
            if (!pAd.url().startsWith(`${APP}${url}`)) { await pAd.goto(`${APP}${url}`); await pAd.waitForLoadState('networkidle').catch(() => {}) }
            await pAd.keyboard.press('Escape').catch(() => {})
            pressed = true
            break
          }
          if (!pressed) break
        }
        await pAd.waitForLoadState('networkidle').catch(() => {})
        if (width === 390) await noSideways(pAd)
        clean(wAd, url)
        return `${n} buttons`
      })
    }
  }
  await check(S, 'admin: Sunway Settings shares Staff & PINs and Discounts with Central Market', async () => {
    await pAd.goto(`${APP}/admin/sunway/settings`)
    await tap(pAd.getByRole('button', { name: /^Staff & PINs/ }))
    await pAd.getByTestId('shared-staff').waitFor()
    await tap(pAd.getByRole('button', { name: /^Discounts/ }))
    await pAd.getByTestId('shared-discounts').waitFor()
  })
  await check(S, 'admin: Sunway SKU list: Off then On for one SKU; CM list never changes', async () => {
    const sku = swList[2]
    const onAt = (k) => psql(`select z.active from public.cm_stock_zones z join public.products p on p.id = z.product_id where p.sku = '${sku}' and z.kiosk_id = ${KID(k)}`)
    const cmBeforeSku = onAt('cm')
    await pAd.goto(`${APP}/admin/sunway/settings?tab=skus`)
    await pAd.getByPlaceholder('Search SKU or name').fill(sku)
    const row = pAd.locator('tr', { has: pAd.locator('td', { hasText: new RegExp(`^${sku}$`) }) })
    await tap(row.getByRole('button', { name: 'On', exact: true }))
    await row.getByRole('button', { name: 'Off', exact: true }).waitFor()
    ok(onAt('sunway') === 'f' && onAt('cm') === cmBeforeSku, `after Off: sunway ${onAt('sunway')}, cm ${onAt('cm')}`)
    await tap(row.getByRole('button', { name: 'Off', exact: true }))
    await row.getByRole('button', { name: 'On', exact: true }).waitFor()
    ok(onAt('sunway') === 't' && onAt('cm') === cmBeforeSku, `after On: sunway ${onAt('sunway')}, cm ${onAt('cm')}`)
    clean(wAd, 'SKU list')
  })
  await check(S, 'admin: sidebar lists Sunway Pyramid and opens /admin/sunway', async () => {
    await pAd.goto(`${APP}/admin/central-market`)
    if (width === 390) await tap(pAd.getByRole('button', { name: 'Open menu', exact: true }))
    await tap(pAd.getByRole('link', { name: 'Sunway Pyramid', exact: true }).filter({ visible: true }).first())
    await pAd.getByRole('heading', { name: 'Sunway Pyramid', exact: true }).waitFor()
  })
  await check(S, 'routes: a path that is not a kiosk is 404 (shared /[till] and /admin/[kiosk] routes)', async () => {
    // Signed in, so proxy.ts lets them through to the app routes; only kiosks in lib/cm/kiosks.ts render.
    for (const p of ['/admin/not-a-kiosk', '/admin/not-a-kiosk/shifts', '/not-a-kiosk', '/not-a-kiosk/handover/x']) {
      const r = await pAd.goto(`${APP}${p}`)
      ok(r?.status() === 404, `${p}: ${r?.status()}`)
    }
  })

  for (const c of [ctxAd, ctxA, ctxB, ctxA2]) await c.close()
}

const browser = await chromium.launch()
try {
  snapshot()
  for (const width of [1280, 390]) {
    try { await runAt(browser, width) } catch (e) { record(`${width}px`, 'run', false, String(e?.message ?? e).slice(0, 300)) }
  }
} finally {
  await browser.close()
  try { restore(); unparkDays(); dropSnapshot() } catch (e) { console.error('restore failed', e.message) }
}
const passed = results.filter((r) => r.pass).length
const line = `CM kiosks E2E — ${new Date().toISOString()} — ${passed}/${results.length} passed, ${clicks} clicks`
console.log(line)
writeFileSync(path.join(here, 'last-run.txt'), `${line}\n${results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} | ${r.scope} | ${r.name}`).join('\n')}\n`)
process.exit(passed === results.length ? 0 : 1)
