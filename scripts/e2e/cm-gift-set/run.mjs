// E2E for the Sunway gift set. On the BUILT app, LOCAL TEST STACK ONLY, invented PTs ("Test PT Gift E2E …").
// Runs twice, at desktop (1280) and phone (390):
//   /cm:     sign in, Start shift, Sell: no gift set tile (Central Market never shows it)
//   /sunway: sign in, Start shift, Sell: the "Gift set (RM29.00)" tile → sheet ("Includes gift box, card and
//            1 patch", no patch step): Add disabled until a pair; search a pair, Change pair, pick again, Add;
//            Scan the pair with the camera (a fake camera playing an EAN-13 of the pair), Add; a 3rd by
//            search; a 4th then Remove it; cart lines "Gift set · <SKU> + 1 patch · RM29.00"; a loose
//            sock; View cart: 3 gift set lines + "3 gift sets RM69.00 −RM18.00"; pay Cash (exact) → server row
//            (each set's patch = the PATCHES product, RM0, "Patch (gift set)");
//            then 1 set by Card terminal, 1 set by Company QR; Void the QR sale → its pair back on DISPLAY
//   admin:   Sunway Overview "Gift sets sold today", Shifts column + per-day line, Sales CSV and Shifts CSV
//            downloads (gift set columns and lines), the shift page (Gift sets stat, item text), Settings →
//            Gift set tab (refuses 3-set price > 3 singles; saves a new price; put back); CM Overview has no
//            gift set stat and CM Settings shows the gift set off. No console errors, no 5xx, no sideways
//            scroll at 390.
// Run (local stack up, gift set migration applied LOCALLY, app built with `npm run build` and started on :3100):
//   eval "$(STATE_DIR=/tmp/xcms-local scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   BASE_URL=http://localhost:3100 node scripts/e2e/cm-gift-set/run.mjs
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ean13Check, writeY4m } from './barcode-y4m.mjs'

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
const NAME_A = 'Test PT Gift E2E Aina', NAME_B = 'Test PT Gift E2E Bella'
const PIN_A = '6315', PIN_B = '7426'
const SCAN_CODE = (() => { const d = '955700001234'; return d + ean13Check(d) })()

const results = []
let clicks = 0
const record = (scope, name, pass, detail = '') => {
  results.push({ scope, name, pass: !!pass })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${scope} | ${name}${detail ? ` | ${detail}` : ''}`)
}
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
const rmTxt = (n) => `RM${Number(n).toFixed(2)}`

// ── Local data: snapshot once, put back after each run and at the end ──────
const PTS = `(select id from public.cm_staff where name like 'Test PT Gift E2E %')`
const SH = `(select id from public.cm_shifts where staff_id in ${PTS})`
const CLEAN_PTS = `select set_config('xcms.cm_internal', 'on', true);
  delete from public.cm_flags where sale_id in (select id from public.cm_sales where shift_id in ${SH});
  delete from public.cm_sale_audit where shift_id in ${SH};
  delete from public.cm_sale_items where sale_id in (select id from public.cm_sales where shift_id in ${SH});
  delete from public.cm_sales where shift_id in ${SH};
  delete from public.cm_refills where shift_id in ${SH};
  delete from public.cm_adjustments where shift_id in ${SH} or staff_id in ${PTS};
  delete from public.cm_start_checks where shift_id in ${SH};
  delete from public.cm_opening_draft_lines where counted_by_staff in ${PTS};
  update public.cm_kiosks set baseline_by_staff = null where baseline_by_staff in ${PTS};
  delete from public.cm_shift_counts where shift_id in ${SH};
  delete from public.cm_shift_staff where shift_id in ${SH} or staff_id in ${PTS};
  delete from public.cm_shifts where id in ${SH};
  delete from public.cm_staff_pins where staff_id in ${PTS};
  delete from public.cm_staff where id in ${PTS};`
function snapshot() {
  psql(`create table if not exists public._e2e_gift_kiosks as select * from public.cm_kiosks;
        create table if not exists public._e2e_gift_zones as select * from public.cm_stock_zones;
        create table if not exists public._e2e_gift_ls as select * from public.location_stock;
        create table if not exists public._e2e_gift_barcodes as select id, barcode from public.products;
        create table if not exists public._e2e_gift_days as select id, business_day from public.cm_shifts
          where business_day = (now() at time zone 'Asia/Kuala_Lumpur')::date and staff_id not in ${PTS};`)
  // Today's shifts by other (local test) PTs would mix into today's figures: park them ten years back.
  psql(`update public.cm_shifts s set business_day = d.business_day - 3650 from public._e2e_gift_days d where d.id = s.id`)
}
function restore() {
  psql(`${CLEAN_PTS}
        delete from public.cm_adjustments where kind = 'opening' and kiosk_id = ${KID('sunway')};
        delete from public.cm_opening_draft_lines where kiosk_id = ${KID('sunway')};
        delete from public.stock_transfers where created_at > now() - interval '3 hours' and (reason like 'Sunway%' or reason like 'Kiosk%' or reason like 'CM %');
        delete from public.products where name = 'Test PATCHES (local E2E)';
        update public.products p set barcode = s.barcode from public._e2e_gift_barcodes s where s.id = p.id and p.barcode is distinct from s.barcode;
        update public.cm_kiosks k set baseline_at = s.baseline_at, baseline_by_staff = s.baseline_by_staff, baseline_by_user = s.baseline_by_user,
          gift_set_enabled = s.gift_set_enabled, gift_set_price = s.gift_set_price, gift_set_bundle_price = s.gift_set_bundle_price
          from public._e2e_gift_kiosks s where s.id = k.id;
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._e2e_gift_zones s where s.kiosk_id = z.kiosk_id and s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._e2e_gift_ls s where s.location_id = l.location_id and s.product_id = l.product_id;
        delete from public.location_stock l where not exists (select 1 from public._e2e_gift_ls s where s.location_id = l.location_id and s.product_id = l.product_id);`)
}
function unparkDays() { psql(`update public.cm_shifts s set business_day = d.business_day from public._e2e_gift_days d where d.id = s.id`) }
function dropSnapshot() { psql('drop table if exists public._e2e_gift_kiosks; drop table if exists public._e2e_gift_zones; drop table if exists public._e2e_gift_ls; drop table if exists public._e2e_gift_barcodes; drop table if exists public._e2e_gift_days;') }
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
  const jar = new Map()
  const c = createServerClient(SUPA, ANON, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (l) => l.forEach((x) => jar.set(x.name, x.value)) } })
  const r = await c.auth.signInWithPassword({ email: ADMIN.email, password: ADMIN.password })
  if (r.error) throw r.error
  return [...jar].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }))
}

// ── Page helpers ───────────────────────────────────────────────────────────
function watch(page) {
  const w = { console: [], bad: [] }
  page.on('console', (m) => { if (m.type() === 'error') w.console.push(m.text().slice(0, 200)) })
  page.on('pageerror', (e) => w.console.push(`pageerror: ${e.message.slice(0, 200)}`))
  page.on('response', (r) => {
    const u = r.url()
    if (!u.startsWith(APP)) return
    if (r.status() >= 400) w.bad.push(`${r.status()} ${r.request().method()} ${u.replace(APP, '')}`)
  })
  return w
}
function clean(w, what) {
  ok(w.console.length === 0, `${what}: console errors: ${w.console.join(' | ')}`)
  ok(w.bad.length === 0, `${what}: bad responses: ${w.bad.join(' | ')}`)
}
const noSideways = async (page) => ok(!(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'sideways scroll')
async function pressPin(page, pin) { for (const d of pin) await tap(page.getByRole('button', { name: d, exact: true })) }
const homeBtn = (page, label) => page.getByRole('button', { name: new RegExp(`^${label}`) }).first()
async function signInAndStart(page, till, name, pin) {
  await page.goto(`${APP}${till}`)
  await tap(page.getByRole('button', { name: new RegExp(name) }).first())
  await pressPin(page, pin)
  await homeBtn(page, 'Sell').waitFor({ timeout: 15000 })
  const btn = page.getByRole('button', { name: /^Start shift · float/ })
  // The home buttons work once the till's state has loaded: tap again if a tap was too early.
  for (let i = 0; i < 8 && !(await btn.isVisible()); i++) { await tap(homeBtn(page, 'Start shift')); await btn.waitFor({ timeout: 3000 }).catch(() => {}) }
  await tap(btn)
  await page.getByText('Shift open').first().waitFor()
}
const sheet = (page) => page.getByTestId('gift-set-sheet')
const addBtn = (page) => sheet(page).getByRole('button', { name: /^Add to cart/ })
async function pickBySearch(page, sku) {
  await sheet(page).getByLabel('Search the pair').fill(sku)
  await tap(sheet(page).getByTestId('gift-pair-option').filter({ hasText: sku }).first())
  await sheet(page).getByRole('button', { name: 'Change pair' }).waitFor()
}
async function addSetBySearch(page, sku) {
  await tap(page.getByTestId('gift-set-tile'))
  await pickBySearch(page, sku)
  await tap(addBtn(page))
  await sheet(page).waitFor({ state: 'detached' })
}
async function pay(page, label, cash) {
  await tap(page.getByRole('button', { name: /^View cart/ }))
  await tap(page.getByRole('button', { name: /^Pay / }))
  await tap(page.getByRole('button', { name: label, exact: true }))
  if (cash) {
    await tap(page.getByRole('button', { name: 'Exact', exact: true }))
    await tap(page.getByRole('button', { name: /^Complete sale/ }))
  } else {
    await tap(page.getByRole('button', { name: /^Payment received/ }))
  }
  await tap(page.getByRole('button', { name: /^New sale/ }))
}
const lastSale = (staff) => psql(`select id || '|' || payment_method || '|' || subtotal || '|' || discount_amount || '|' || total || '|' || gift_sets || '|' || gift_set_total || '|' || gift_set_saving || '|' || (voided_at is not null)
  from public.cm_sales where staff_id = '${staff}' order by created_at desc limit 1`).split('|')
const salesBy = (staff) => Number(psql(`select count(*) from public.cm_sales where staff_id = '${staff}'`))
async function waitFor(fn, want, ms = 15000) {
  let v
  for (let t = 0; t < ms; t += 250) { v = fn(); if (v === want) return v; await sleep(250) }
  return v
}
async function waitForAsync(fn, want, ms = 10000) {
  let v
  for (let t = 0; t < ms; t += 250) { v = await fn(); if (v === want) return v; await sleep(250) }
  return v
}
// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks.
function parseCsv(text) {
  const rows = [[]]
  let f = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++ } else if (c === '"') q = false; else f += c }
    else if (c === '"') q = true
    else if (c === ',') { rows.at(-1).push(f); f = '' }
    else if (c === '\n') { rows.at(-1).push(f.replace(/\r$/, '')); f = ''; rows.push([]) }
    else f += c
  }
  rows.at(-1).push(f)
  return rows.filter((r) => r.length > 1 || r[0] !== '')
}
const display = (sku) => Number(psql(`select z.display_qty from public.cm_stock_zones z join public.products p on p.id = z.product_id where p.sku = '${sku}' and z.kiosk_id = ${KID('sunway')}`))

// ── One full run at a width ───────────────────────────────────────────────
async function runAt(browser, width) {
  const S = `${width}px`
  const vp = { width, height: width === 390 ? 844 : 900 }
  restore()
  psql(`update public.cm_kiosks set baseline_at = coalesce(baseline_at, now()) where code = 'cm'`)
  // Sunway as on the real system: gift set on (the migration) and the PATCHES product.
  psql(`update public.cm_kiosks set gift_set_enabled = true, gift_set_price = 29, gift_set_bundle_price = 69 where code = 'sunway';
        insert into public.products (sku, name, category, color, selling_price, cost_price, is_active)
          select 'PATCHES', 'Test PATCHES (local E2E)', 'ankle', '-', 4, 1, true where not exists (select 1 from public.products where sku ilike 'PATCHES' and is_active);`)
  ok(psql(`select gift_set_enabled from public.cm_kiosks where code = 'cm'`) === 'f', 'CM gift set off')
  const ids = await makePts()
  const A = ids[NAME_A], B = ids[NAME_B]
  // Sunway live: every listed SKU 6 on Display, 4 in Back (local only).
  const list = (await db.from('cm_stock_zones').select('product_id').eq('kiosk_id', psql(`select id from public.cm_kiosks where code = 'sunway'`)).eq('active', true)).data
  const r = await db.rpc('cm_confirm_opening_by_staff', { p_kiosk: psql(`select id from public.cm_kiosks where code = 'sunway'`), p_staff: B, p_rows: list.map((z) => ({ product_id: z.product_id, display: 6, back: 4 })) })
  ok(!r.error, `Sunway opening: ${r.error?.message}`)
  const skus = psql(`select p.sku from public.cm_stock_zones z join public.products p on p.id = z.product_id where z.kiosk_id = ${KID('sunway')} and z.active
    and public.cm_is_eligible(p.sku, p.category) order by p.sku limit 4`).split('\n')
  ok(skus.length === 4, `4 Sunway gift set pairs: ${skus}`)
  const [P1, P2, P3, LOOSE] = skus
  // The scanned pair carries a real EAN-13 for the run (put back by restore()).
  psql(`update public.products set barcode = null where barcode = '${SCAN_CODE}'; update public.products set barcode = '${SCAN_CODE}' where sku = '${P2}'`)

  const newCtx = async (extra = {}) => {
    const c = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, ...extra })
    await c.addInitScript(() => { try { localStorage.setItem('cm-guide-walkthrough-seen', '1') } catch {} })
    return c
  }
  const ctxAd = await newCtx({ acceptDownloads: true }); await ctxAd.addCookies(await adminCookies())
  const ctxA = await newCtx(), ctxB = await newCtx({ permissions: ['camera'] })
  const pAd = await ctxAd.newPage(), pA = await ctxA.newPage(), pB = await ctxB.newPage()
  for (const p of [pAd, pA, pB]) p.setDefaultTimeout(8000)
  const wAd = watch(pAd), wA = watch(pA), wB = watch(pB)
  pAd.on('dialog', (d) => d.accept())

  // ── Central Market: no gift set ──
  onPage = pA
  await check(S, '/cm: sign in, Start shift, Sell: no gift set tile; catalogue has no gift set', async () => {
    await signInAndStart(pA, '/cm', NAME_A, PIN_A)
    await tap(homeBtn(pA, 'Sell'))
    await pA.getByPlaceholder('Search name or SKU').waitFor()
    await pA.waitForLoadState('networkidle').catch(() => {})
    ok(await pA.getByTestId('gift-set-tile').count() === 0, 'gift set tile shown at CM')
    ok(!(await pA.locator('main, body').first().innerText()).includes('Gift set'), '"Gift set" text at CM')
    const cat = await pA.evaluate(async () => (await (await fetch('/api/cm/catalog')).json()).gift_set)
    ok(cat === null, `CM catalogue gift_set: ${JSON.stringify(cat)}`)
    if (width === 390) await noSideways(pA)
    clean(wA, '/cm')
  })

  // ── Sunway: the gift set ──
  onPage = pB
  let shiftId = ''
  await check(S, '/sunway: sign in, Start shift, Sell shows the "Gift set (RM29.00) · 3 for RM69.00" tile', async () => {
    await signInAndStart(pB, '/sunway', NAME_B, PIN_B)
    shiftId = psql(`select id from public.cm_shifts where staff_id = '${B}' and status = 'open'`)
    await tap(homeBtn(pB, 'Sell'))
    const t = await pB.getByTestId('gift-set-tile').innerText()
    ok(t.includes('Gift set (RM29.00)') && t.includes('3 for RM69.00'), t)
    if (width === 390) await noSideways(pB)
  })
  await check(S, '/sunway gift sheet: "Includes gift box, card and 1 patch", no patch step; Add disabled until a pair; search, Change pair, pick again, Add', async () => {
    await tap(pB.getByTestId('gift-set-tile'))
    await sheet(pB).waitFor()
    ok((await sheet(pB).getByTestId('gift-set-includes').innerText()).trim() === 'Includes gift box, card and 1 patch.', 'includes text')
    const txt = await sheet(pB).innerText()
    ok(!/pick the patch/i.test(txt), 'no "Pick the patch" step')
    ok(await sheet(pB).getByTestId('gift-patch-option').count() === 0 && await sheet(pB).getByLabel('Patch design').count() === 0, 'no patch buttons or typed field')
    ok(await addBtn(pB).isDisabled(), 'Add enabled with nothing picked')
    await pickBySearch(pB, P1)
    ok(await addBtn(pB).isEnabled(), 'Add disabled with a pair picked')
    await tap(sheet(pB).getByRole('button', { name: 'Change pair' }))
    await sheet(pB).getByLabel('Search the pair').waitFor()
    ok(await addBtn(pB).isDisabled(), 'Add enabled after Change pair')
    await pickBySearch(pB, P1)
    ok(await addBtn(pB).isEnabled(), 'Add still disabled')
    if (process.env.SHOTS_OK) await pB.screenshot({ path: path.join(process.env.SHOTS_OK, `${width}-gift-sheet.png`) })
    ok((await addBtn(pB).innerText()).includes('RM29.00'), 'Add shows RM29.00')
    if (width === 390) await noSideways(pB)
    await tap(addBtn(pB))
    await sheet(pB).waitFor({ state: 'detached' })
    ok((await pB.getByTestId('gift-set-tile').innerText()).includes('1'), 'tile badge 1')
  })
  await check(S, '/sunway gift sheet: Scan the pair with the camera (EAN-13 on a fake camera) → pair picked; Add', async () => {
    await tap(pB.getByTestId('gift-set-tile'))
    await tap(sheet(pB).getByRole('button', { name: 'Scan the pair' }))
    await sheet(pB).getByRole('button', { name: 'Change pair' }).waitFor({ timeout: 20000 })
    ok((await sheet(pB).innerText()).includes(P2), `scanned pair is ${P2}`)
    await pB.getByRole('button', { name: 'Close scanner' }).click({ timeout: 1500 }).catch(() => {})
    await tap(addBtn(pB))
    await sheet(pB).waitFor({ state: 'detached' })
  })
  await check(S, '/sunway gift sheet: Close (×) adds nothing; 3rd set by search; 4th added then Removed in the cart', async () => {
    await tap(pB.getByTestId('gift-set-tile'))
    await tap(sheet(pB).locator('..').locator('..').getByRole('button', { name: 'Close' }).first())
    await sheet(pB).waitFor({ state: 'detached' })
    await addSetBySearch(pB, P3)
    await addSetBySearch(pB, P1)
    await tap(pB.getByRole('button', { name: /^View cart · 4 items/ }))
    ok(await pB.getByTestId('gift-set-line').count() === 4, '4 gift set lines')
    const s = await pB.getByTestId('gift-set-saving').innerText()
    ok(s.includes('3 gift sets RM69.00') && s.includes('−RM18.00'), `saving line: ${s}`)
    await tap(pB.getByRole('button', { name: 'Remove gift set 4' }))
    ok(await pB.getByTestId('gift-set-line').count() === 3, '3 gift set lines after Remove')
    const lines = await pB.getByTestId('gift-set-line').allInnerTexts()
    ok([P1, P2, P3].every((sku, i) => lines[i].includes(`Gift set · ${sku} + 1 patch · RM29.00`)), lines.join(' / '))
    if (process.env.SHOTS_OK) await pB.screenshot({ path: path.join(process.env.SHOTS_OK, `${width}-gift-cart.png`) })
    if (width === 390) await noSideways(pB)
    await tap(pB.getByRole('button', { name: 'Back' }).first())
    await pB.getByTestId('gift-set-tile').waitFor()
  })
  await check(S, '/sunway: + a loose sock, pay Cash (exact) → sale: 3 sets RM69 (saving RM18), loose at its price, pairs off DISPLAY', async () => {
    const before = [P1, P2, P3, LOOSE].map(display)
    await pB.getByPlaceholder('Search name or SKU').fill(LOOSE)
    await tap(pB.locator('button', { hasText: LOOSE }).filter({ hasNot: pB.getByTestId('gift-set-tile') }).first())
    await pB.getByPlaceholder('Search name or SKU').fill('')
    await pay(pB, 'Cash', true)
    ok(await waitFor(() => salesBy(B), 1) === 1, 'one sale on the server')
    const [, method, sub, disc, total, sets, setTotal, saving] = lastSale(B)
    const loose = Number(psql(`select unit_price from public.cm_sale_items i join public.cm_sales s on s.id = i.sale_id where s.staff_id = '${B}' and i.kind = 'stock'`))
    ok(method === 'cash' && Number(sets) === 3 && Number(setTotal) === 69 && Number(saving) === 18, `${method} ${sets} ${setTotal} ${saving}`)
    ok(Number(sub) === Math.round((loose + 87) * 100) / 100 && Number(total) === Math.round((loose + 69 - Number(disc)) * 100) / 100, `sub ${sub} total ${total}`)
    const after = [P1, P2, P3, LOOSE].map(display)
    ok(after.join() === [before[0] - 1, before[1] - 1, before[2] - 1, before[3] - 1].join(), `display ${before} → ${after}`)
    const patchRows = psql(`select string_agg(i.sku || ':' || i.name || ':' || i.qty || ':' || i.unit_price || ':' || (i.product_id = p.id), ',' order by i.gift_set_no)
      from public.cm_sale_items i join public.cm_sales s on s.id = i.sale_id
      join public.products p on p.sku ilike 'PATCHES' and p.is_active
      where s.staff_id = '${B}' and i.kind = 'gift_patch'`)
    ok(patchRows === ['PATCHES:Patch (gift set):1:0.00:true', 'PATCHES:Patch (gift set):1:0.00:true', 'PATCHES:Patch (gift set):1:0.00:true'].join(','), `gift_patch rows: ${patchRows}`)
    clean(wB, '/sunway cash sale')
  })
  await check(S, '/sunway: 1 set paid by Card terminal (RM29.00, no 3-for)', async () => {
    await addSetBySearch(pB, P1)
    ok(await pB.getByTestId('gift-set-saving').count() === 0, 'no saving line for 1 set')
    await pay(pB, 'Card terminal', false)
    ok(await waitFor(() => salesBy(B), 2) === 2, 'two sales')
    const [, method, , , total, sets, , saving] = lastSale(B)
    ok(method === 'card' && Number(total) === 29 && Number(sets) === 1 && Number(saving) === 0, `${method} ${total} ${sets} ${saving}`)
  })
  await check(S, '/sunway: 1 set paid by Company QR (RM29.00)', async () => {
    await addSetBySearch(pB, P3)
    await pay(pB, 'Company QR', false)
    ok(await waitFor(() => salesBy(B), 3) === 3, 'three sales')
    const [, method, , , total, sets] = lastSale(B)
    ok(method === 'qr' && Number(total) === 29 && Number(sets) === 1, `${method} ${total} ${sets}`)
    await tap(pB.getByRole('button', { name: /Home$/ }).first())
    await homeBtn(pB, 'Void').waitFor()
  })
  await check(S, '/sunway: Void the QR gift set sale → voided on the server, its pair back on DISPLAY', async () => {
    const [qrId] = lastSale(B)
    const before = display(P3)
    await tap(homeBtn(pB, 'Void'))
    const row = pB.getByRole('button').filter({ hasText: 'Gift set' }).filter({ hasText: 'qr' }).first()
    ok((await row.innerText()).includes(`Gift set · ${P3} + 1 patch`), await row.innerText())
    await tap(row)
    await tap(pB.getByRole('button', { name: 'Wrong item rung up' }))
    await tap(pB.getByRole('button', { name: 'Void this sale' }))
    ok(await waitFor(() => psql(`select voided_at is not null from public.cm_sales where id = '${qrId}'`), 't') === 't', 'voided')
    ok(display(P3) === before + 1, `display ${P3}: ${before} → ${display(P3)}`)
    if (width === 390) await noSideways(pB)
    await tap(pB.getByRole('button', { name: 'Back' }).first())
    await homeBtn(pB, 'Sell').waitFor()
    clean(wB, '/sunway')
  })

  // ── Admin ──
  onPage = pAd
  const giftToday = '4 · RM98.00' // cash 3 sets (RM69) + card 1 set (RM29); the voided QR set not counted
  await check(S, 'admin /admin/sunway Overview: "Gift sets sold today" 4 · RM98.00', async () => {
    await pAd.goto(`${APP}/admin/sunway`)
    await pAd.getByRole('heading', { name: 'Sunway Pyramid', exact: true }).waitFor()
    const stat = pAd.locator('div', { has: pAd.getByText('Gift sets sold today', { exact: true }) }).last()
    await stat.waitFor()
    ok((await stat.innerText()).includes(giftToday), await stat.innerText())
    if (width === 390) await noSideways(pAd)
    clean(wAd, 'overview')
  })
  await check(S, 'admin /admin/central-market Overview: no gift set stat', async () => {
    await pAd.goto(`${APP}/admin/central-market`)
    await pAd.getByRole('heading', { name: 'Central Market', exact: true }).waitFor()
    await pAd.waitForLoadState('networkidle').catch(() => {})
    ok(await pAd.getByText('Gift sets sold today').count() === 0, 'gift set stat at CM')
    clean(wAd, 'cm overview')
  })
  await check(S, 'admin /admin/sunway/shifts: Gift sets column "4 · RM98.00" and the per-day line', async () => {
    await pAd.goto(`${APP}/admin/sunway/shifts`)
    await pAd.getByRole('heading', { name: 'Sunway Pyramid · Shifts', exact: true }).waitFor()
    const cell = pAd.locator('tr', { hasText: NAME_B }).getByTestId('shift-gift-sets')
    ok((await cell.innerText()).includes(giftToday), `column: ${await cell.innerText()}`)
    const day = await pAd.getByTestId('gift-sets-by-day').innerText()
    ok(day.includes('Gift sets sold') && day.includes(giftToday), day)
    if (width === 390) await noSideways(pAd)
    clean(wAd, 'shifts')
  })
  const download = async (label) => {
    const [d] = await Promise.all([pAd.waitForEvent('download'), tap(pAd.getByRole('link', { name: label, exact: true }).first())])
    return readFileSync(await d.path(), 'utf8')
  }
  await check(S, 'admin Shifts → Sales CSV: gift set columns; the cash sale lists its 3 sets; Shifts CSV has gift_sets', async () => {
    const sales = await download('Sales CSV')
    const [head, ...rows] = sales.trim().split('\n')
    for (const c of ['gift_sets', 'gift_set_total', 'gift_set_saving']) ok(head.includes(c), `Sales CSV header misses ${c}`)
    const cash = rows.find((r) => r.includes(',cash,') && r.includes('Gift set 3'))
    ok(cash && cash.includes(`Gift set 1 · ${P1} + 1 patch`) && cash.includes(`Gift set 2 · ${P2} + 1 patch`) && cash.includes(`Gift set 3 · ${P3} + 1 patch`) && !/Tapir|Hornbill/.test(cash) && cash.includes(',3,69,18,'), `cash row: ${cash}`)
    const [sh, ...srows] = parseCsv(await download('Download CSV'))
    const col = sh.indexOf('gift_sets'), tot = sh.indexOf('gift_set_total'), pt = sh.indexOf('pt_name')
    ok(col > 0 && tot > 0, 'Shifts CSV gift set columns')
    const mine = srows.find((r) => r[pt] === NAME_B)
    ok(mine && mine[col] === '4' && Number(mine[tot]) === 98, `Shifts CSV row: ${mine?.[col]} / ${mine?.[tot]}`)
    clean(wAd, 'csv')
  })
  await check(S, 'admin /admin/sunway/shifts/<id>: Gift sets stat 4 and the sale items name each set', async () => {
    await pAd.goto(`${APP}/admin/sunway/shifts/${shiftId}`)
    await pAd.getByRole('heading', { name: 'Sunway Pyramid · Shift', exact: true }).waitFor()
    await pAd.waitForLoadState('networkidle').catch(() => {})
    const text = await pAd.locator('main').innerText()
    ok(/Gift sets\s*\n?\s*4/.test(text), 'Gift sets stat 4')
    ok(text.includes(`Gift set 1 · ${P1} + 1 patch`), 'item text names the set')
    if (width === 390) await noSideways(pAd)
    clean(wAd, 'shift detail')
  })
  await check(S, 'admin Sunway Settings → Gift set tab: shows on/29/69, no patch list; refuses 3-set price > 3 singles; saves RM30/RM75; put back', async () => {
    await pAd.goto(`${APP}/admin/sunway/settings`)
    await tap(pAd.getByRole('button', { name: /^Gift set/ }).first())
    const form = pAd.getByTestId('gift-set-settings')
    await form.waitFor()
    // The form fills in once the settings have loaded.
    ok(await waitForAsync(async () => (await form.getByLabel('Price per set').inputValue()) !== '', true), 'settings loaded')
    ok(await form.getByLabel('Gift set on at this kiosk').isChecked(), 'checkbox on')
    ok((await form.locator('label').first().innerText()).includes('Sunway Pyramid (shows'), 'label spacing')
    ok(await form.getByLabel('Price per set').inputValue() === '29' || await form.getByLabel('Price per set').inputValue() === '29.00', 'price 29')
    ok(await form.getByLabel('Patch designs').count() === 0 && await form.locator('textarea').count() === 0, 'no patch list')
    ok((await pAd.getByTestId('gift-set-settings').locator('..').innerText()).includes('The patch is added automatically'), 'automatic patch note')
    await form.getByLabel('Price for 3 sets').fill('90')
    await tap(form.getByRole('button', { name: 'Save gift set' }))
    await pAd.getByText('The 3-set price cannot be more than 3 single sets').first().waitFor()
    ok(psql(`select gift_set_bundle_price from public.cm_kiosks where code = 'sunway'`) === '69.00', 'refused: not saved')
    await form.getByLabel('Price per set').fill('30')
    await form.getByLabel('Price for 3 sets').fill('75')
    await tap(form.getByRole('button', { name: 'Save gift set' }))
    await pAd.getByText('Gift set saved').first().waitFor()
    ok(psql(`select gift_set_price || '/' || gift_set_bundle_price || '/' || gift_set_enabled from public.cm_kiosks where code = 'sunway'`) === '30.00/75.00/true', 'saved 30/75')
    ok(psql(`select gift_set_price || '/' || gift_set_enabled from public.cm_kiosks where code = 'cm'`) === '29.00/false', 'CM untouched')
    await form.getByLabel('Price per set').fill('29')
    await form.getByLabel('Price for 3 sets').fill('69')
    await tap(form.getByRole('button', { name: 'Save gift set' }))
    ok(await waitFor(() => psql(`select gift_set_price || '/' || gift_set_bundle_price from public.cm_kiosks where code = 'sunway'`), '29.00/69.00') === '29.00/69.00', 'put back')
    if (width === 390) await noSideways(pAd)
    clean(wAd, 'settings')
  })
  await check(S, 'admin Central Market Settings → Gift set tab: off', async () => {
    await pAd.goto(`${APP}/admin/central-market/settings?tab=gift`)
    const form = pAd.getByTestId('gift-set-settings')
    await form.waitFor()
    ok(await waitForAsync(async () => (await form.getByLabel('Price per set').inputValue()) !== '', true), 'settings loaded')
    ok(!(await form.getByLabel('Gift set on at this kiosk').isChecked()), 'CM checkbox on')
    clean(wAd, 'cm settings')
  })

  for (const c of [ctxAd, ctxA, ctxB]) await c.close()
}

const camDir = mkdtempSync(path.join(os.tmpdir(), 'xcms-gift-cam-'))
const cam = path.join(camDir, 'pair.y4m')
writeY4m(cam, SCAN_CODE)
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${cam}`] })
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
const line = `CM gift set E2E — ${new Date().toISOString()} — ${passed}/${results.length} passed, ${clicks} clicks`
console.log(line)
writeFileSync(path.join(here, 'last-run.txt'), `${line}\n${results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} | ${r.scope} | ${r.name}`).join('\n')}\n`)
process.exit(passed === results.length ? 0 : 1)
