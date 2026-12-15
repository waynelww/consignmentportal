// Full test of the in-till guide and the Central Market till screens, in a real browser.
// Test data only: every /api/cm/* call is mocked (no database), test PTs only, PIN "0000" is a
// dummy that the mock accepts, and nothing is written anywhere.
//
// Run against a built app:  BASE_URL=http://localhost:3101 npx tsx scripts/guides/cm-guide-test.ts
// Writes a pass/fail table to scripts/guides/cm-guide-test-report.md and exits 1 on any failure.
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const { chromium } = createRequire(import.meta.url)('playwright') as { chromium: { launch: (o?: object) => Promise<any> } }

const BASE = process.env.BASE_URL ?? 'http://localhost:3101'
const VIEWPORTS = [
  { label: '390px', width: 390, height: 844 },
  { label: '360px', width: 360, height: 780 },
]

// The guide text, read from the same file the till reads.
const guide = JSON.parse(readFileSync(join(root, 'docs', 'guides', 'cm', 'steps.json'), 'utf8')) as {
  topics: { topic: number; title_en: string; title_bm: string }[]
  steps: { topic: number; text_en: string; text_bm: string }[]
  walkthrough: { title_en: string; title_bm: string }[]
}
const topicTitle = (n: number, lang: 'bm' | 'en') => guide.topics.find((t) => t.topic === n)![lang === 'en' ? 'title_en' : 'title_bm']
const stepCount = (n: number) => guide.steps.filter((s) => s.topic === n).length

// ---- results -------------------------------------------------------------------------------
type Row = { area: string; check: string; viewport: string; status: 'PASS' | 'FAIL'; detail: string }
const rows: Row[] = []
function record(area: string, check: string, viewport: string, ok: boolean, detail = '') {
  rows.push({ area, check, viewport, status: ok ? 'PASS' : 'FAIL', detail })
}

// ---- mock till API ----------------------------------------------------------------------------
type Mode = { openShift: boolean; owner: 'me' | 'other'; testMode: boolean; firstOfDay: boolean; live: boolean }
const STAFF = [
  { id: 's1', name: 'Test PT Amira', is_test: true },
  { id: 's2', name: 'Test PT Ben', is_test: true },
]
const TILE = (id: string, sku: string, name: string, category: string, price: number, inStock = true) => ({
  id, product_id: id, sku, name, price, image_url: `/mock-photos/${sku}.svg`, barcode: null, category,
  is_pair: true, is_patch: false, design: false, stock_per_unit: 1, unlimited: false, in_stock: inStock,
})
const TILES = [
  TILE('p-a18', 'A18', 'Plain Series - Ankle - Grey Black', 'ankle', 12.9),
  TILE('p-a27', 'A27', 'Plain Series - Ankle - Classic Black', 'ankle', 12.9),
  TILE('p-h6', 'H6', 'Plain Series - Half - Ivory', 'half', 13.9),
  TILE('p-k1', 'K1', 'Plain Series - For Kids - Blue', 'kids', 11.99, false),
]
const ZONES = TILES.map((t) => ({ product_id: t.product_id, sku: t.sku, name: t.name, category: t.category, price: t.price, image_url: t.image_url, barcode: null, active: true, par: 6 }))
const CATALOG = {
  tiles: TILES,
  zones: ZONES,
  below_par: [{ product_id: 'p-a27', sku: 'A27', name: 'Plain Series - Ankle - Classic Black', image_url: '/mock-photos/A27.svg', par: 6 }],
  discounts: [],
  returnable: ZONES.map(({ product_id, sku, name, category, image_url }) => ({ product_id, sku, name, image_url, category })),
}

function stateOf(m: Mode) {
  const owner = m.owner === 'me' ? STAFF[0]! : STAFF[1]!
  const shift = m.openShift
    ? { id: 'sh-1', staff_id: owner.id, staff_name: owner.name, opening_float: 200, started_at: new Date().toISOString(), mine: m.owner === 'me', helpers: [] }
    : null
  return {
    staff: STAFF[0], test_mode: m.testMode, live: m.live, default_float: 200, first_of_day: m.firstOfDay,
    device_pts: [], open_shift: shift, handover: null,
    today: { business_day: '2026-12-15', sales_count: 0, total: 0, cash: 0, card: 0, qr: 0, voided_count: 0 },
  }
}

const END_RESPONSE = {
  shift_id: 'sh-1', cash_expected: 200, cash_counted: 200, card_expected: 0, card_terminal_total: 0, qr_total: 0,
  when_label: 'Today', pt_name: 'Test PT Amira', display: [], back: [], all_tally: true, is_test: true,
  business_day: '2026-12-15', closed_day: true,
  cash_breakdown: { '100': 0, '50': 0, '20': 0, '10': 1, '5': 0, '1': 190, '0.5': 0, '0.2': 0, '0.1': 0, '0.05': 0 },
}

const SVG = (sku: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#d6dde3"/><text x="100" y="110" font-size="30" text-anchor="middle" fill="#334">${sku} TEST</text></svg>`

async function mockTill(page: any, mode: Mode, failures: { log: string[] }) {
  await page.route('**/mock-photos/**', (route: any) => {
    const sku = new URL(route.request().url()).pathname.split('/').pop()!.replace('.svg', '')
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG(sku) })
  })
  await page.route('**/api/cm/**', async (route: any) => {
    const req = route.request()
    const p = new URL(req.url()).pathname
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    failures.log.push(`${req.method()} ${p}`)
    if (p === '/api/cm/staff') return json({ staff: STAFF })
    if (p === '/api/cm/state') return json(stateOf(mode))
    if (p === '/api/cm/catalog') return json(CATALOG)
    if (p === '/api/cm/login') {
      const body = JSON.parse(req.postData() ?? '{}')
      const who = STAFF.find((s) => s.id === body.staff_id) ?? STAFF[0]
      return json({ ok: true, staff: who })
    }
    if (p === '/api/cm/logout') return json({ ok: true })
    if (p === '/api/cm/shift/open') { mode.openShift = true; mode.firstOfDay = false; mode.owner = 'me'; return json({ ok: true, shift_id: 'sh-1' }) }
    if (p === '/api/cm/shift/handover') { mode.openShift = false; return json(END_RESPONSE) }
    if (p === '/api/cm/handover/start') return json({ handover_id: 'h-1', short_code: 'TEST23', expires_at: new Date(Date.now() + 600000).toISOString(), is_test: true, token_path: '/cm/handover/TESTTOKEN' })
    if (p === '/api/cm/handover/status') return json({ handover_id: 'h-1', state: 'waiting', is_test: true, expires_at: new Date(Date.now() + 600000).toISOString(), round: 1, kind: 'spot', incoming_name: null, recount: null, handed_over_to: null, result: null })
    if (p === '/api/cm/handover/cancel') return json({ ok: true, state: 'cancelled' })
    if (p === '/api/cm/handover/join') {
      return json({ handover_id: 'h-1', state: 'checking', is_test: true, outgoing_name: 'Test PT Ben', expires_at: new Date(Date.now() + 600000).toISOString(), round: 1, kind: 'spot', cash_mode: 'total', cash_required: true, lines: ZONES.slice(0, 3).map(({ product_id, sku, name, category, image_url }) => ({ product_id, sku, name, category, image_url })), you_submitted: false })
    }
    if (p === '/api/cm/handover/check') {
      return json({ handover_id: 'h-1', state: 'checking', is_test: true, outgoing_name: 'Test PT Ben', expires_at: new Date(Date.now() + 600000).toISOString(), round: 1, kind: 'spot', cash_mode: 'total', cash_required: true, lines: [], you_submitted: false })
    }
    return json({ ok: true, sale_id: 'sale-1', sale_no: 1, total: 12.9 })
  })
}

// ---- page helpers ------------------------------------------------------------------------------
type Ctx = { page: any; context: any; vp: string; mode: Mode; log: string[] }

async function newTill(browser: any, vp: (typeof VIEWPORTS)[number], opts: { seen?: boolean; lang?: 'bm' | 'en'; mode?: Partial<Mode>; handoverToken?: boolean } = {}): Promise<Ctx> {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2 })
  const seen = opts.seen ?? true
  const lang = opts.lang ?? 'bm'
  await context.addInitScript(({ seen, lang }: { seen: boolean; lang: string }) => {
    try {
      // Set the starting state once per tab only, so a reload keeps what the guide saved.
      if (sessionStorage.getItem('cm-test-init')) return
      sessionStorage.setItem('cm-test-init', '1')
      if (seen) localStorage.setItem('cm-guide-walkthrough-seen', '1')
      localStorage.setItem('cm-guide-lang', lang)
    } catch { /* blocked storage is part of what we test elsewhere */ }
  }, { seen, lang })
  const page = await context.newPage()
  const mode: Mode = { openShift: false, owner: 'me', testMode: false, firstOfDay: true, live: true, ...opts.mode }
  const log: string[] = []
  await mockTill(page, mode, { log })
  return { page, context, vp: vp.label, mode, log }
}

/** Sign in as Test PT Amira (dummy PIN "0000"). */
async function signIn(c: Ctx) {
  await c.page.goto(`${BASE}/cm`, { waitUntil: 'networkidle' })
  await c.page.getByRole('button', { name: new RegExp(STAFF[0]!.name) }).click()
  for (const d of ['0', '0', '0', '0']) await c.page.getByRole('button', { name: d, exact: true }).click()
  await c.page.getByRole('button', { name: /Sell|Start shift|Handover|Log out/ }).first().waitFor({ timeout: 10000 })
}

const HELP_NAME = /^(Bantuan|Help) \(\?\)$/
// The topmost Help button is the last one in the page when screens are stacked.
async function helpButton(page: any) { return page.getByRole('button', { name: HELP_NAME }).last() }

/** Click Help and wait for its sheet; retries in case the page is still hydrating. */
async function openHelp(page: any) {
  for (let i = 0; i < 3; i++) {
    await (await helpButton(page)).click()
    try { await page.waitForSelector('[role=dialog]', { timeout: 3000 }); return } catch { /* retry */ }
  }
  await page.waitForSelector('[role=dialog]', { timeout: 5000 })
}

/** Type a test count into every SKU box: the first box for a SKU is DISPLAY, the second is BACK. */
async function fillEveryCount(page: any) {
  const boxes = page.locator('input[aria-label^="Count "]')
  const names: string[] = await boxes.evaluateAll((els: any[]) => els.map((e) => e.getAttribute('aria-label') ?? ''))
  const seen = new Set<string>()
  for (let i = 0; i < names.length; i++) {
    if (!/^Count [A-Z]{1,2}\d+$/.test(names[i])) continue
    await boxes.nth(i).fill(seen.has(names[i]) ? '2' : '6')
    seen.add(names[i])
  }
}

/** Topic pictures and steps: the topic Help opened (already checked by title) has every step and every picture loaded. */
async function picturesCheck(c: Ctx, area: string, topic: number) {
  await openHelp(c.page)
  const lis = await c.page.locator('[role=dialog] ol > li').count()
  await c.page.waitForFunction(() => Array.from(document.querySelectorAll('[role=dialog] ol img')).every((i: any) => i.complete), null, { timeout: 8000 }).catch(() => {})
  const loaded = await c.page.locator('[role=dialog] ol img').evaluateAll((els: any[]) => els.filter((e) => e.complete && e.naturalWidth > 0).length)
  record(area, `topic ${topic} shows its ${stepCount(topic)} steps and pictures`, c.vp, lis === stepCount(topic) && loaded === lis && lis > 0, `${lis} steps, ${loaded} pictures loaded`)
  await c.page.locator('[role=dialog] button[aria-label="Tutup"], [role=dialog] button[aria-label="Close"]').first().click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 })
}

/** Blind count: every DISPLAY box starts empty, shows only a grey "target" hint, and submit stays blocked. */
async function blindCountCheck(c: Ctx, area: string, submitName: RegExp | null) {
  // SKU boxes only ("Count A27"): the first box for each SKU is DISPLAY, the second (end of day) is BACK.
  // Cash boxes ("Count of RM 10") are not part of this check.
  const rows: { name: string; value: string; hint: string }[] = await c.page.locator('input[aria-label^="Count "]')
    .evaluateAll((els: any[]) => els.map((e) => ({ name: e.getAttribute('aria-label') ?? '', value: e.value, hint: e.placeholder })))
  const seen = new Set<string>()
  const display = rows.filter((r) => /^Count [A-Z]{1,2}\d+$/.test(r.name) && !seen.has(r.name) && seen.add(r.name))
  const n = display.length
  record(area, `every DISPLAY box starts empty (${n} boxes)`, c.vp, n > 0 && display.every((r) => r.value === ''), display.filter((r) => r.value !== '').map((r) => r.name).join(',') || 'all blank')
  record(area, 'each DISPLAY box shows a grey "target" hint', c.vp, n > 0 && display.every((r) => /^target \d+$/.test(r.hint)), display.slice(0, 3).map((r) => r.hint).join(' | '))
  const submit = submitName ? c.page.getByRole('button', { name: submitName }) : c.page.locator('div.fixed.bottom-0 button').last()
  const disabled = await submit.isDisabled()
  record(area, 'submit stays disabled while boxes are blank', c.vp, disabled, '')
}

/** Overflow, button sizes and cover, measured on the page as it is now.
 *  guideSmall: guide controls (Help button, sheet buttons) under 40 px. tillSmall: the till's own buttons under 40 px.
 *  guideCovered: a guide control on top of a till button (only the guide is in scope for the cover rule). */
const PROBE_JS = `(() => {
    const doc = document.documentElement
    const overflowX = doc.scrollWidth - doc.clientWidth
    const dialog = document.querySelector('[role=dialog]')
    const dialogOverflow = dialog ? dialog.scrollWidth - dialog.clientWidth : 0
    const isHelp = (el) => !!el && el.getAttribute('aria-label') === 'Bantuan (?)'
    const guideSmall = []
    const tillSmall = []
    const guideCovered = []
    const btns = Array.from(document.querySelectorAll('button'))
    for (const b of btns) {
      const r = b.getBoundingClientRect()
      if (r.width === 0 || r.height === 0 || b.disabled) continue
      const style = getComputedStyle(b)
      if (style.visibility === 'hidden' || style.display === 'none') continue
      const label = (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40)
      const inGuide = isHelp(b) || !!(dialog && dialog.contains(b))
      if (r.height < 40 || r.width < 40) (inGuide ? guideSmall : tillSmall).push(\`\${label} \${Math.round(r.width)}x\${Math.round(r.height)}\`)
      // Cover: a guide control sitting on this till button while the guide is closed.
      if (!dialog && !inGuide && r.bottom > 0 && r.top < innerHeight) {
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        if (hit && !b.contains(hit) && (isHelp(hit) || hit.closest('[role=dialog]'))) guideCovered.push(label)
      }
    }
    return { overflowX, dialogOverflow, guideSmall, tillSmall, guideCovered }
  })()`

async function layoutProbe(page: any) {
  return page.evaluate(PROBE_JS)
}

/** Standard checks on the screen on show, recorded under one area. */
async function checkScreen(c: Ctx, area: string, expectTopic: number | null, lang: 'bm' | 'en' = 'bm') {
  const probe = await layoutProbe(c.page)
  record(area, 'no horizontal overflow', c.vp, probe.overflowX <= 1, `overflow ${probe.overflowX}px`)
  record(area, 'guide buttons at least 40 px', c.vp, probe.guideSmall.length === 0, probe.guideSmall.slice(0, 6).join('; ') || 'ok')
  record(area, 'guide closed: no guide control covers a till button', c.vp, probe.guideCovered.length === 0, probe.guideCovered.slice(0, 4).join('; ') || 'ok')
  record('Till buttons (existing till UI, not changed)', `${area}: buttons at least 40 px`, c.vp, probe.tillSmall.length === 0, probe.tillSmall.slice(0, 6).join('; ') || 'ok')

  const help = await helpButton(c.page)
  const hb = await help.boundingBox()
  record(area, 'Help (?) button in the top bar, 40 px', c.vp, !!hb && hb.width >= 40 && hb.height >= 40 && hb.y < 120, hb ? `${Math.round(hb.width)}x${Math.round(hb.height)} at y ${Math.round(hb.y)}` : 'missing')

  await help.click()
  await c.page.waitForSelector('[role=dialog]', { timeout: 5000 })
  const dlgTitle = await c.page.locator('[role=dialog] h2').first().innerText()
  if (expectTopic) {
    const want = topicTitle(expectTopic, lang)
    record(area, `Help opens topic ${expectTopic} for this screen`, c.vp, dlgTitle === want, `got "${dlgTitle}"`)
    const lis = await c.page.locator('[role=dialog] ol > li').count()
    record(area, `topic ${expectTopic} lists its ${stepCount(expectTopic)} steps`, c.vp, lis === stepCount(expectTopic), `${lis} listed`)
  } else {
    record(area, 'Help opens the topic list on Home', c.vp, (await c.page.getByText(lang === 'en' ? 'Pick a topic' : 'Pilih topik').count()) > 0, '')
  }
  const sheetProbe = await layoutProbe(c.page)
  record(area, 'help sheet: no overflow, buttons 40 px', c.vp, sheetProbe.dialogOverflow <= 1 && sheetProbe.guideSmall.length === 0, `dialog overflow ${sheetProbe.dialogOverflow}px; small: ${sheetProbe.guideSmall.slice(0, 3).join('; ') || 'none'}`)
  await c.page.locator(`[role=dialog] button[aria-label="${lang === 'en' ? 'Close' : 'Tutup'}"]`).first().click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 })
  record(area, 'help closes with its own Close button', c.vp, true, '')

  // The same screen in English: same topic, English title and steps, then back to Malay.
  await openHelp(c.page)
  await c.page.locator('[role=dialog] button', { hasText: /^EN$/ }).click()
  const enTitle = await c.page.locator('[role=dialog] h2').first().innerText()
  if (expectTopic) {
    const want = topicTitle(expectTopic, 'en')
    record(area, `Help in English opens topic ${expectTopic}`, c.vp, enTitle === want, `got "${enTitle}"`)
    const enSteps = await c.page.locator('[role=dialog] ol > li').count()
    record(area, `Help in English lists its ${stepCount(expectTopic)} steps`, c.vp, enSteps === stepCount(expectTopic), `${enSteps} listed`)
  } else {
    record(area, 'Help in English shows the topic list', c.vp, (await c.page.getByText('Pick a topic', { exact: true }).count()) > 0, enTitle)
  }
  await c.page.locator('[role=dialog] button', { hasText: /^BM$/ }).click()
  await c.page.locator('[role=dialog] button[aria-label="Tutup"]').first().click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 })
}

/** Every topic from the list: open it, check it has steps and its pictures load, go back. */
async function openEveryTopic(c: Ctx, area: string) {
  await openHelp(c.page)
  // On the sign-in screen Help opens topic 1 directly; go to the topic list first.
  if ((await c.page.getByRole('button', { name: 'Semua topik' }).count()) > 0) {
    await c.page.getByRole('button', { name: 'Semua topik' }).click()
  }
  // The list holds every topic and no test-mode topic (part-timers do not get it), in both languages.
  for (const lang of ['bm', 'en'] as const) {
    if (lang === 'en') await c.page.getByRole('button', { name: 'EN', exact: true }).click()
    if (lang === 'bm' && (await c.page.getByRole('button', { name: 'Semua topik' }).count()) > 0) {
      await c.page.getByRole('button', { name: 'Semua topik' }).click()
    }
    if (lang === 'en' && (await c.page.getByRole('button', { name: 'All topics' }).count()) > 0) {
      await c.page.getByRole('button', { name: 'All topics' }).click()
    }
    const present: number[] = []
    for (const t of guide.topics) {
      if ((await c.page.locator('[role=dialog] button', { hasText: topicTitle(t.topic, lang) }).count()) > 0) present.push(t.topic)
    }
    const testTopicShown = (await c.page.locator('[role=dialog] button', { hasText: lang === 'en' ? 'Test mode' : 'Mod ujian' }).count()) > 0
    record(area, `topic list (${lang.toUpperCase()}) shows all ${guide.topics.length} topics and no test-mode topic`, c.vp,
      present.length === guide.topics.length && !testTopicShown && guide.topics.length === 12,
      `${present.length}/${guide.topics.length} listed; test-mode topic shown: ${testTopicShown}`)
    if (lang === 'en') await c.page.getByRole('button', { name: 'BM', exact: true }).click()
  }
  for (const t of guide.topics) {
    const title = topicTitle(t.topic, 'bm')
    await c.page.locator('[role=dialog] button', { hasText: title }).first().click()
    await c.page.waitForSelector('[role=dialog] ol > li')
    await c.page.waitForFunction(() => Array.from(document.querySelectorAll('[role=dialog] ol img')).every((i: any) => i.complete), null, { timeout: 8000 }).catch(() => {})
    const lis = await c.page.locator('[role=dialog] ol > li').count()
    const imgs = await c.page.locator('[role=dialog] ol img').evaluateAll((els: HTMLImageElement[]) => els.map((e) => e.complete && e.naturalWidth > 0))
    const ok = lis === stepCount(t.topic) && imgs.length === lis && imgs.every(Boolean)
    record(area, `open topic ${t.topic} (${stepCount(t.topic)} steps, pictures load)`, c.vp, ok, `${lis} steps, ${imgs.filter(Boolean).length}/${imgs.length} pictures`)
    await c.page.getByRole('button', { name: 'Semua topik' }).click()
    await c.page.waitForSelector('[role=dialog] button')
  }
  await c.page.locator('[role=dialog] button[aria-label="Tutup"]').first().click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached' })
}

/** BM | EN switch inside the guide, and that it is remembered after reload. Checks the visible heading text. */
async function languageCheck(c: Ctx, area: string) {
  const headingEn = 'Pick a topic'
  const headingBm = 'Pilih topik'
  await openHelp(c.page)
  await c.page.locator('[role=dialog] button', { hasText: /^EN$/ }).click()
  const en = await c.page.getByText(headingEn, { exact: true }).count() + await c.page.getByRole('button', { name: 'All topics' }).count()
  record(area, 'EN switch changes the guide text', c.vp, en > 0, '')
  await c.page.locator('[role=dialog] button', { hasText: /^BM$/ }).click()
  const bm = await c.page.getByText(headingBm, { exact: true }).count() + await c.page.getByRole('button', { name: 'Semua topik' }).count()
  record(area, 'BM switch changes the guide text back', c.vp, bm > 0, '')
  await c.page.locator('[role=dialog] button', { hasText: /^EN$/ }).click()
  await c.page.locator('[role=dialog] button[aria-label="Close"]').first().click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached' })
  await c.page.reload({ waitUntil: 'networkidle' })
  await openHelp(c.page)
  const kept = await c.page.getByText(headingEn, { exact: true }).count() + await c.page.getByRole('button', { name: 'All topics' }).count()
  record(area, 'language choice is remembered after reload', c.vp, kept > 0, '')
  // Back to BM for the rest of the run (the guide saves the choice itself).
  await c.page.locator('[role=dialog] button', { hasText: /^BM$/ }).click()
  await c.page.locator('[role=dialog] button[aria-label="Tutup"], [role=dialog] button[aria-label="Close"]').first().click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached' })
}

/** Walkthrough: Next to the end (Done), then Skip, then reopen from Help. */
async function walkthroughChecks(c: Ctx, area: string) {
  const help = await helpButton(c.page)
  await help.click()
  await c.page.waitForSelector('[role=dialog]')
  await c.page.getByRole('button', { name: 'Cara guna till' }).click()
  await c.page.waitForSelector('[role=dialog]')
  for (let i = 0; i < guide.walkthrough.length; i++) {
    const title = guide.walkthrough[i]!.title_bm
    const shown = await c.page.locator('[role=dialog] h2').first().innerText()
    record(area, `walkthrough card ${i + 1} shows "${title}"`, c.vp, shown === title, `got "${shown}"`)
    const last = i === guide.walkthrough.length - 1
    await c.page.getByRole('button', { name: last ? 'Siap' : 'Seterusnya' }).click()
  }
  await c.page.waitForSelector('[role=dialog]', { state: 'detached' })
  record(area, 'walkthrough: Next to the end, then Done closes it', c.vp, true, '')

  await (await helpButton(c.page)).click()
  await c.page.getByRole('button', { name: 'Cara guna till' }).click()
  await c.page.waitForSelector('[role=dialog]')
  await c.page.getByRole('button', { name: 'Langkau' }).click()
  await c.page.waitForSelector('[role=dialog]', { state: 'detached' })
  record(area, 'walkthrough reopens from Help and Skip closes it', c.vp, true, '')
}

async function run() {
  const browser = await chromium.launch()
  try {
    for (const vp of VIEWPORTS) {
      // ---- 1. Login screen, help, languages, the first-time walkthrough ----
      {
        const c = await newTill(browser, vp, { seen: false })
        const errors: string[] = []
        c.page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()) })
        c.page.on('pageerror', (e: any) => errors.push(String(e)))
        c.page.on('response', (r: any) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`) })
        c.page.on('requestfailed', (r: any) => errors.push(`failed ${r.url()}`))
        await c.page.goto(`${BASE}/cm`, { waitUntil: 'networkidle' })
        await checkScreen(c, '1 Sign-in screen', 1)
        await languageCheck(c, '1 Sign-in screen')
        await openEveryTopic(c, '1 Topics')
        await walkthroughChecks(c, '1 Walkthrough')

        // First sign-in on this phone shows the walkthrough once, then it is not shown again.
        // Clear the seen flag (the walkthrough checks above set it) and sign in from the start.
        await c.page.evaluate(() => localStorage.removeItem('cm-guide-walkthrough-seen'))
        await c.page.reload({ waitUntil: 'networkidle' })
        await c.page.getByRole('button', { name: new RegExp(STAFF[0]!.name) }).click()
        for (const d of ['0', '0', '0', '0']) await c.page.getByRole('button', { name: d, exact: true }).click()
        await c.page.waitForSelector('[role=dialog]', { timeout: 10000 })
        const firstTitle = await c.page.locator('[role=dialog] h2').first().innerText()
        record('1 First sign-in', 'walkthrough opens by itself on the first sign-in', c.vp, firstTitle === guide.walkthrough[0]!.title_bm, `got "${firstTitle}"`)
        for (let i = 0; i < 2; i++) await c.page.getByRole('button', { name: 'Seterusnya' }).click()
        await c.page.getByRole('button', { name: 'Langkau' }).click()
        await c.page.waitForSelector('[role=dialog]', { state: 'detached' })
        record('1 First sign-in', 'Skip mid-way closes the walkthrough', c.vp, true, '')
        await c.page.waitForSelector('button:has-text("Sell")')
        await c.page.reload({ waitUntil: 'networkidle' })
        await c.page.waitForSelector('button:has-text("Sell")')
        await c.page.waitForTimeout(1000)
        record('1 First sign-in', 'walkthrough does not come back after it was seen', c.vp, (await c.page.locator('[role=dialog]').count()) === 0, '')

        record('1 Console and network', 'no console errors, failed requests or HTTP errors on the sign-in flow', c.vp, errors.length === 0, errors.slice(0, 5).join(' | ') || 'none')
        await c.context.close()
      }

      // ---- 2. Till screens (owner of an open shift, Home and every screen) ----
      {
        const c = await newTill(browser, vp, { mode: { openShift: true, owner: 'me', firstOfDay: false } })
        const errors: string[] = []
        c.page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()) })
        c.page.on('pageerror', (e: any) => errors.push(String(e)))
        c.page.on('response', (r: any) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`) })
        c.page.on('requestfailed', (r: any) => errors.push(`failed ${r.url()}`))
        await signIn(c)

        await checkScreen(c, '2 Home (owner)', null)
        await languageCheck(c, '2 Home (owner)')

        // Sell, cart and payment.
        await c.page.getByRole('button', { name: 'Sell', exact: true }).click()
        await c.page.getByRole('button', { name: 'Scan barcode' }).waitFor()
        await checkScreen(c, '3 Sell', 3)
        await c.page.getByRole('button', { name: /A18/ }).first().click()
        await c.page.getByRole('button', { name: /View cart/ }).click()
        // The cart is a full screen stacked over Sell; its own Help and Back are the last ones in the page.
        await checkScreen(c, '3 Cart', 3)
        await c.page.getByRole('button', { name: /^Pay / }).click()
        await c.page.getByRole('button', { name: 'Complete sale' }).waitFor()
        record('3 Payment', 'payment sheet opens', c.vp, true, '')
        await c.page.getByRole('button', { name: 'Exact' }).first().click().catch(() => {})
        await c.page.getByRole('button', { name: 'Complete sale' }).click().catch(() => {})
        await c.page.getByRole('button', { name: 'New sale' }).waitFor({ timeout: 8000 }).catch(() => {})
        record('3 Payment', 'complete a cash sale (mock accepts)', c.vp, (await c.page.getByRole('button', { name: 'New sale' }).count()) > 0, '')
        await c.page.getByRole('button', { name: 'New sale' }).click().catch(() => {})
        await c.page.getByRole('button', { name: '← Home' }).click()

        // Refill, Void, Damaged sock, Online exchange.
        await c.page.getByRole('button', { name: /^Refill/ }).click()
        await checkScreen(c, '5 Refill', 5)
        await c.page.getByRole('button', { name: 'Back' }).first().click()

        await c.page.getByRole('button', { name: /^Void/ }).click()
        await checkScreen(c, '4 Void', 4)
        await c.page.getByRole('button', { name: 'Back' }).first().click()

        await c.page.getByRole('button', { name: /^Damaged sock/ }).click()
        await checkScreen(c, '6 Damaged sock', 6)
        await c.page.getByRole('button', { name: 'Back' }).first().click()

        await c.page.getByRole('button', { name: /^Online exchange/ }).click()
        await checkScreen(c, '7 Online exchange', 7)
        await c.page.getByRole('button', { name: 'Back' }).first().click()

        // Sync list (no help button on the sheet; the Home help covers topic 8 by its list).
        await c.page.getByRole('button', { name: /^Sync list/ }).click()
        await c.page.getByText('Waiting to sync').first().waitFor()
        record('8 Sync list', 'Sync list sheet opens', c.vp, true, '')
        await c.page.locator('button[aria-label="Close"]').last().click()
        await c.page.getByText('Waiting to sync').first().waitFor({ state: 'detached' })

        // Handover (outgoing): count, share screen, then cancel.
        await c.page.getByRole('button', { name: /^Handover/ }).click()
        await checkScreen(c, '9 Hand over (outgoing) opens 9A', 9)
        await picturesCheck(c, '9 Hand over pictures', 9)
        await blindCountCheck(c, '9 Handover (outgoing)', /^Count DISPLAY/)
        await c.page.getByRole('button', { name: 'Back' }).first().click().catch(() => {})

        // End of day: count, submit, result.
        await c.page.getByRole('button', { name: /^End of day/ }).click()
        await checkScreen(c, '12 End of day', 12)
        await blindCountCheck(c, '11 End of day', /^Count every SKU/)
        await fillEveryCount(c.page)
        await c.page.locator('[aria-label="More RM 10"]').first().click()
        await c.page.getByLabel(/Card terminal settlement total/).fill('10.00')
        await c.page.getByRole('button', { name: /^Submit and close the day/ }).click()
        // The shift result shows after the day is closed; Help on that screen, then Done.
        await c.page.getByRole('button', { name: 'Done', exact: true }).first().waitFor({ timeout: 10000 })
        await checkScreen(c, '12 Shift result (after end of day)', 12)
        await c.page.getByRole('button', { name: 'Done', exact: true }).first().click()

        record('1 Console and network', 'no console errors, failed requests or HTTP errors on the till', c.vp, errors.length === 0, errors.slice(0, 5).join(' | ') || 'none')
        await c.context.close()
      }

      // ---- 3. Screens that need another state: no shift, not on shift, test mode, handover in ----
      {
        const c = await newTill(browser, vp, { mode: { openShift: false, owner: 'me', firstOfDay: true } })
        await signIn(c)
        await checkScreen(c, '2 Start shift (no shift open)', null)
        await c.page.getByRole('button', { name: /^Start shift/ }).click()
        await c.page.getByRole('button', { name: /Start shift · float/ }).waitFor()
        await checkScreen(c, '2 Start shift screen', 2)
        await c.context.close()
      }
      {
        const c = await newTill(browser, vp, { mode: { openShift: true, owner: 'other', firstOfDay: false } })
        await signIn(c)
        await checkScreen(c, '11 This is <name>\'s shift', 11)
        await c.context.close()
      }
      {
        const c = await newTill(browser, vp, { mode: { openShift: true, owner: 'me', firstOfDay: false, testMode: true } })
        await signIn(c)
        const banner = await c.page.getByText('TEST MODE — nothing is real').count()
        record('Test mode (team only)', 'orange TEST MODE banner shows, as before', c.vp, banner > 0, '')
        await checkScreen(c, 'Test mode (team only): Home', null)
        await c.page.getByRole('button', { name: /^Sell/ }).click()
        await checkScreen(c, 'Test mode (team only): Sell', 3)
        await c.context.close()
      }
      {
        const c = await newTill(browser, vp, { seen: true, mode: { openShift: false } })
        const pageHandover = `${BASE}/cm/handover/TESTTOKEN`
        await c.page.goto(pageHandover, { waitUntil: 'networkidle' })
        // Before sign-in the incoming screen opens 9B (Take over), not 9A.
        await checkScreen(c, '10 Take over (incoming, before sign-in)', 10)
        await picturesCheck(c, '10 Take over pictures', 10)
        await c.page.getByRole('button', { name: new RegExp(STAFF[0]!.name) }).click()
        for (const d of ['0', '0', '0', '0']) await c.page.getByRole('button', { name: d, exact: true }).click()
        // Signed in on the incoming screen, still counting: Help still opens 9B.
        await c.page.getByText('Check the handover', { exact: false }).first().waitFor({ timeout: 10000 }).catch(() => {})
        await checkScreen(c, '10 Take over (incoming, signed in)', 10)
        await c.context.close()
      }
    }
  } finally {
    await browser.close()
  }

  // ---- report -------------------------------------------------------------------------------
  const failed = rows.filter((r) => r.status === 'FAIL')
  const md = [
    '# Central Market till guide: test results',
    '',
    `Run ${new Date().toISOString()} against ${BASE}. Viewports: ${VIEWPORTS.map((v) => v.label).join(', ')}.`,
    `Result: ${rows.length - failed.length} PASS, ${failed.length} FAIL.`,
    '',
    '| # | Area | Check | Viewport | Result | Detail |',
    '|---|---|---|---|---|---|',
    ...rows.map((r, i) => `| ${i + 1} | ${r.area} | ${r.check} | ${r.viewport} | ${r.status} | ${r.detail.replace(/\|/g, '/')} |`),
    '',
  ].join('\n')
  writeFileSync(join(here, 'cm-guide-test-report.md'), md)
  console.log(`${rows.length - failed.length} PASS, ${failed.length} FAIL (report: scripts/guides/cm-guide-test-report.md)`)
  for (const f of failed) console.log(`FAIL [${f.viewport}] ${f.area}: ${f.check} :: ${f.detail}`)
  process.exit(failed.length ? 1 : 0)
}

run().catch((e) => { console.error(e); process.exit(2) })
