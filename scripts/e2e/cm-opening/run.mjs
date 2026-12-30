// E2E for the go-live opening count on the till (/cm) and the admin side, on the BUILT app,
// LOCAL TEST STACK ONLY, invented PTs ("Test PT Opening E2E …") and an invented admin.
// Runs the whole flow twice, at phone (390) and desktop (1280):
//   till A: sign in, home gate (Sell/Refill/... disabled, Opening count instead of Start shift), Back,
//           count screen: search, "Not counted yet" filter on/off, fill boxes, one box only ≠ counted,
//           Refresh, full page reload → resume, Review with SKUs missing (Confirm disabled), back to count
//   admin:  Overview banner "Till not live — opening count in progress (x/y)", Settings → Opening count:
//           PT draft progress with names; PT session refused on the admin API
//   till B: second phone, sees A's numbers and name, fills the rest, Review, Confirm, wrong PIN, PIN →
//           "The till is live" → Start shift (start screen)
//   till A: on the review screen, Confirm → PIN → "Already done by … Bella at …"; home now has Start shift
//   admin:  confirmed by Bella, vs-previous table, Only differences on/off, CSV (vs previous columns)
// Plus: the till's /api/cm/opening never carries an XCMS figure, no console errors, no 5xx, only the
// expected 4xx, no sideways scroll, tap targets ≥40 px and inputs ≥16 px on the phone.
//
// Run (local stack up, migration applied LOCALLY, app built and started with with-local-env.sh on :3100):
//   eval "$(STATE_DIR=/tmp/xcms-local scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
//   BASE_URL=http://localhost:3100 node scripts/e2e/cm-opening/run.mjs
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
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
const NAME_A = 'Test PT Opening E2E Aina', NAME_B = 'Test PT Opening E2E Bella'
const PIN_A = '4821', PIN_B = '5932'

const results = []
let clicks = 0
const record = (scope, name, pass, detail = '') => {
  results.push({ scope, name, pass: !!pass })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${scope} | ${name}${detail ? ` | ${detail}` : ''}`)
}
async function check(scope, name, fn) {
  try { const d = await fn(); record(scope, name, true, typeof d === 'string' ? d : '') }
  catch (e) {
    const lines = String(e?.message ?? e).split('\n')
    const why = lines.find((l) => /waiting for|intercepts|not visible|not enabled|locator\(/.test(l)) ?? ''
    record(scope, name, false, lines[0].slice(0, 200) + (why ? ` [${why.trim().slice(0, 200)}]` : ''))
  }
}
const ok = (c, m) => { if (!c) throw new Error(m) }
const psql = (q) => execFileSync('psql', ['-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', q],
  { env: { ...process.env, PGPASSWORD: 'postgres' }, encoding: 'utf8' }).trim()

// ── Local data ─────────────────────────────────────────────────────────────
const MINE = `(select id from public.cm_staff where name like 'Test PT Opening E2E %')`
function resetLocal() {
  psql(`create table if not exists public._e2e_opening_zones as select * from public.cm_stock_zones;
        create table if not exists public._e2e_opening_ls as select * from public.location_stock;`)
  psql(`select set_config('xcms.cm_internal', 'on', true);
        delete from public.cm_shift_staff where shift_id in (select id from public.cm_shifts where staff_id in ${MINE});
        delete from public.cm_shifts where staff_id in ${MINE};
        update public.cm_kiosks set baseline_at = null, baseline_by_staff = null, baseline_by_user = null, test_baseline_at = null, test_baseline_by_staff = null where code = 'cm';
        delete from public.cm_opening_draft_lines where true; delete from public.cm_test_opening_draft_lines where true;
        delete from public.cm_adjustments where kind = 'opening';
        delete from public.stock_transfers where reason like 'CM opening count adjustment%';
        update public.cm_stock_zones z set display_qty = s.display_qty, back_qty = s.back_qty, active = s.active from public._e2e_opening_zones s where s.kiosk_id = z.kiosk_id and s.product_id = z.product_id;
        update public.location_stock l set quantity = s.quantity from public._e2e_opening_ls s where s.location_id = l.location_id and s.product_id = l.product_id;
        delete from public.cm_staff_pins where staff_id in ${MINE};
        delete from public.cm_staff where name like 'Test PT Opening E2E %';`)
}
function dropSnapshots() { psql('drop table if exists public._e2e_opening_zones; drop table if exists public._e2e_opening_ls;') }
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
  const w = { console: [], bad: [], leaks: [], expect: [] }
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const st = Number(m.text().match(/status of (\d+)/)?.[1] ?? 0)
    if (st && st < 500 && w.expect.includes(st)) return
    w.console.push(m.text().slice(0, 200))
  })
  page.on('pageerror', (e) => w.console.push(`pageerror: ${e.message.slice(0, 200)}`))
  page.on('response', async (r) => {
    const u = r.url()
    if (!u.startsWith(APP)) return
    const st = r.status()
    if (st >= 500 || (st >= 400 && !w.expect.includes(st))) w.bad.push(`${st} ${r.request().method()} ${u.replace(APP, '')}`)
    if (/\/api\/cm\/(opening|state)/.test(u) && st < 300) {
      const body = await r.text().catch(() => '')
      if (/xcms_qty|prev_|display_qty|back_qty|"quantity"|expected|variance|cost/i.test(body)) w.leaks.push(u.replace(APP, ''))
    }
  })
  return w
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tap = async (loc) => { await loc.click(); clicks++ }
async function signIn(page, name, pin) {
  await page.goto(`${APP}/cm`)
  await tap(page.getByRole('button', { name: new RegExp(name) }).first())
  await pressPin(page, pin)
  await page.getByTestId('home-opening').or(page.getByText('Start shift').first()).first().waitFor({ timeout: 15000 })
}
async function pressPin(page, pin) {
  for (const d of pin) await tap(page.getByRole('button', { name: d, exact: true }))
}
async function phoneChecks(page, scope, w) {
  if (w !== 390) return
  const r = await page.evaluate(() => {
    const out = { scroll: document.documentElement.scrollWidth > window.innerWidth + 1, small: [], font: [] }
    for (const el of document.querySelectorAll('button, input, a, [role=button]')) {
      const b = el.getBoundingClientRect()
      if (!b.width || !b.height || getComputedStyle(el).visibility === 'hidden') continue
      const label = (el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)
      if (b.height < 40 && el.tagName !== 'A') out.small.push(`${label} ${Math.round(b.height)}px`)
      if (el.tagName === 'INPUT' && el.type !== 'checkbox' && parseFloat(getComputedStyle(el).fontSize) < 16) out.font.push(label)
    }
    return out
  })
  ok(!r.scroll, 'sideways scroll')
  ok(r.small.length === 0, `taps < 40 px: ${r.small.join(', ')}`)
  ok(r.font.length === 0, `inputs < 16 px: ${r.font.join(', ')}`)
  return `${scope}: no sideways scroll, taps ≥40 px, inputs ≥16 px`
}
const lineCount = (page) => page.locator('[data-testid^="opening-line-"]').count()

// ── One full run at a width ───────────────────────────────────────────────
async function runAt(browser, width) {
  const S = `${width}px`
  const vp = { width, height: width === 390 ? 844 : 900 }
  resetLocal()
  const ids = await makePts()
  const list = (await db.from('cm_stock_zones').select('product_id, display_qty, back_qty, products!inner(sku), cm_kiosks!inner(code)').eq('cm_kiosks.code', 'cm').eq('active', true)).data
  const skus = list.map((z) => z.products.sku).sort()
  const N = skus.length
  ok(N >= 6, 'the local DB lists CM SKUs')
  const prevTotal = new Map(list.map((z) => [z.products.sku, z.display_qty + z.back_qty]))
  // The numbers the PTs type: different from XCMS on purpose for a few SKUs.
  const typed = new Map(skus.map((s, i) => {
    const p = list.find((z) => z.products.sku === s)
    return [s, i % 3 === 0 ? { d: p.display_qty, b: p.back_qty } : { d: (i % 5) + 1, b: i % 4 }]
  }))
  const half = skus.slice(0, Math.floor(N / 2))
  const rest = skus.slice(half.length)

  const ctxA = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 })
  const ctxB = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 })
  const ctxAdmin = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 })
  await ctxAdmin.addCookies(await adminCookies())
  // The first-use walkthrough is covered by the guide test; mark it seen so it doesn't cover the till.
  for (const c of [ctxA, ctxB]) await c.addInitScript(() => { try { localStorage.setItem('cm-guide-walkthrough-seen', '1') } catch {} })
  const pA = await ctxA.newPage(), pB = await ctxB.newPage(), pAd = await ctxAdmin.newPage()
  for (const p of [pA, pB, pAd]) p.setDefaultTimeout(10000)
  const wA = watch(pA), wB = watch(pB), wAd = watch(pAd)

  await check(S, 'till A: sign in; home gate shows Opening count, not Start shift; selling blocked', async () => {
    await signIn(pA, NAME_A, PIN_A)
    await pA.getByTestId('home-not-live').waitFor()
    ok(/opening count first \(0 of \d+ counted\)/i.test(await pA.getByTestId('home-not-live').innerText()), 'not-live banner with progress')
    ok(await pA.getByTestId('home-opening').isEnabled(), 'Opening count enabled')
    ok(await pA.getByRole('button', { name: /Start shift/ }).count() === 0, 'no Start shift while not live')
    for (const b of ['Sell', 'Refill', 'Void', 'Damaged sock', 'Online exchange', 'Restock count']) {
      ok(await pA.getByRole('button', { name: new RegExp(`^${b}`) }).first().isDisabled(), `${b} disabled`)
    }
  })
  await check(S, 'till A: home phone layout', () => phoneChecks(pA, 'home', width))

  await check(S, 'till A: open the count, Back to home, open again; blind list, progress 0 of N', async () => {
    await tap(pA.getByTestId('home-opening'))
    await pA.getByTestId('opening-progress').waitFor()
    await tap(pA.getByRole('button', { name: 'Back' }).first())
    await pA.getByTestId('home-opening').waitFor()
    await tap(pA.getByTestId('home-opening'))
    await pA.getByTestId('opening-progress').waitFor()
    ok((await pA.getByTestId('opening-progress').innerText()) === `0 of ${N} counted`, 'progress 0 of N')
    ok(await lineCount(pA) === N, `all ${N} SKUs listed`)
    for (const s of skus.slice(0, 3)) {
      ok(await pA.getByTestId(`opening-display-${s}`).inputValue() === '', `${s} display box empty`)
      ok(await pA.getByTestId(`opening-back-${s}`).inputValue() === '', `${s} back box empty`)
    }
    const groups = await pA.locator('[data-testid^="opening-group-"]').count()
    ok(groups >= 1, 'grouped by length')
  })
  await check(S, 'till A: count screen phone layout', () => phoneChecks(pA, 'count', width))
  await check(S, 'till A: Help (?) on the count screen opens topic 14, Close', async () => {
    await tap(pA.getByRole('button', { name: /^(Bantuan|Help) \(\?\)$/ }).first())
    await pA.getByText(/Kiraan pembukaan \(hari pertama\)|Opening count \(first day\)/).first().waitFor()
    await tap(pA.getByRole('button', { name: /^(Tutup|Close)$/ }).first())
    await pA.getByTestId('opening-progress').waitFor()
  })

  await check(S, 'till A: search narrows to one SKU, clearing shows all', async () => {
    await tap(pA.getByTestId('opening-search'))
    await pA.getByTestId('opening-search').fill(skus[1])
    await pA.waitForTimeout(150)
    const n = await lineCount(pA)
    ok(n >= 1 && n < N, `search shows ${n}`)
    ok(await pA.getByTestId(`opening-line-${skus[1]}`).isVisible(), 'the searched SKU is shown')
    await pA.getByTestId('opening-search').fill('')
    await pA.waitForTimeout(150)
    ok(await lineCount(pA) === N, 'all back')
  })

  await check(S, 'till A: fill half; one box only is not counted; saved to the server', async () => {
    for (const s of half) {
      await pA.getByTestId(`opening-display-${s}`).fill(String(typed.get(s).d))
      await pA.getByTestId(`opening-back-${s}`).fill(String(typed.get(s).b))
    }
    await pA.getByTestId(`opening-display-${rest[0]}`).fill('3') // back left empty on purpose
    await pA.getByTestId('opening-display-' + rest[1]).fill('-2') // refused: not a whole number ≥ 0
    ok(await pA.getByTestId('opening-display-' + rest[1]).inputValue() !== '-2', 'negative refused in the box')
    await pA.waitForFunction((t) => document.querySelector('[data-testid="opening-progress"]')?.textContent === t, `${half.length} of ${N} counted`, { timeout: 10000 })
    await pA.waitForFunction(() => /saved/i.test(document.querySelector('[data-testid="opening-save-state"]')?.textContent ?? ''), null, { timeout: 15000 })
    // The screen saves as the PT types (debounced): wait for the server draft to catch up.
    let n = 0
    for (let i = 0; i < 40 && n !== half.length; i++) {
      n = Number(psql(`select count(*) from public.cm_opening_draft_lines where kiosk_id = (select id from public.cm_kiosks where code = 'cm') and display is not null and back is not null and confirmed_at is null`))
      if (n !== half.length) await sleep(250)
    }
    ok(n === half.length, `server draft has ${n} complete lines`)
    ok(psql(`select count(*) from public.cm_opening_draft_lines where kiosk_id = (select id from public.cm_kiosks where code = 'cm') and (counted_by_staff is distinct from '${ids[NAME_A]}' or counted_at is null)`) === '0', 'each line keeps who counted it and when')
  })

  await check(S, 'till A: "Not counted yet" filter on shows the rest, off shows all', async () => {
    await tap(pA.getByTestId('opening-filter-empty'))
    await pA.waitForTimeout(150)
    ok(await lineCount(pA) === N - half.length, `filter shows ${await lineCount(pA)}`)
    ok(await pA.getByTestId(`opening-line-${rest[0]}`).isVisible(), 'the one-box SKU is still listed as not counted')
    await tap(pA.getByTestId('opening-filter-empty'))
    await pA.waitForTimeout(150)
    ok(await lineCount(pA) === N, 'all back')
  })

  await check(S, 'till A: Refresh, then a full page reload → the count resumes from the server', async () => {
    await tap(pA.getByTestId('opening-refresh'))
    await pA.waitForTimeout(500)
    ok(await pA.getByTestId(`opening-display-${half[0]}`).inputValue() === String(typed.get(half[0]).d), 'kept after Refresh')
    await pA.reload()
    await pA.getByTestId('home-opening').waitFor({ timeout: 15000 })
    await tap(pA.getByTestId('home-opening'))
    await pA.getByTestId('opening-progress').waitFor()
    ok((await pA.getByTestId('opening-progress').innerText()) === `${half.length} of ${N} counted`, 'progress resumed')
    for (const s of [half[0], half[half.length - 1]]) {
      ok(await pA.getByTestId(`opening-display-${s}`).inputValue() === String(typed.get(s).d), `${s} display resumed`)
      ok(await pA.getByTestId(`opening-back-${s}`).inputValue() === String(typed.get(s).b), `${s} back resumed`)
    }
    ok(await pA.getByTestId(`opening-display-${rest[0]}`).inputValue() === '3', 'a one-box line resumes too')
  })

  await check(S, 'till A: Review with SKUs missing: group totals, missing list, Confirm disabled; back to count', async () => {
    await tap(pA.getByTestId('opening-review'))
    await pA.getByTestId('opening-review-groups').waitFor()
    ok(await pA.getByTestId('opening-missing').isVisible(), 'missing list shown')
    ok((await pA.getByTestId('opening-missing').innerText()).includes(rest[0]), 'lists an empty SKU')
    ok(await pA.getByTestId('opening-confirm').isDisabled(), 'Confirm disabled while SKUs are empty')
    await tap(pA.getByRole('button', { name: 'Back' }).first())
    await pA.getByTestId('opening-progress').waitFor()
  })
  await check(S, 'till A: review phone layout', async () => {
    await tap(pA.getByTestId('opening-review'))
    await pA.getByTestId('opening-review-groups').waitFor()
    return phoneChecks(pA, 'review', width)
  })

  // ── Admin while the PTs count ─────────────────────────────────────────
  await check(S, 'admin: overview banner "Till not live — opening count in progress (x/y)"', async () => {
    await pAd.goto(`${APP}/admin/central-market`)
    await pAd.getByTestId('overview-not-live').waitFor({ timeout: 20000 })
    const t = await pAd.getByTestId('overview-not-live').innerText()
    ok(t.includes(`Till not live — opening count in progress (${half.length}/${N})`), t)
  })
  await check(S, 'admin: Settings → Opening count shows PT draft progress with who counted', async () => {
    await pAd.goto(`${APP}/admin/central-market/settings?tab=opening`)
    await pAd.getByTestId('opening-draft-progress').waitFor({ timeout: 20000 })
    const t = await pAd.getByTestId('opening-draft-progress').innerText()
    ok(t.includes(`${half.length} of ${N} counted`), t)
    ok(t.includes(NAME_A), 'names the PT who counted')
  })
  await check(S, 'admin API refuses a PT session; till API refuses no session', async () => {
    const r = await pA.request.get(`${APP}/api/admin/cm/opening`, { maxRedirects: 0 })
    ok([302, 303, 307, 401, 403].includes(r.status()), `PT on admin API: ${r.status()}`)
    const fresh = await browser.newContext()
    const n = await fresh.request.get(`${APP}/api/cm/opening`)
    ok(n.status() === 401, `no session: ${n.status()}`)
    await fresh.close()
  })

  // ── Second PT on another phone ────────────────────────────────────────
  await check(S, 'till B: another phone sees A\'s numbers and name, fills the rest via the filter', async () => {
    await signIn(pB, NAME_B, PIN_B)
    await tap(pB.getByTestId('home-opening'))
    await pB.getByTestId('opening-progress').waitFor()
    ok((await pB.getByTestId('opening-progress').innerText()) === `${half.length} of ${N} counted`, 'B sees A\'s progress')
    ok(await pB.getByTestId(`opening-display-${half[0]}`).inputValue() === String(typed.get(half[0]).d), 'B sees A\'s number')
    ok((await pB.getByTestId(`opening-line-${half[0]}`).innerText()).includes('Aina'), 'line shows who counted it')
    await tap(pB.getByTestId('opening-filter-empty'))
    for (const s of rest) {
      await pB.getByTestId(`opening-display-${s}`).fill(String(typed.get(s).d))
      await pB.getByTestId(`opening-back-${s}`).fill(String(typed.get(s).b))
    }
    await pB.waitForFunction((t) => document.querySelector('[data-testid="opening-progress"]')?.textContent === t, `${N} of ${N} counted`, { timeout: 10000 })
    await pB.waitForFunction(() => /saved/i.test(document.querySelector('[data-testid="opening-save-state"]')?.textContent ?? ''), null, { timeout: 15000 })
    await tap(pB.getByTestId('opening-filter-empty'))
  })

  await check(S, 'till B: Review → all counted, Confirm → wrong PIN refused → PIN → "The till is live"', async () => {
    await tap(pB.getByTestId('opening-review'))
    await pB.getByTestId('opening-review-groups').waitFor()
    ok(await pB.getByTestId('opening-missing').count() === 0, 'nothing missing')
    ok(await pB.getByTestId('opening-confirm').isEnabled(), 'Confirm enabled')
    // A, on its review screen, refreshes it now that B filled the rest.
    await tap(pA.getByRole('button', { name: 'Back' }).first())
    await tap(pA.getByTestId('opening-refresh'))
    await pA.waitForFunction((t) => document.querySelector('[data-testid="opening-progress"]')?.textContent === t, `${N} of ${N} counted`, { timeout: 10000 })
    await tap(pA.getByTestId('opening-review'))
    await pA.getByTestId('opening-confirm').waitFor()

    await tap(pB.getByTestId('opening-confirm'))
    await pB.getByText('Enter your PIN to confirm the opening count').waitFor()
    wB.expect.push(400)
    await pressPin(pB, '0000')
    await pB.getByText(/wrong pin|incorrect|not right/i).first().waitFor({ timeout: 10000 })
    ok(psql("select baseline_at is null from public.cm_kiosks where code = 'cm'") === 't', 'wrong PIN changed nothing')
    await pressPin(pB, PIN_B)
    await pB.getByTestId('opening-live').waitFor({ timeout: 20000 })
    ok((await pB.getByTestId('opening-live').innerText()) === 'The till is live', 'live')
    ok(psql(`select baseline_by_staff = '${ids[NAME_B]}' from public.cm_kiosks where code = 'cm'`) === 't', 'baseline by B')
  })
  await check(S, 'till B: Start shift → the normal start-shift screen', async () => {
    await tap(pB.getByTestId('opening-start-shift'))
    await pB.getByText(/opening float/i).first().waitFor({ timeout: 15000 })
    ok(await pB.getByTestId('opening-progress').count() === 0, 'left the count')
  })

  await check(S, 'till A: second confirm → "Already done by … Bella at …"; home now offers Start shift', async () => {
    wA.expect.push(409)
    await tap(pA.getByTestId('opening-confirm'))
    await pA.getByText('Enter your PIN to confirm the opening count').waitFor()
    await pressPin(pA, PIN_A)
    await pA.getByTestId('opening-done-before').waitFor({ timeout: 15000 })
    ok(/^Already done by Test PT Opening E2E Bella at /.test(await pA.getByTestId('opening-done-before').innerText()), 'names B')
    await tap(pA.getByRole('button', { name: 'Back to home' }))
    await pA.getByRole('button', { name: /Start shift/ }).first().waitFor({ timeout: 15000 })
    ok(await pA.getByTestId('home-opening').count() === 0, 'Opening count gone')
    ok(await pA.getByTestId('home-not-live').count() === 0, 'not-live banner gone')
  })

  await check(S, 'database: stock moved once, opening adjustments for the differences, Office untouched', async () => {
    let wantAdj = 0
    for (const s of skus) {
      const z = psql(`select z.display_qty || ':' || z.back_qty from public.cm_stock_zones z join public.products p on p.id = z.product_id where z.kiosk_id = (select id from public.cm_kiosks where code = 'cm') and p.sku = '${s}'`)
      ok(z === `${typed.get(s).d}:${typed.get(s).b}`, `${s} zones ${z}`)
      if (typed.get(s).d + typed.get(s).b !== prevTotal.get(s)) wantAdj++
    }
    const adj = Number(psql(`select count(distinct product_id) from public.cm_adjustments where kind = 'opening'`))
    ok(adj >= wantAdj, `opening adjustments ${adj} ≥ ${wantAdj}`)
    ok(psql(`select coalesce(sum(quantity),0) from public.location_stock where location_id = '11111111-0000-4000-8000-000000000002'`)
      === psql(`select coalesce(sum(quantity),0) from public._e2e_opening_ls where location_id = '11111111-0000-4000-8000-000000000002'`), 'Office stock unchanged')
  })

  // ── Admin after the confirm ───────────────────────────────────────────
  await check(S, 'admin: confirmed by Bella; vs previous table; Only differences on/off; CSV', async () => {
    await pAd.goto(`${APP}/admin/central-market/settings?tab=opening`)
    await pAd.getByTestId('opening-confirmed').waitFor({ timeout: 20000 })
    ok((await pAd.getByTestId('opening-confirmed').innerText()).includes(`by ${NAME_B}`), 'by B')
    const rows = () => pAd.locator('[data-testid="opening-vs-table"] tbody tr').count()
    ok(await rows() === N, `table rows ${await rows()}`)
    await tap(pAd.getByTestId('opening-only-diff'))
    const diff = await rows()
    ok(diff < N && diff >= 1, `only differences: ${diff}`)
    await tap(pAd.getByTestId('opening-only-diff'))
    ok(await rows() === N, 'all again')
    const [dl] = await Promise.all([pAd.waitForEvent('download'), tap(pAd.getByRole('link', { name: /csv/i }).first())])
    const fs = await import('node:fs')
    const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^\uFEFF/, '')
    ok(/^sku,.*previous_xcms_total.*opening_total.*difference.*counted_by.*confirmed_by/m.test(csv.split('\n')[0]), `csv header: ${csv.split('\n')[0]}`)
    ok(csv.trim().split('\n').length === N + 1, 'one row per SKU')
    ok(dl.suggestedFilename().startsWith('cm-opening-vs-previous'), dl.suggestedFilename())
    return `${diff} of ${N} SKUs differ`
  })
  await check(S, 'admin: overview banner gone once live', async () => {
    await pAd.goto(`${APP}/admin/central-market`)
    await pAd.waitForLoadState('networkidle')
    ok(await pAd.getByTestId('overview-not-live').count() === 0, 'banner gone')
  })
  await check(S, 'admin settings phone layout (no sideways scroll on the page body)', async () => {
    if (width !== 390) return
    await pAd.goto(`${APP}/admin/central-market/settings?tab=opening`)
    await pAd.getByTestId('opening-confirmed').waitFor()
    ok(!(await pAd.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'sideways scroll')
  })

  await check(S, 'no console errors, no 5xx, only expected 4xx, no XCMS figure in till responses', async () => {
    const all = [...wA.console, ...wB.console, ...wAd.console]
    ok(all.length === 0, `console: ${all.join(' | ')}`)
    const bad = [...wA.bad, ...wB.bad, ...wAd.bad]
    ok(bad.length === 0, `responses: ${bad.join(' | ')}`)
    const leaks = [...wA.leaks, ...wB.leaks]
    ok(leaks.length === 0, `leaks: ${leaks.join(' | ')}`)
  })
  await ctxA.close(); await ctxB.close(); await ctxAdmin.close()
}

const browser = await chromium.launch()
try {
  for (const w of [390, 1280]) await runAt(browser, w)
} finally {
  await browser.close()
  try { resetLocal(); dropSnapshots() } catch (e) { console.error('cleanup:', e.message) }
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed · ${clicks} clicks`)
process.exit(failed.length ? 1 : 0)
