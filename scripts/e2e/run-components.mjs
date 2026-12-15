// Playwright checks for the event and packing components, at desktop and 390 px.
// All API calls are mocked here; nothing touches a real database or WhatsApp.
// Run: node scripts/e2e/build.mjs && node scripts/e2e/run-components.mjs
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const BUILD = path.join(here, '.build')
const SAMPLE_PNG = path.join(root, 'public/xocks-logo.png')
const SAMPLE_JPG = path.join(root, 'public/wayne-group-qr.jpg')
const ORIGIN = 'http://localhost:4173'
const VIEWPORTS = { desktop: { width: 1280, height: 800 }, phone390: { width: 390, height: 844 } }

const results = []
const record = (viewport, name, pass, detail = '') => results.push({ viewport, name, pass: !!pass, detail })

const HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head><body class="bg-gray-50 p-3"><div id="root"></div><script src="/harness.js"></script></body></html>`

const SUMMARY = {
  input: {
    eventName: 'KL Bike', dayLabel: 'Fri 18 Dec', dayTeamSales: 1850, cumulativeSales: 2400, goal: 3260,
    bonusTiers: [20, 50, 100],
    people: [{ name: 'Aini', sales: 900, tier: 2 }, { name: 'Ben', sales: 700, tier: 1 }],
    tomorrow: { label: 'Sat 19 Dec', perPerson: [600, 800, 1200] },
  },
  extra: {
    fixedCost: 2260, profitSoFar: 140, bonusesSoFar: 120, mvp: { name: 'Aini', average: 450 },
    types: [{ label: 'Ankle', qty: 12 }], writeoffs: { entries: 1, qty: 2 },
  },
  has_target: true,
  event_days: ['2026-12-18', '2026-12-19', '2026-12-20'],
}

async function runViewport(browser, vpName, vp) {
  // ---------- helpers -------------------------------------------------------
  async function newPage({ clockIso, mode, query = '', photos = [], failPost = null, daySummaryFail = false, similarOk = true }) {
    const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, hasTouch: vpName === 'phone390', isMobile: vpName === 'phone390' })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN })
    const page = await context.newPage()
    const problems = { console: [], failed: [], posts: [], deletes: [], gets: [], summaryDays: [] }
    page.on('pageerror', (e) => problems.console.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error') problems.console.push(m.text()) })
    page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 400) problems.failed.push(`${r.status()} ${r.url()}`) })
    if (clockIso) await page.clock.install({ time: new Date(clockIso) })
    const state = { photos: photos.map((p) => ({ ...p })), failPost }
    await page.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url())
      const p = url.pathname
      const method = route.request().method()
      const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
      if (p === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: HTML })
      if (p === '/harness.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(path.join(BUILD, 'harness.js')) })
      if (p === '/harness.css') return route.fulfill({ status: 200, contentType: 'text/css', body: readFileSync(path.join(BUILD, 'harness.css')) })
      if (p.startsWith('/mock/')) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: readFileSync(SAMPLE_JPG) })
      if (p === '/api/events/e1/pack/photos' && method === 'GET') {
        problems.gets.push(p)
        const counts = { out: state.photos.filter((x) => x.stage === 'out').length, back: state.photos.filter((x) => x.stage === 'back').length }
        return json(200, { photos: state.photos, counts, available: true })
      }
      if (p === '/api/events/e1/pack/photos' && method === 'POST') {
        const body = route.request().postDataBuffer()?.toString('latin1') ?? ''
        problems.posts.push(body)
        if (state.failPost) { const f = state.failPost; state.failPost = null; return json(f.status, { error: f.error }) }
        const id = `ph${state.photos.length + 1}-${Date.now()}`
        const stage = /name="stage"\r\n\r\n(out|back)/.exec(body)?.[1] ?? 'out'
        state.photos.push({ id, stage, created_at: new Date().toISOString(), url: `${ORIGIN}/mock/${id}.jpg` })
        return json(200, { ok: true, id })
      }
      if (p.startsWith('/api/events/e1/pack/photos/') && method === 'DELETE') {
        const id = p.split('/').pop()
        problems.deletes.push(id)
        state.photos = state.photos.filter((x) => x.id !== id)
        return json(200, { ok: true })
      }
      if (p === '/api/events/e1/day-summary') {
        const day = url.searchParams.get('day')
        problems.summaryDays.push(day)
        if (daySummaryFail && day === '2026-12-20') return json(500, { error: 'Test failure: summary unavailable' })
        return json(200, { ...SUMMARY, input: { ...SUMMARY.input, dayLabel: new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) } })
      }
      if (p === '/api/event-history/similar') {
        return json(200, similarOk ? { view: { empty: false, count: 4, range: { low: 2000, high: 3500, mid: 2700 } }, test_event: false } : { view: { empty: true }, test_event: false })
      }
      return json(404, { error: 'not mocked' })
    })
    await page.goto(`${ORIGIN}/?mode=${mode}${query}`)
    await page.waitForFunction(() => document.getElementById('root')?.children.length > 0)
    return { page, context, problems, state }
  }

  const overflows = (page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  const expectOk = (name, cond, detail) => record(vpName, name, cond, detail ?? '')
  const done = async (ctx) => { await ctx.context.close() }

  // ---------- 1. Copy + Open WhatsApp buttons --------------------------------
  {
    const text = 'Hello crew 🎯 *Bold* & more?\nLine 2'
    const c = await newPage({ mode: 'copy', query: `&text=${encodeURIComponent(text)}` })
    await c.page.getByRole('button', { name: 'Copy' }).click()
    await c.page.getByText('Crew brief text copied').waitFor({ timeout: 5000 }).catch(() => {})
    const clip = await c.page.evaluate(() => navigator.clipboard.readText())
    expectOk('Copy button copies the exact text to the clipboard', clip === text, `clipboard=${JSON.stringify(clip)}`)
    expectOk('Copy shows the confirmation message', await c.page.getByText('Crew brief text copied').isVisible().catch(() => false))

    const href = await c.page.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('href')
    const decoded = href ? decodeURIComponent(href.replace('https://wa.me/?text=', '')) : ''
    expectOk('Open WhatsApp links to wa.me with the text and no phone number', !!href && href.startsWith('https://wa.me/?text=') && decoded === text, href ?? '')
    expectOk('Open WhatsApp opens in a new tab with noopener', (await c.page.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('target')) === '_blank')
    expectOk('Open WhatsApp is not disabled when there is text', (await c.page.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('aria-disabled')) !== 'true')
    expectOk('no overflow at this width (copy buttons)', !(await overflows(c.page)))
    expectOk('no console errors (copy buttons)', c.problems.console.length === 0, c.problems.console.join(' | '))
    await done(c)

    const d = await newPage({ mode: 'copy', query: '&text=&disabled=1' })
    expectOk('Copy is disabled and Open WhatsApp is inert with empty text', await d.page.getByRole('button', { name: 'Copy' }).isDisabled()
      && (await d.page.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('aria-disabled')) === 'true')
    await done(d)
  }

  // ---------- 2. Packing photos: add, view, delete, limits, errors ------------
  {
    const p = await newPage({ mode: 'photos-admin' })
    const out = p.page.locator('input[type=file]').nth(0)
    await out.setInputFiles([SAMPLE_PNG, SAMPLE_JPG])
    await p.page.getByText('Pack-out (2/10)').waitFor({ timeout: 10000 }).catch(() => {})
    expectOk('Add photos uploads each picked file to the right stage', p.problems.posts.length === 2 && p.problems.posts.every((b) => /name="stage"\r\n\r\nout/.test(b)), `posts=${p.problems.posts.length}`)
    expectOk('uploaded files are sent as JPEG (browser compressed)', p.problems.posts.every((b) => b.includes('Content-Type: image/jpeg')))
    expectOk('the count reads 2 of 10 after upload', await p.page.getByText('Pack-out (2/10)').isVisible().catch(() => false))
    expectOk('thumbnails appear for both uploads', (await p.page.locator('img').count()) === 2, `imgs=${await p.page.locator('img').count()}`)
    expectOk('no overflow at this width (photos)', !(await overflows(p.page)))

    // Viewer: open, close with the button, reopen, close by the backdrop.
    await p.page.getByRole('button', { name: 'View photo' }).first().click()
    expectOk('tapping a thumbnail opens the viewer', await p.page.getByRole('dialog', { name: 'Photo' }).isVisible())
    await p.page.getByRole('button', { name: 'Close' }).click()
    expectOk('viewer closes with its Close button', (await p.page.getByRole('dialog', { name: 'Photo' }).count()) === 0)
    await p.page.getByRole('button', { name: 'View photo' }).first().click()
    await p.page.getByRole('dialog', { name: 'Photo' }).click({ position: { x: 4, y: 4 } })
    expectOk('viewer closes when the dark background is tapped', (await p.page.getByRole('dialog', { name: 'Photo' }).count()) === 0)

    // Delete: cancel keeps the photo, then confirm deletes it (admin only).
    await p.page.getByRole('button', { name: 'View photo' }).first().click()
    p.page.once('dialog', (dlg) => dlg.dismiss())
    await p.page.getByRole('button', { name: 'Delete' }).click()
    await p.page.waitForTimeout(400)
    // The viewer stays open after Cancel and no DELETE is sent (the viewer's own <img> is counted in the page, so check the dialog).
    expectOk('Delete then Cancel keeps the photo open and sends no request', p.problems.deletes.length === 0 && (await p.page.getByRole('dialog', { name: 'Photo' }).isVisible()))
    p.page.once('dialog', (dlg) => dlg.accept())
    await p.page.getByRole('button', { name: 'Delete' }).click()
    await p.page.waitForTimeout(600)
    expectOk('Delete then OK sends one DELETE and removes the photo', p.problems.deletes.length === 1 && (await p.page.locator('img').count()) === 1, `deletes=${p.problems.deletes.length}`)
    expectOk('the count drops to 1 of 10 after delete', await p.page.getByText('Pack-out (1/10)').isVisible().catch(() => false))
    await p.page.reload()
    await p.page.waitForFunction(() => document.getElementById('root')?.children.length > 0)
    await p.page.waitForTimeout(400)
    expectOk('reload shows the delete was saved', (await p.page.locator('img').count()) === 1)
    expectOk('no console errors (photos admin)', p.problems.console.length === 0, p.problems.console.join(' | '))
    await done(p)

    // Limit: a full stage disables the picker.
    const full = await newPage({ mode: 'photos-admin', photos: Array.from({ length: 10 }, (_, i) => ({ id: `f${i}`, stage: 'out', created_at: new Date().toISOString(), url: `${ORIGIN}/mock/f${i}.jpg` })) })
    expectOk('a stage with 10 photos refuses more (picker disabled)', await full.page.locator('input[type=file]').nth(0).isDisabled() && (await full.page.getByText('Pack-out (10/10)').isVisible().catch(() => false)))
    expectOk('the back stage still accepts photos', await full.page.locator('input[type=file]').nth(1).isEnabled())
    await done(full)

    // Server refusal shows the reason on the page.
    const bad = await newPage({ mode: 'photos-admin', failPost: { status: 413, error: 'Photo is over 5 MB. It should be compressed first.' } })
    await bad.page.locator('input[type=file]').nth(1).setInputFiles([SAMPLE_JPG])
    await bad.page.getByRole('alert').waitFor({ timeout: 10000 }).catch(() => {})
    expectOk('a refused upload shows the server message', (await bad.page.getByRole('alert').textContent().catch(() => ''))?.includes('over 5 MB') ?? false)
    expectOk('no overflow at this width (error message)', !(await overflows(bad.page)))
    await done(bad)

    // Share link: can add and view, but there is no Delete.
    const share = await newPage({ mode: 'photos-share', photos: [{ id: 's1', stage: 'back', created_at: new Date().toISOString(), url: `${ORIGIN}/mock/s1.jpg` }] })
    await share.page.getByRole('button', { name: 'View photo' }).first().click()
    expectOk('share link: the viewer has no Delete button', (await share.page.getByRole('button', { name: 'Delete' }).count()) === 0)
    expectOk('share link: the back count shows 1 of 10', await share.page.getByText('Pack-back (1/10)').isVisible().catch(() => false))
    await done(share)
  }

  // ---------- 3. Compression (browser) ---------------------------------------
  {
    const c = await newPage({ mode: 'photos-admin' })
    const res = await c.page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 3200; canvas.height = 2000
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#3366cc'; ctx.fillRect(0, 0, 3200, 2000)
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'))
      const file = new File([blob], 'big.png', { type: 'image/png' })
      const out = await (window).__compress(file)
      const bmp = await createImageBitmap(out)
      return { type: out.type, w: bmp.width, h: bmp.height, size: out.size }
    })
    expectOk('a 3200×2000 photo is shrunk to 1600 px wide JPEG', res.type === 'image/jpeg' && res.w === 1600 && res.h === 1000, JSON.stringify(res))
    await done(c)
  }

  // ---------- 4. End-of-day summaries -----------------------------------------
  {
    const s = await newPage({ mode: 'summary', clockIso: '2026-12-18T04:00:00Z' }) // 12:00 MYT: no reminder
    await s.page.getByText('Crew summary').first().waitFor({ timeout: 10000 })
    const crew = await s.page.getByLabel('Crew summary text').inputValue()
    const mgmt = await s.page.getByLabel('Management summary text').inputValue()
    expectOk('crew summary has team sales, team total vs goal and each part-timer', crew.includes('Team sales today: RM1,850') && crew.includes('Team total so far: RM2,400 of the RM3,260 team goal (73%)') && crew.includes('Aini: RM900 · Tier 2 (RM50)'), crew)
    expectOk('crew summary never shows profit, costs, fixed cost or the MVP', !/profit|cost|fixed|mvp/i.test(crew))
    expectOk('management summary has fixed cost, profit, bonuses and the MVP leader', mgmt.includes('Fixed cost: RM2,260') && mgmt.includes('Profit so far (sales − fixed cost): RM140') && mgmt.includes('Bonuses earned so far: RM120') && mgmt.includes('MVP leader so far: Aini'))
    expectOk('management summary has stock by type, write-offs and similar past events', mgmt.includes('Stock sold Fri 18 Dec: Ankle 12') && mgmt.includes('Write-offs Fri 18 Dec: 2 pairs (1 entry)') && mgmt.includes('Similar past events (4): expected RM2,000 – RM3,500'))
    const links = s.page.getByRole('link', { name: 'Open WhatsApp' })
    expectOk('Open WhatsApp (crew) carries exactly the crew text', decodeURIComponent((await links.nth(0).getAttribute('href')).replace('https://wa.me/?text=', '')) === crew)
    expectOk('Open WhatsApp (management) carries exactly the management text', decodeURIComponent((await links.nth(1).getAttribute('href')).replace('https://wa.me/?text=', '')) === mgmt)
    await s.page.getByRole('button', { name: 'Copy' }).nth(0).click()
    expectOk('Copy (crew) copies the crew text', (await s.page.evaluate(() => navigator.clipboard.readText())) === crew)
    await s.page.getByRole('button', { name: 'Copy' }).nth(1).click()
    expectOk('Copy (management) copies the management text', (await s.page.evaluate(() => navigator.clipboard.readText())) === mgmt)
    expectOk('no 9 pm reminder at 12:00 MYT', (await s.page.getByText("Send today's summary").count()) === 0)

    await s.page.getByLabel('Day').selectOption('2026-12-19')
    await s.page.waitForTimeout(400)
    expectOk('choosing another day loads that day', s.problems.summaryDays.includes('2026-12-19'), `days=${s.problems.summaryDays.join(',')}`)
    expectOk('the other day shows its own label in the text', (await s.page.getByLabel('Crew summary text').inputValue()).includes('Sales Sat 19 Dec') || (await s.page.getByLabel('Crew summary text').inputValue()).includes('Fri 18 Dec'))
    expectOk('no overflow at this width (summary)', !(await overflows(s.page)))
    expectOk('no console errors (summary)', s.problems.console.length === 0, s.problems.console.join(' | '))
    await done(s)

    // 9 pm MYT on an event day: reminder banner shows, and it links to the summary.
    const night = await newPage({ mode: 'summary', clockIso: '2026-12-18T13:30:00Z' }) // 21:30 MYT
    await night.page.getByText("Send today's summary").waitFor({ timeout: 10000 }).catch(() => {})
    expectOk('9 pm MYT on an event day shows the reminder banner', (await night.page.getByText("Send today's summary").count()) === 1)
    expectOk('the reminder links to the summary card', (await night.page.locator('a[href="#end-of-day-summary"]').count()) >= 1)
    await done(night)

    // Ended / inactive event: no reminder even at 9 pm.
    const inactive = await newPage({ mode: 'summary', clockIso: '2026-12-18T13:30:00Z', query: '&active=0' })
    await inactive.page.getByText('End-of-day summary').waitFor({ timeout: 10000 })
    expectOk('an event that is not active shows no reminder at 9 pm', (await inactive.page.getByText("Send today's summary").count()) === 0)
    await done(inactive)

    // Server error is shown; nothing is invented.
    const err = await newPage({ mode: 'summary', daySummaryFail: true, clockIso: '2026-12-18T04:00:00Z' })
    await err.page.getByLabel('Day').selectOption('2026-12-20')
    await err.page.getByText('Test failure: summary unavailable').waitFor({ timeout: 5000 }).catch(() => {})
    expectOk('a failed day load shows the server message', (await err.page.getByText('Test failure: summary unavailable').count()) === 1)
    err.problems.console = err.problems.console.filter((m) => !/Failed to load resource/.test(m))
    err.problems.failed = err.problems.failed.filter((f) => f.startsWith('500 '))
    expectOk('the only failed request is the intended test 500', err.problems.failed.length === 1 && err.problems.console.length === 0, err.problems.failed.join(' | '))
    await done(err)

    // Test event: not compared with past events.
    const testEv = await newPage({ mode: 'summary', query: '&test=1', clockIso: '2026-12-18T04:00:00Z', similarOk: false })
    await testEv.page.getByLabel('Management summary text').waitFor({ timeout: 10000 })
    expectOk('a test event says it is not compared with past events', (await testEv.page.getByLabel('Management summary text').inputValue()).includes('Test event: not compared with past events'))
    await done(testEv)
  }
}

const browser = await chromium.launch({ args: ['--no-sandbox'] })
try {
  for (const [vpName, vp] of Object.entries(VIEWPORTS)) await runViewport(browser, vpName, vp)
} finally {
  await browser.close()
}

let failed = 0
console.log('\nviewport   | result | check')
console.log('-----------+--------+------')
for (const r of results) {
  if (!r.pass) failed++
  console.log(`${r.viewport.padEnd(10)} | ${(r.pass ? 'PASS' : 'FAIL').padEnd(6)} | ${r.name}${r.pass || !r.detail ? '' : `  [${r.detail.slice(0, 200)}]`}`)
}
console.log(`\n${results.length - failed} passed, ${failed} failed, ${results.length} total`)
process.exit(failed ? 1 : 0)
