// Central Market till guide: screenshot pack.
//
// Runs every capture in docs/guides/cm/steps.json (86 steps and 5 walkthrough cards) against the
// production build of the till, with every /api/cm/* call mocked (scripts/guides/cm-mocks.ts).
// Each picture is the state named in the step's `capture`; the `_tap` copy is the same frame with
// a red outline around the element named by `tap`.
//
// Run from the project root, with the app already served (npx next start -p 3100):
//   BASE_URL=http://localhost:3100 npx tsx scripts/guides/cm-screens.ts
// Browser: CHROME_PATH (default /usr/bin/google-chrome when present). Playwright module: set
// PLAYWRIGHT_MODULE to its path if 'playwright' is not installed for this project.
// Writes docs/guides/cm/screens/** and scripts/guides/cm-screens-manifest.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import {
  AMIRA, BEN, CLOCK_ISO, HANDOVER_SKUS, NOT_ON_SHIFT_REFUSAL, SHORT_CODE, SHORT_DISPLAY_REFUSAL,
  TEST_CAMERA_PHOTO, installTillMocks, newWorld, type ContextLike, type TillDevice, type TillWorld,
} from './cm-mocks'

const ROOT = join(__dirname, '..', '..')
const GUIDE_DIR = join(ROOT, 'docs', 'guides', 'cm')
const MANIFEST_PATH = join(__dirname, 'cm-screens-manifest.json')
const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '')
const ONLY = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean)

const VIEWPORT = { width: 390, height: 844 }
const EXPECT_W = VIEWPORT.width * 2
const EXPECT_H = VIEWPORT.height * 2

interface Spec { id: string; topic?: number; image: string; image_tap: string; tap: string; capture: string }
interface StepsFile { topics: { topic: number; folder: string }[]; steps: Spec[]; walkthrough: Spec[] }

const STEPS_FILE = JSON.parse(readFileSync(join(GUIDE_DIR, 'steps.json'), 'utf8')) as StepsFile
const SPECS = new Map<string, Spec>([...STEPS_FILE.steps, ...STEPS_FILE.walkthrough].map((s) => [s.id, s]))

interface ManifestEntry {
  id: string
  kind: 'step' | 'walkthrough'
  path: string
  tap_path: string
  width: number
  height: number
  tap_target: string
  tap_found: boolean
}

// ── Browser helpers ───────────────────────────────────────────────────────────────────────────

const STYLE_INIT = `(() => {
  const css = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}'
    + '[data-sonner-toaster]{display:none!important}';
  document.addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
  });
})();`

const OUTLINE_JS = `(box) => {
  const el = document.createElement('div');
  el.id = 'cm-guide-tap-outline';
  el.style.cssText = 'position:fixed;pointer-events:none;box-sizing:border-box;border:4px solid #e11d48;'
    + 'border-radius:10px;z-index:2147483647;left:' + (box.x - 10) + 'px;top:' + (box.y - 10) + 'px;'
    + 'width:' + (box.width + 20) + 'px;height:' + (box.height + 20) + 'px;';
  document.body.appendChild(el);
}`

function loadPlaywright(): any {
  const spec = process.env.PLAYWRIGHT_MODULE ?? 'playwright'
  return require(spec)
}

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

class Run {
  entries: ManifestEntry[] = []
  errors: string[] = []
  constructor(public page: any) {}

  /** Image of the state in `capture`, then the same frame with the tap outline. */
  async shot(id: string, target?: () => any): Promise<void> {
    const spec = SPECS.get(id)
    if (!spec) throw new Error(`No step or card ${id} in steps.json`)
    const page = this.page
    await settle(page)
    let box: { x: number; y: number; width: number; height: number } | null = null
    if (target) {
      const loc = target()
      try {
        if ((await loc.count()) > 0) {
          const first = loc.first()
          await first.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined)
          box = await first.boundingBox({ timeout: 3000 })
        }
      } catch {
        box = null
      }
    }
    const imgPath = join(GUIDE_DIR, spec.image)
    const tapPath = join(GUIDE_DIR, spec.image_tap)
    mkdirSync(dirname(imgPath), { recursive: true })
    await page.screenshot({ path: imgPath, animations: 'disabled' })
    if (box) await page.evaluate(`(${OUTLINE_JS})(${JSON.stringify(box)})`)
    await page.screenshot({ path: tapPath, animations: 'disabled' })
    if (box) await page.evaluate(() => document.getElementById('cm-guide-tap-outline')?.remove())
    const dims = pngSize(imgPath)
    const tapDims = pngSize(tapPath)
    if (dims.width !== EXPECT_W || dims.height !== EXPECT_H || tapDims.width !== EXPECT_W || tapDims.height !== EXPECT_H) {
      throw new Error(`${id}: picture is ${dims.width}x${dims.height}, expected ${EXPECT_W}x${EXPECT_H}`)
    }
    this.entries.push({
      id,
      kind: spec.id.startsWith('00-') ? 'walkthrough' : 'step',
      path: spec.image,
      tap_path: spec.image_tap,
      width: dims.width,
      height: dims.height,
      tap_target: spec.tap ?? '',
      tap_found: Boolean(box),
    })
  }
}

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path)
  const sig = buf.subarray(0, 8).toString('hex')
  if (sig !== '89504e470d0a1a0a') throw new Error(`${path} is not a PNG`)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

async function settle(page: any): Promise<void> {
  await page.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r })))))
  await page.waitForTimeout(250)
}

let LAST_WORLD: TillWorld | null = null

async function newTill(browser: any, world: TillWorld, device: TillDevice): Promise<{ context: any; page: any }> {
  const context = await browser.newContext({
    viewport: VIEWPORT, deviceScaleFactor: 2, locale: 'en-MY', timezoneId: 'Asia/Kuala_Lumpur',
    colorScheme: 'light', reducedMotion: 'reduce',
  })
  await context.addInitScript(() => {
    localStorage.setItem('cm-guide-walkthrough-seen', '1')
    localStorage.setItem('cm-guide-lang', 'bm')
  })
  await context.addInitScript(STYLE_INIT)
  await installTillMocks(context as ContextLike, world, device)
  LAST_WORLD = world
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date(CLOCK_ISO))
  return { context, page }
}

function collectErrors(page: any, sink: string[], label: string): void {
  // Expected: the offline sale request (ERR_INTERNET_DISCONNECTED) and the mocked 409 refusal in topic 8.
  const EXPECTED = /ERR_INTERNET_DISCONNECTED|status of 409/
  page.on('console', (m: any) => { if (m.type() === 'error' && !EXPECTED.test(m.text())) sink.push(`${label}: console: ${m.text()}`) })
  page.on('pageerror', (e: any) => sink.push(`${label}: pageerror: ${e.message}`))
}

// ── Till actions shared by the topics ─────────────────────────────────────────────────────────

const homeBtn = (page: any, label: string) => page.getByRole('button', { name: new RegExp(`^${esc(label)}`) }).first()
const tile = (page: any, sku: string) => page.getByRole('button', { name: new RegExp(`\\b${esc(sku)}\\b`) }).first()
const named = (page: any, name: string) => page.getByRole('button', { name, exact: true }).first()
const exactRe = (page: any, re: RegExp) => page.getByRole('button', { name: re }).first()

async function openLogin(page: any): Promise<void> {
  await page.goto(`${BASE_URL}/cm`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: new RegExp(AMIRA.name) }).waitFor()
}

async function signIn(page: any, who: { name: string }): Promise<void> {
  await page.getByRole('button', { name: new RegExp(who.name) }).first().click()
  await page.getByText('Enter your 4-digit PIN').waitFor()
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: '0', exact: true }).click()
  await page.getByRole('button', { name: /^Log out /i }).waitFor()
}

async function home(page: any): Promise<void> {
  await page.getByRole('button', { name: /^Log out /i }).waitFor()
}

async function openSell(page: any): Promise<void> {
  await homeBtn(page, 'Sell').click()
  await page.getByPlaceholder('Search name or SKU').waitFor()
}

/** Sell screen: add one pair of a SKU. */
async function addPair(page: any, sku: string, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) await tile(page, sku).click()
}

/** From the Sell screen with a cart: View cart, Pay, Cash, Exact, Complete sale, then New sale. */
async function completeCashSale(page: any): Promise<void> {
  await exactRe(page, /^View cart/).click()
  await exactRe(page, /^Pay /).click()
  await named(page, 'Cash').click()
  await named(page, 'Exact').click()
  await named(page, 'Complete sale').click()
  await named(page, 'New sale').waitFor()
  await named(page, 'New sale').click()
}

/** Closes the sheet on top with its Close button (the Sheet component). */
async function closeSheet(page: any): Promise<void> {
  await page.getByRole('button', { name: 'Close', exact: true }).first().click()
}

/** The one photo the write-off and exchange screens need. */
async function takePhoto(page: any): Promise<void> {
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'photo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(TEST_CAMERA_PHOTO),
  })
  await page.getByRole('img', { name: 'Photo taken' }).waitFor()
}

/** Type a test count into every DISPLAY box. The till starts them blank (blind count); the DISPLAY
 *  box is the first box for each SKU, since DISPLAY comes before BACK. */
async function fillDisplayCounts(page: any, value: string): Promise<void> {
  // SKU boxes only ("Count A27"). Cash boxes are "Count of RM 10" and are left alone.
  const boxes = page.locator('input[aria-label^="Count "]')
  const names: string[] = await boxes.evaluateAll((els: any[]) => els.map((e) => e.getAttribute('aria-label') ?? ''))
  const seen = new Set<string>()
  for (let i = 0; i < names.length; i++) {
    if (!/^Count [A-Z]{1,2}\d+$/.test(names[i]) || seen.has(names[i])) continue
    seen.add(names[i])
    await boxes.nth(i).fill(value)
  }
}

/** End of day or handover count: fill every BACK box with a test count (the till never prefills BACK). */
async function fillBackCounts(page: any, skus: string[], value: string): Promise<void> {
  for (const sku of skus) {
    const box = page.getByRole('textbox', { name: `Count ${sku}` })
    await box.nth(1).fill(value)
  }
}

/** Every DISPLAY box on the End of day screen (they start at par) and every BACK box. */
const ZONE_SKUS = ['A27', 'A28', 'C9', 'H12', 'H14', 'K3', 'V31']

// ── Topics ────────────────────────────────────────────────────────────────────────────────────

/** 1: Sign in with your PIN. */
async function topic1(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ firstOfDay: true, openShiftOwner: null })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 1')
  run.page = page
  await openLogin(page)
  await run.shot('01-1', () => page.locator('div.grid').first())
  await run.shot('01-2', () => page.getByRole('button', { name: new RegExp(AMIRA.name) }).first())
  await page.getByRole('button', { name: new RegExp(AMIRA.name) }).first().click()
  await page.getByText('Enter your 4-digit PIN').waitFor()
  await page.getByRole('button', { name: '0', exact: true }).click()
  await page.getByRole('button', { name: '0', exact: true }).click()
  await run.shot('01-3', () => named(page, '5'))
  await named(page, 'Back').click()
  await run.shot('01-4', () => page.getByRole('button', { name: /Taking over a shift/ }).first())
  await context.close()
}

/** 2: Start your shift. Opening float, then offline, then online again to start. */
async function topic2(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ firstOfDay: true, openShiftOwner: null })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 2')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('02-1', () => homeBtn(page, 'Start shift'))
  await homeBtn(page, 'Start shift').click()
  await page.getByText('Opening float (RM)').waitFor()
  await run.shot('02-2', () => page.locator('label', { hasText: 'Opening float (RM)' }))
  await context.setOffline(true)
  await page.getByText('Starting a shift needs a connection', { exact: false }).first().waitFor()
  await run.shot('02-4', () => page.locator('div.rounded-lg', { hasText: 'Starting a shift needs a connection' }))
  await context.setOffline(false)
  await run.shot('02-3', () => exactRe(page, /^Start shift · float/))
  await exactRe(page, /^Start shift · float/).click()
  await home(page)
  await context.close()
}

/** 3: Sell, from the first tap to the card and QR payments. */
async function topic3(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 3')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('03-1', () => homeBtn(page, 'Sell'))
  await openSell(page)
  await addPair(page, 'A27', 2)
  await run.shot('03-2', () => tile(page, 'A27'))
  await run.shot('03-3', () => named(page, 'Ankle'))
  await named(page, 'Ankle').click()
  await page.getByPlaceholder('Search name or SKU').fill('A27')
  await run.shot('03-4', () => page.getByPlaceholder('Search name or SKU'))
  await page.getByRole('button', { name: 'Clear search' }).click()
  await named(page, 'All').click()
  await run.shot('03-5', () => page.getByRole('button', { name: 'Scan barcode' }))
  await run.shot('03-6', () => tile(page, 'A28'))
  await run.shot('03-7', () => exactRe(page, /^View cart/))
  await exactRe(page, /^View cart/).click()
  await run.shot('03-8', () => page.getByRole('button', { name: 'Add discount' }))
  await page.getByRole('button', { name: 'Add discount' }).click()
  await closeSheet(page)
  await page.getByRole('button', { name: 'Xocks Card', exact: true }).click()
  await page.getByPlaceholder('XCARD-XXXXXXXX').waitFor()
  await run.shot('03-9', () => page.getByRole('button', { name: 'Xocks Card', exact: true }))
  await closeSheet(page)
  await run.shot('03-10', () => exactRe(page, /^Pay /))
  await exactRe(page, /^Pay /).click()
  await run.shot('03-11', () => named(page, 'Cash'))
  await page.getByLabel(/Cash received/).fill('50')
  await run.shot('03-12', () => named(page, 'Exact'))
  await named(page, 'Exact').click()
  await run.shot('03-13', () => named(page, 'Complete sale'))
  await named(page, 'Complete sale').click()
  await named(page, 'New sale').waitFor()
  await named(page, 'New sale').click()
  await addPair(page, 'A27')
  await exactRe(page, /^View cart/).click()
  await exactRe(page, /^Pay /).click()
  await named(page, 'Card terminal').click()
  await run.shot('03-14', () => named(page, 'Payment received'))
  await closeSheet(page)
  await exactRe(page, /^Pay /).click()
  await named(page, 'Company QR').click()
  await run.shot('03-15', () => named(page, 'Payment received'))
  await context.close()
}

/** 4: Void a sale from this open shift. */
async function topic4(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 4')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await openSell(page)
  await addPair(page, 'A27')
  await completeCashSale(page)
  await named(page, '← Home').click().catch(async () => exactRe(page, /^← Home/).click())
  await home(page)
  await run.shot('04-1', () => homeBtn(page, 'Void'))
  await homeBtn(page, 'Void').click()
  await page.getByRole('button', { name: /Sale #101/ }).first().waitFor()
  await run.shot('04-2', () => page.getByRole('button', { name: /Sale #101/ }).first())
  await page.getByRole('button', { name: /Sale #101/ }).first().click()
  await named(page, 'Wrong item rung up').click()
  await run.shot('04-3', () => named(page, 'Wrong item rung up'))
  await run.shot('04-4', () => named(page, 'Void this sale'))
  await context.close()
}

/** 5: Refill the display from the back. */
async function topic5(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 5')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('05-1', () => homeBtn(page, 'Refill'))
  await homeBtn(page, 'Refill').click()
  await page.getByRole('textbox', { name: 'Count A28' }).waitFor().catch(() => undefined)
  await run.shot('05-2', () => page.locator('div.border-l-4').first())
  await page.getByRole('textbox', { name: 'Count A28' }).fill('2')
  await run.shot('05-3', () => page.getByRole('button', { name: 'More A28' }))
  await run.shot('05-4', () => exactRe(page, /^Send refill/))
  await context.close()
}

/** 6: Damaged sock (write-off with a photo). */
async function topic6(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 6')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('06-1', () => homeBtn(page, 'Damaged sock'))
  await homeBtn(page, 'Damaged sock').click()
  await named(page, 'Pick the sock').click()
  await run.shot('06-2', () => tile(page, 'A27'))
  await tile(page, 'A27').click()
  await run.shot('06-3', () => page.getByRole('button', { name: 'More', exact: true }))
  await named(page, 'Other').click()
  await page.getByPlaceholder('What happened? (required)').fill('Test note: label came loose')
  await run.shot('06-4', () => named(page, 'Other'))
  await run.shot('06-5', () => named(page, 'Display (hanger)'))
  await run.shot('06-6', () => page.getByRole('button', { name: /Take photo/ }).first())
  await takePhoto(page)
  await run.shot('06-7', () => exactRe(page, /^Write off/))
  await context.close()
}

/** 7: Online exchange (arranged by customer service). */
async function topic7(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 7')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('07-1', () => homeBtn(page, 'Online exchange'))
  await homeBtn(page, 'Online exchange').click()
  await page.getByRole('button', { name: 'Add sock' }).first().click()
  await page.getByText('What did the customer bring back?').waitFor()
  await run.shot('07-2', () => tile(page, 'A27'))
  await tile(page, 'A27').click()
  await page.getByRole('button', { name: 'Add sock' }).nth(1).click()
  await page.getByText('What are you giving?').waitFor()
  await run.shot('07-3', () => tile(page, 'H12'))
  await tile(page, 'H12').click()
  await page.getByLabel(/Customer first name/).click()
  await run.shot('07-4', () => page.getByLabel(/Customer first name/))
  await run.shot('07-5', () => page.getByRole('button', { name: /Take photo/ }).first())
  await page.getByLabel(/Customer first name/).fill('Test Customer')
  await takePhoto(page)
  await run.shot('07-6', () => exactRe(page, /^Record exchange/))
  await context.close()
}

/** 8: Sync list and no internet. Offline sales queue on the phone; the server refusals are scripted. */
async function topic8(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const device: TillDevice = { me: null }
  const { context, page } = await newTill(browser, world, device)
  collectErrors(page, errors, 'topic 8')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  // Open Sell once online so the phone has the sock list saved before going offline.
  await openSell(page)
  await named(page, '← Home').click().catch(async () => exactRe(page, /^← Home/).click())
  await home(page)
  world.netDown = true
  await context.setOffline(true)
  await page.getByText('Offline', { exact: true }).first().waitFor()
  await run.shot('08-1', () => page.getByText('Offline', { exact: true }).first())
  await openSell(page)
  await addPair(page, 'A27')
  await completeCashSale(page)
  await named(page, '← Home').click().catch(async () => exactRe(page, /^← Home/).click())
  await home(page)
  await run.shot('08-2', () => page.getByRole('button', { name: '1 waiting', exact: true }))
  world.salesRefusals.push(SHORT_DISPLAY_REFUSAL)
  world.netDown = false
  await context.setOffline(false)
  await page.getByRole('button', { name: '1 need attention', exact: true }).waitFor()
  await run.shot('08-3', () => page.getByRole('button', { name: '1 need attention', exact: true }))
  await page.getByRole('button', { name: '1 need attention', exact: true }).click()
  await page.getByText('Waiting to sync').waitFor()
  await run.shot('08-4', () => named(page, 'Retry'))
  await closeSheet(page)
  world.netDown = true
  await context.setOffline(true)
  await openSell(page)
  await addPair(page, 'A27')
  await completeCashSale(page)
  await named(page, '← Home').click().catch(async () => exactRe(page, /^← Home/).click())
  await home(page)
  world.salesRefusals.push(NOT_ON_SHIFT_REFUSAL)
  world.netDown = false
  await context.setOffline(false)
  // The second sale is refused NOT_ON_SHIFT: the till parks it for the admin by itself.
  await page.getByRole('button', { name: '1 need attention', exact: true }).waitFor()
  await page.getByRole('button', { name: '1 need attention', exact: true }).click()
  await page.getByText('Waiting to sync').waitFor()
  await page.getByText('Sent to the admin', { exact: true }).waitFor()
  await run.shot('08-5', () => page.getByText('Sent to the admin', { exact: true }))
  await run.shot('08-6', () => named(page, 'Sync now'))
  await context.close()
}

/** 9: Hand over to the next PT. Two phones (outgoing Amira, incoming Ben) share one server. */
async function topic9(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const a = await newTill(browser, world, { me: null })
  collectErrors(a.page, errors, 'topic 9 outgoing')
  const pa = a.page
  run.page = pa
  await openLogin(pa)
  await signIn(pa, AMIRA)
  await run.shot('09-1', () => homeBtn(pa, 'Handover'))
  await homeBtn(pa, 'Handover').click()
  await run.shot('09-2', () => pa.getByRole('textbox', { name: 'Count A27' }))
  await pa.getByRole('textbox', { name: 'Count A27' }).click()
  await fillDisplayCounts(pa, '6')
  await run.shot('09-3', () => named(pa, 'More RM 10'))
  await named(pa, 'More RM 10').click()
  await run.shot('09-4', () => pa.getByLabel(/Card terminal settlement total/))
  await pa.getByLabel(/Card terminal settlement total/).fill('10.00')
  await run.shot('09-5', () => pa.getByRole('button', { name: /Stay as helper/ }))
  await pa.getByRole('button', { name: /Stay as helper/ }).click()
  await run.shot('09-6', () => exactRe(pa, /^Hand over: show the code/))
  await exactRe(pa, /^Hand over: show the code/).click()
  await pa.getByText(SHORT_CODE, { exact: true }).waitFor()
  await run.shot('09-7', () => pa.getByText(SHORT_CODE, { exact: true }))

  // Incoming phone (Ben): types the code on the sign-in screen.
  const b = await newTill(browser, world, { me: null })
  collectErrors(b.page, errors, 'topic 9 incoming')
  const pb = b.page
  run.page = pb
  await openLogin(pb)
  await pb.getByRole('button', { name: /Taking over a shift/ }).click()
  await run.shot('10-1', () => pb.getByPlaceholder('ABC234'))
  await pb.getByPlaceholder('ABC234').fill(SHORT_CODE)
  await named(pb, 'Continue').click()
  await run.shot('10-2', () => pb.getByRole('button', { name: new RegExp(BEN.name) }).first())
  await pb.getByRole('button', { name: new RegExp(BEN.name) }).first().click()
  await pb.getByText('sign in to take over the shift').waitFor()
  for (let i = 0; i < 4; i++) await named(pb, '0').click()
  await pb.getByRole('textbox', { name: `Count ${HANDOVER_SKUS[0]}` }).waitFor()
  await run.shot('10-3', () => pb.getByRole('textbox', { name: `Count ${HANDOVER_SKUS[0]}` }))
  for (const sku of HANDOVER_SKUS) await pb.getByRole('textbox', { name: `Count ${sku}` }).fill('6')
  await pb.getByLabel(/Total cash/).click()
  await run.shot('10-4', () => pb.getByLabel(/Total cash/))
  await pb.getByLabel(/Total cash/).fill('180')
  await run.shot('10-5', () => named(pb, 'Send my count'))
  await named(pb, 'Send my count').click()
  // Round 2: the counts did not match. Both PTs recount. Ben's recount screen is blank.
  await pb.getByText('Recount together').waitFor()
  await run.shot('10-6', () => pb.getByRole('button', { name: /Send my count|Count every SKU/ }).first())

  // Outgoing phone (Amira): the recount opens on her screen.
  await pa.getByText('Recount together').waitFor({ timeout: 15000 })
  for (const sku of HANDOVER_SKUS) await pa.getByRole('textbox', { name: `Count ${sku}` }).fill('6')
  run.page = pa
  await run.shot('09-8', () => named(pa, 'Send my recount'))
  await named(pa, 'Send my recount').click()

  // Ben sends his recount: both agree, the shift changes hands.
  for (const sku of HANDOVER_SKUS) await pb.getByRole('textbox', { name: `Count ${sku}` }).fill('6')
  await pb.getByRole('button', { name: /Send my count|Count every SKU/ }).first().click()
  await pb.getByRole('paragraph').filter({ hasText: 'Handover complete' }).waitFor({ timeout: 15000 })
  run.page = pb
  await run.shot('10-7', () => named(pb, 'Go to the till'))

  await pa.getByText('Shift result').waitFor({ timeout: 15000 })
  run.page = pa
  await run.shot('09-9', () => named(pa, 'Done'))

  await named(pb, 'Go to the till').click()
  await b.context.close()
  await a.context.close()
}

/** 10: "This is <name>'s shift": a PT who is not on the open shift. */
async function topic11(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 10')
  run.page = page
  await openLogin(page)
  await signIn(page, BEN)
  await page.getByText("This is Test PT Amira's shift", { exact: false }).first().waitFor()
  const banner = () => page.locator('div.rounded-lg', { hasText: "This is Test PT Amira's shift" }).first()
  await run.shot('11-1', banner)
  await run.shot('11-2', () => homeBtn(page, 'Sell'))
  await run.shot('11-3', () => homeBtn(page, 'Sync list'))
  await run.shot('11-4', banner)
  await context.close()
}

/** 11: End of day: count everything, submit, send the Cash message. */
async function topic12(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 11')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('12-1', () => homeBtn(page, 'End of day'))
  await homeBtn(page, 'End of day').click()
  await page.getByRole('textbox', { name: 'Count A27' }).first().waitFor()
  await run.shot('12-2', () => page.getByRole('textbox', { name: 'Count A27' }).first())
  await page.getByRole('textbox', { name: 'Count A27' }).first().click()
  await fillDisplayCounts(page, '6')
  await run.shot('12-3', () => page.getByRole('textbox', { name: 'Count A27' }).nth(1))
  await page.getByRole('textbox', { name: 'Count A27' }).nth(1).click()
  await run.shot('12-4', () => named(page, 'More RM 10'))
  await named(page, 'More RM 10').click()
  await run.shot('12-5', () => page.getByLabel(/Card terminal settlement total/))
  await page.getByLabel(/Card terminal settlement total/).fill('10.00')
  await fillBackCounts(page, ZONE_SKUS, '2')
  await run.shot('12-6', () => exactRe(page, /^Submit and close the day/))
  await exactRe(page, /^Submit and close the day/).click()
  await page.getByRole('link', { name: 'Send on WhatsApp' }).first().waitFor()
  await run.shot('12-7', () => page.getByRole('link', { name: 'Send on WhatsApp' }).first())
  await run.shot('12-8', () => named(page, 'Done'))
  await context.close()
}

/** Walkthrough cards 00-1 to 00-5, one phone from sign-in to End of day. */
async function walkthrough(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ firstOfDay: true, openShiftOwner: null })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'walkthrough')
  run.page = page
  await openLogin(page)
  await run.shot('00-1', () => page.getByRole('button', { name: new RegExp(AMIRA.name) }).first())
  await signIn(page, AMIRA)
  await run.shot('00-2', () => homeBtn(page, 'Start shift'))
  await homeBtn(page, 'Start shift').click()
  await exactRe(page, /^Start shift · float/).click()
  await home(page)
  await openSell(page)
  await tile(page, 'A27').click()
  await run.shot('00-3', () => tile(page, 'H12'))
  await tile(page, 'H12').click()
  await named(page, '← Home').click().catch(async () => exactRe(page, /^← Home/).click())
  await home(page)
  await homeBtn(page, 'Handover').click()
  await fillDisplayCounts(page, '6')
  await named(page, 'More RM 10').click()
  await page.getByLabel(/Card terminal settlement total/).fill('10.00')
  await page.getByRole('button', { name: /Stay as helper/ }).click()
  await exactRe(page, /^Hand over: show the code/).click()
  await page.getByText(SHORT_CODE, { exact: true }).waitFor()
  await run.shot('00-4', () => page.getByText(SHORT_CODE, { exact: true }))
  page.once('dialog', (d: any) => d.accept())
  await named(page, 'Cancel handover').click()
  await named(page, 'Back').click()
  await home(page)
  await run.shot('00-5', () => homeBtn(page, 'End of day'))
  await context.close()
}

/** 13: Restock count (socks arrived), counted into BACK. Test events and test socks only. */
async function topic13(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openShiftOwner: AMIRA.id })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 13')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('13-1', () => homeBtn(page, 'Restock count'))
  await homeBtn(page, 'Restock count').click()
  await named(page, 'Past event').click()
  await page.getByText('Test Event KL Bike').waitFor()
  await run.shot('13-2', () => named(page, 'Past event'))
  await page.getByRole('button', { name: /Test Event KL Bike/ }).first().click()
  await run.shot('13-3', () => page.getByRole('button', { name: /Test Event KL Bike/ }).first())
  await named(page, 'Next: count the socks').click()
  await page.getByText('No socks added yet').waitFor()
  await run.shot('13-4', () => named(page, 'Add sock'))
  for (const [sku, pairs] of [['A27', '12'], ['H12', '6']] as const) {
    await named(page, 'Add sock').click()
    await tile(page, sku).click()
    const box = page.locator(`input[aria-label^="Pairs of"]`).last()
    await box.waitFor()
    await box.fill(pairs)
  }
  await run.shot('13-5', () => page.locator('input[aria-label^="Pairs of"]').first())
  await run.shot('13-6', () => page.getByRole('button', { name: /Take photo/ }).first())
  await named(page, 'Check and confirm').click()
  await run.shot('13-7', () => exactRe(page, /^Confirm \d+ pairs?/))
  await exactRe(page, /^Confirm \d+ pairs?/).click()
  await page.getByText(/Added to back stock/).waitFor()
  await run.shot('13-8', () => page.getByRole('link', { name: /Send on WhatsApp/ }).or(page.getByRole('button', { name: /Send on WhatsApp/ })).first())
  await context.close()
}

/** Topic 14: the go-live opening count on the till (blind; the boxes start empty). */
async function topic14(browser: any, errors: string[], run: Run): Promise<void> {
  const world = newWorld({ openingNeeded: true, firstOfDay: true })
  const { context, page } = await newTill(browser, world, { me: null })
  collectErrors(page, errors, 'topic 14')
  run.page = page
  await openLogin(page)
  await signIn(page, AMIRA)
  await run.shot('14-1', () => homeBtn(page, 'Opening count'))
  await homeBtn(page, 'Opening count').click()
  const search = page.getByPlaceholder('Search SKU or name')
  await search.waitFor()
  await run.shot('14-2', () => search)
  const box = (zone: 'Display' | 'Back', sku: string) => page.getByRole('textbox', { name: `${zone} ${sku}`, exact: true })
  await box('Display', 'A27').fill('4')
  await box('Back', 'A27').fill('10')
  await run.shot('14-3', () => box('Display', 'A27'))
  const counts: [string, string, string][] = [['A28', '3', '0'], ['C9', '5', '8'], ['H12', '2', '6'], ['K3', '6', '12']]
  for (const [sku, d, b] of counts) { await box('Display', sku).fill(d); await box('Back', sku).fill(b) }
  await page.getByTestId('opening-save-state').filter({ hasText: /^Saved / }).waitFor()
  await run.shot('14-4', () => page.getByTestId('opening-progress'))
  await named(page, 'Not counted yet').click()
  await page.getByTestId('opening-line-H14').waitFor()
  await run.shot('14-5', () => named(page, 'Not counted yet'))
  for (const [sku, d, b] of [['H14', '4', '0'], ['V31', '0', '9']] as const) { await box('Display', sku).fill(d); await box('Back', sku).fill(b) }
  await named(page, 'Not counted yet').click()
  await page.getByTestId('opening-save-state').filter({ hasText: /^Saved / }).waitFor()
  await run.shot('14-6', () => exactRe(page, /^Review count/))
  await exactRe(page, /^Review count/).click()
  await named(page, 'Confirm opening count').waitFor()
  await run.shot('14-7', () => named(page, 'Confirm opening count'))
  await named(page, 'Confirm opening count').click()
  await page.getByText('Enter your PIN to confirm the opening count').waitFor()
  await run.shot('14-8', () => named(page, '1'))
  for (let i = 0; i < 4; i++) await named(page, '0').click()
  await page.getByText('The till is live').waitFor()
  await run.shot('14-9', () => named(page, 'Start shift'))
  await context.close()
}

// ── Main ──────────────────────────────────────────────────────────────────────────────────────

const TOPICS: { key: string; name: string; run: (b: any, e: string[], r: Run) => Promise<void> }[] = [
  { key: '1', name: 'sign-in', run: topic1 },
  { key: '2', name: 'start-shift', run: topic2 },
  { key: '3', name: 'sell', run: topic3 },
  { key: '4', name: 'void', run: topic4 },
  { key: '5', name: 'refill', run: topic5 },
  { key: '6', name: 'damaged-sock', run: topic6 },
  { key: '7', name: 'online-exchange', run: topic7 },
  { key: '8', name: 'sync-list', run: topic8 },
  { key: '9', name: 'handover', run: topic9 },
  { key: '11', name: 'not-on-shift', run: topic11 },
  { key: '12', name: 'end-of-day', run: topic12 },
  { key: '13', name: 'restock-count', run: topic13 },
  { key: '14', name: 'opening-count', run: topic14 },
  { key: 'walk', name: 'walkthrough', run: walkthrough },
]

async function main(): Promise<void> {
  const pw = loadPlaywright()
  const exe = process.env.CHROME_PATH ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined)
  const browser = await pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--font-render-hinting=none'] })
  const all: ManifestEntry[] = []
  const errors: string[] = []
  try {
    for (const t of TOPICS) {
      if (ONLY.length && !ONLY.includes(t.key)) continue
      const run = new Run(null)
      console.log(`topic ${t.key} ${t.name}…`)
      try {
        await t.run(browser, errors, run)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        errors.push(`topic ${t.key}: FAILED ${msg}`)
        if (process.env.DUMP_ON_FAIL && run.page) {
          const txt = await run.page.innerText('body').catch(() => '(no body)')
          console.error(`--- page text at failure (topic ${t.key}) ---\n${txt}\n---`)
          console.error(`calls: ${LAST_WORLD?.calls.join(' | ')}`)
        }
        console.error(`topic ${t.key} failed: ${msg}`)
      }
      all.push(...run.entries)
    }
  } finally {
    await browser.close()
  }

  all.sort((x, y) => x.id.localeCompare(y.id))
  const captured = new Set(all.map((e) => e.id))
  const wanted = [...SPECS.keys()]
  const missing = wanted.filter((id) => !captured.has(id))
  const notFound = all.filter((e) => !e.tap_found).map((e) => e.id)
  writeFileSync(MANIFEST_PATH, JSON.stringify({
    base_url: 'set per run (BASE_URL)', viewport: VIEWPORT, device_scale_factor: 2, clock: CLOCK_ISO,
    steps: all.filter((e) => e.kind === 'step').length,
    walkthrough_cards: all.filter((e) => e.kind === 'walkthrough').length,
    images: all.length * 2,
    tap_target_not_found: notFound,
    entries: all,
  }, null, 2) + '\n')

  console.log(`captured ${all.length} of ${wanted.length} (${all.length * 2} pictures)`)
  if (notFound.length) console.log(`tap target not found: ${notFound.join(', ')}`)
  if (missing.length) console.log(`missing: ${missing.join(', ')}`)
  if (errors.length) console.log(`errors:\n  ${errors.join('\n  ')}`)
  if (missing.length || errors.length) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
