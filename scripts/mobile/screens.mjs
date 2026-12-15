// Screenshots of admin pages at a phone width (local test data). node scripts/mobile/screens.mjs <outDir> <width> <scale> <path...>
import { mkdirSync } from 'node:fs'
import { launch, openContext, BASE, settle } from './audit-lib.mjs'
const [outDir, width, scale, ...paths] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })
const b = await launch()
const { ctx } = await openContext(b, { width: Number(width), height: 844 })
const page = await ctx.newPage()
for (const p of paths) {
  await page.goto(BASE + p, { waitUntil: 'domcontentloaded' }); await settle(page)
  const name = p.replace(/^\/admin\//, '').replace(/[^a-z0-9]+/gi, '_').slice(0, 60) || 'root'
  // The admin page scrolls inside <main>; grow the viewport to its height for a full capture.
  const h = await page.evaluate(() => Math.max(document.querySelector('main')?.scrollHeight ?? 0, document.body.scrollHeight))
  await page.setViewportSize({ width: Number(width), height: Math.min(Math.max(844, h + 80), 6000) })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${outDir}/${name}.png`, scale: Number(scale) === 2 ? 'device' : 'css' })
  await page.setViewportSize({ width: Number(width), height: 844 })
}
await b.close()
