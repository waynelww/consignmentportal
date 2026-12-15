// Phone audit: opens every admin page at 390x844 and 360x800 (logged in as the LOCAL test admin)
// and records page overflow, small tap targets (< 40 px), inputs under 16 px and console errors.
// Run against a local build with test data: node scripts/mobile/phone-audit.mjs [events|other|all] [out.json]
import { writeFileSync } from 'node:fs'
import { EVENT_PAGES, OTHER_PAGES, VIEWPORTS } from './pages.mjs'
import { BASE, launch, openContext, measure, settle } from './audit-lib.mjs'

const group = process.argv[2] ?? 'all'
const outFile = process.argv[3] ?? 'phone-audit.json'
const pages = group === 'events' ? EVENT_PAGES : group === 'other' ? OTHER_PAGES : [...EVENT_PAGES, ...OTHER_PAGES]
// The setup team's share link: the token the local test event's layout has (made by the action test).
async function shareToken() {
  const key = process.env.LOCAL_SERVICE_KEY
  if (!key) return null
  const r = await fetch('http://127.0.0.1:54321/rest/v1/event_layouts?select=share_token&event_id=eq.33333333-0000-4000-8000-000000000001', { headers: { apikey: key, Authorization: `Bearer ${key}` } })
  const rows = await r.json().catch(() => [])
  return rows?.[0]?.share_token ?? null
}
const token = group === 'other' ? null : await shareToken()
if (group !== 'other' && !token) console.log('note: no layout share link yet (run the events action test first); /layout-view skipped')
const extra = group === 'other' ? [] : [...(token ? [`/layout-view/${token}`] : []), '/pos/33333333-0000-4000-8000-000000000001']

const browser = await launch()
const results = []
for (const vp of VIEWPORTS) {
  const { ctx, log } = await openContext(browser, vp)
  const page = await ctx.newPage()
  for (const path of [...pages, ...extra]) {
    log.console.length = 0; log.failed.length = 0
    let navError = null
    try {
      await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 45000 })
      await settle(page)
    } catch (e) { navError = String(e.message).slice(0, 200) }
    const m = navError ? null : await measure(page)
    results.push({
      viewport: vp.name, path, navError,
      overflowPx: m ? Math.max(m.docOverflow, m.mainOverflow) : null,
      offenders: m?.offenders ?? [],
      smallTargets: m?.smallTargets ?? [],
      smallInputs: m?.smallInputs ?? [],
      consoleErrors: [...log.console],
      failedRequests: [...log.failed],
    })
    const r = results.at(-1)
    console.log(`${vp.name.padEnd(12)} ${path.padEnd(60)} overflow=${r.overflowPx} targets<40=${r.smallTargets.length} inputs<16=${r.smallInputs.length} console=${r.consoleErrors.length} failed=${r.failedRequests.length}${navError ? ' NAV ' + navError : ''}`)
  }
  await ctx.close()
}
await browser.close()
writeFileSync(outFile, JSON.stringify(results, null, 2))
const bad = results.filter((r) => r.navError || r.overflowPx > 1 || r.consoleErrors.length)
console.log(`\n${results.length} page views · overflow pages: ${results.filter((r) => r.overflowPx > 1).length} · console-error pages: ${results.filter((r) => r.consoleErrors.length).length} · small-target total: ${results.reduce((a, r) => a + r.smallTargets.length, 0)} · small-input total: ${results.reduce((a, r) => a + r.smallInputs.length, 0)}`)
process.exitCode = bad.length ? 1 : 0
