// Central Market till screenshot pack: fixtures and route mocks.
//
// Test data only. Every /api/cm/* call is answered here (no database). The people are test PTs
// (is_test:true). Stock is never sent: tiles carry in_stock, zones and below-par rows carry no
// quantities, and the handover views carry no expected counts. Office (HQ) stock is not used.
// Photos are generated SVG placeholders; the Company QR is a placeholder too.
//
// The Playwright objects are used through the small structural types below, so this file type-checks
// without a Playwright install in the project.

export interface RouteRequest {
  url(): string
  method(): string
  postDataJSON(): unknown
}
export interface RouteLike {
  request(): RouteRequest
  fulfill(opts: { status?: number; contentType?: string; body?: string | Buffer; headers?: Record<string, string> }): Promise<void>
  continue(): Promise<void>
  abort(errorCode?: string): Promise<void>
}
export interface ContextLike {
  route(pattern: string, handler: (route: RouteLike) => Promise<void> | void): Promise<void>
}

// ── Fixed test data ────────────────────────────────────────────────────────────────────────────

/** Fixed clock for every capture, so the times on screen never change between runs. */
export const CLOCK_ISO = '2026-12-15T10:05:00+08:00'
const SHIFT_STARTED_ISO = '2026-12-15T10:00:00+08:00'
const EXPIRES_ISO = '2026-12-15T10:15:00+08:00'
export const BUSINESS_DAY = '2026-12-15'

export const AMIRA = { id: '6f1c2a10-1111-4a1e-9a00-000000000001', name: 'Test PT Amira', is_test: true }
export const BEN = { id: '6f1c2a10-2222-4b2e-9a00-000000000002', name: 'Test PT Ben', is_test: true }
export const STAFF = [AMIRA, BEN]
export const SHORT_CODE = 'K7QM2X'
const SHIFT_ID = '7a2d3b20-3333-4c3f-8b00-000000000003'
const HANDOVER_ID = '8b3e4c30-4444-4d40-8c00-000000000004'
const TOKEN_PATH = '/cm/handover/test-token-0001'

/** Refusals the till shows as "Needs attention" (any 4xx other than 401, 408, 429 or 5xx). */
export const SHORT_DISPLAY_REFUSAL = { status: 409, error: 'Not enough on display. Refill first.' }
export const NOT_ON_SHIFT_REFUSAL = { status: 409, error: 'You are not on this shift. Sign in as the PT who is on it.' }

interface ProductRow {
  n: number
  sku: string
  name: string
  category: 'ankle' | 'half' | 'crew' | 'no_show' | 'kids'
  price: number
  par: number
  colour: string
  textColour: string
  inStock: boolean
}

/** Invented test products, in the real naming style. Prices are test figures. */
export const PRODUCTS: ProductRow[] = [
  { n: 1, sku: 'A27', name: 'Plain Series - Ankle - Classic Black', category: 'ankle', price: 12, par: 6, colour: '#2b2b2b', textColour: '#ffffff', inStock: true },
  { n: 2, sku: 'A28', name: 'Plain Series - Ankle - Ocean Blue', category: 'ankle', price: 12, par: 6, colour: '#2f6fb0', textColour: '#ffffff', inStock: false },
  { n: 3, sku: 'C9', name: 'Plain Series - Crew - Classic Black', category: 'crew', price: 16, par: 4, colour: '#3a3a3a', textColour: '#ffffff', inStock: true },
  { n: 4, sku: 'H12', name: 'Plain Series - Half - Sand Beige', category: 'half', price: 14, par: 4, colour: '#d8c3a5', textColour: '#111111', inStock: true },
  { n: 5, sku: 'H14', name: 'Plain Series - Half - Forest Green', category: 'half', price: 14, par: 4, colour: '#2e6b3f', textColour: '#ffffff', inStock: true },
  { n: 6, sku: 'K3', name: 'Plain Series - For Kids (4YO to 12 YO) - Sunny Yellow', category: 'kids', price: 11.99, par: 4, colour: '#f2c230', textColour: '#111111', inStock: true },
  { n: 7, sku: 'V31', name: 'Plain Series - No Show Socks - Cloud Grey', category: 'no_show', price: 15, par: 6, colour: '#9aa0a6', textColour: '#111111', inStock: true },
]

export function productId(n: number): string {
  return `5e0a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

export function productBySku(sku: string): ProductRow {
  const p = PRODUCTS.find((x) => x.sku === sku)
  if (!p) throw new Error(`No test product ${sku}`)
  return p
}

/** Test events for the Restock count source list (names only, never real events). */
export const TEST_EVENTS = [
  { id: '9c4f5d40-5555-4e51-9d00-000000000005', name: 'Test Event KL Bike', start_date: '2026-12-12' },
  { id: '9c4f5d40-6666-4e62-9d00-000000000006', name: 'Test Event Mid Valley', start_date: '2026-12-05' },
]

export const DISCOUNT_ID = 'd-test-10'
export const DISCOUNTS = [
  { id: DISCOUNT_ID, label: 'Test 10% off', type: 'percent', params: { pct: 10 }, sort: 1 },
]

/** The five socks counted at a handover (blind: name and photo only). */
export const HANDOVER_SKUS = ['A27', 'C9', 'H12', 'H14', 'K3']

function tileOf(p: ProductRow) {
  return {
    id: productId(p.n),
    product_id: productId(p.n),
    sku: p.sku,
    name: p.name,
    price: p.price,
    image_url: photoUrl(p.sku),
    barcode: null,
    category: p.category,
    is_pair: true,
    is_patch: false,
    design: false,
    stock_per_unit: 1,
    unlimited: false,
    in_stock: p.inStock,
  }
}

function zoneOf(p: ProductRow) {
  return {
    product_id: productId(p.n),
    sku: p.sku,
    name: p.name,
    category: p.category,
    price: p.price,
    image_url: photoUrl(p.sku),
    barcode: null,
    active: true,
    par: p.par,
  }
}

/** Catalogue as the PT route returns it. No quantity field exists anywhere in it. */
export function catalogBody() {
  const sorted = [...PRODUCTS].sort((a, b) => a.sku.localeCompare(b.sku, undefined, { numeric: true }))
  return {
    tiles: sorted.map(tileOf),
    zones: sorted.map(zoneOf),
    below_par: sorted
      .filter((p) => p.sku === 'A28' || p.sku === 'H12' || p.sku === 'K3')
      .map((p) => ({ product_id: productId(p.n), sku: p.sku, name: p.name, image_url: photoUrl(p.sku), par: p.par })),
    discounts: DISCOUNTS,
    returnable: sorted.map((p) => ({ product_id: productId(p.n), sku: p.sku, name: p.name, image_url: photoUrl(p.sku), category: p.category })),
  }
}

export function photoUrl(sku: string): string {
  return `/__test-photos/${sku}.svg`
}

/** A sock-coloured block with the word TEST. Used for every product photo. */
export function sockSvg(colour: string, textColour: string, label = 'TEST', size = 300): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
    + `<rect width="${size}" height="${size}" fill="${colour}"/>`
    + `<text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="Arial, sans-serif" font-size="${Math.round(size / 5)}" font-weight="700" fill="${textColour}">${label}</text>`
    + '</svg>'
}

/** Product photo for a SKU (SVG placeholder). */
export function photoSvgFor(sku: string): string {
  const p = productBySku(sku)
  return sockSvg(p.colour, p.textColour)
}

/** The "photo taken" image for a write-off or exchange (SVG, so no real photo is needed). */
export const TEST_CAMERA_PHOTO = sockSvg('#c0392b', '#ffffff', 'TEST', 320)

/** Placeholder for the Company QR (the real DuitNow image is never used in pictures). */
export const TEST_QR_SVG = sockSvg('#ffffff', '#111111', 'TEST QR', 300)

// ── World and device state ────────────────────────────────────────────────────────────────────

export interface OpenShift {
  id: string
  staff_id: string
  helpers: string[]
  started_at: string
}

export interface HandoverRecord {
  id: string
  short_code: string
  outgoing_id: string
  incoming_id: string | null
  round: number
  state: 'waiting' | 'checking' | 'recount' | 'done'
  cash_breakdown: Record<string, number>
  cash_counted: number
  card_total: number
  recount_a: boolean
  recount_b: boolean
  result: Record<string, unknown> | null
}

export interface TillWorld {
  testMode: boolean
  firstOfDay: boolean
  openShift: OpenShift | null
  handover: HandoverRecord | null
  handoverClosed: boolean
  today: { business_day: string; sales_count: number; total: number; cash: number; card: number; qr: number; voided_count: number }
  nextSaleNo: number
  /** Refusals for the next POST /api/cm/sales calls, in order. Empty means accept. */
  salesRefusals: { status: number; error: string }[]
  /** Every API call the till made, for the run log. */
  calls: string[]
  /** True while the phone has no connection: every API request is aborted, as on a real dropped link. */
  netDown: boolean
  /** Go-live opening count (blind): null = already live. Lines hold only what PTs typed. */
  opening: OpeningMock | null
}

interface OpeningMock {
  lines: Map<string, { display: number | null; back: number | null; by: string; at: string }>
  confirmed: { at: string; by_name: string } | null
}

/** Per browser context: who is signed in on this phone. */
export interface TillDevice {
  me: string | null
}

export function newWorld(opts: { testMode?: boolean; firstOfDay?: boolean; openShiftOwner?: string | null; openingNeeded?: boolean } = {}): TillWorld {
  const owner = opts.openShiftOwner === undefined ? null : opts.openShiftOwner
  return {
    testMode: Boolean(opts.testMode),
    firstOfDay: opts.firstOfDay ?? owner === null,
    openShift: owner ? { id: SHIFT_ID, staff_id: owner, helpers: [], started_at: SHIFT_STARTED_ISO } : null,
    handover: null,
    handoverClosed: false,
    today: { business_day: BUSINESS_DAY, sales_count: 0, total: 0, cash: 0, card: 0, qr: 0, voided_count: 0 },
    nextSaleNo: 101,
    salesRefusals: [],
    calls: [],
    netDown: false,
    opening: opts.openingNeeded ? { lines: new Map(), confirmed: null } : null,
  }
}

const OPENING_GROUP: Record<string, string> = { ankle: 'Ankle', half: 'Half', crew: 'Crew', kids: 'Kids', no_show: 'No Show' }

/** The till's blind view: SKU, name parts and what PTs typed. Never a stock figure. */
function openingView(world: TillWorld) {
  const o = world.opening!
  const lines = PRODUCTS.map((p) => {
    const l = o.lines.get(productId(p.n))
    return {
      product_id: productId(p.n), sku: p.sku, name: p.name,
      detail: p.name.split(' - ').slice(2).join(' · ') || p.name,
      group: OPENING_GROUP[p.category] ?? 'Other',
      typed_display: l?.display ?? null, typed_back: l?.back ?? null,
      counted_by_name: l ? nameOf(l.by) : null, counted_at: l?.at ?? null,
    }
  })
  const counted = lines.filter((l) => l.typed_display != null && l.typed_back != null).length
  const savedAt = [...o.lines.values()].reduce<string | null>((m, l) => (!m || l.at > m ? l.at : m), null)
  return { mode: world.testMode ? 'test' : 'real', confirmed: o.confirmed, lines, total_skus: lines.length, counted_skus: counted, saved_at: savedAt }
}

function staffById(id: string | null) {
  return STAFF.find((s) => s.id === id) ?? null
}

function nameOf(id: string): string {
  return staffById(id)?.name ?? 'Unknown'
}

function stateBody(world: TillWorld, device: TillDevice) {
  const me = staffById(device.me)
  const shift = world.openShift
  return {
    staff: me,
    test_mode: world.testMode,
    live: !(world.opening && !world.opening.confirmed),
    opening: world.opening && !world.opening.confirmed
      ? { needed: true, practice_done: false, counted_skus: openingView(world).counted_skus, total_skus: PRODUCTS.length }
      : { needed: false, practice_done: true, counted_skus: 0, total_skus: 0 },
    default_float: 200,
    first_of_day: world.firstOfDay,
    device_pts: me ? [me] : [],
    open_shift: shift
      ? {
          id: shift.id,
          staff_id: shift.staff_id,
          staff_name: nameOf(shift.staff_id),
          opening_float: 200,
          started_at: shift.started_at,
          mine: device.me === shift.staff_id,
          helpers: shift.helpers.map((h) => ({ staff_id: h, staff_name: nameOf(h) })),
        }
      : null,
    handover: world.handoverClosed ? { shift_id: SHIFT_ID, ended_at: SHIFT_STARTED_ISO } : null,
    today: world.today,
  }
}

const HANDOVER_LINES = HANDOVER_SKUS.map((sku) => {
  const p = productBySku(sku)
  return { product_id: productId(p.n), sku: p.sku, name: p.name, category: p.category, image_url: photoUrl(p.sku) }
})

function incomingView(world: TillWorld, staffId: string) {
  const h = world.handover!
  const round2 = h.round > 1
  return {
    handover_id: h.id,
    state: h.state === 'done' ? 'done' : round2 ? 'recount' : 'checking',
    is_test: world.testMode,
    outgoing_name: nameOf(h.outgoing_id),
    expires_at: EXPIRES_ISO,
    round: h.round,
    kind: round2 ? 'recount' : 'spot',
    cash_mode: 'total',
    cash_required: !round2,
    lines: HANDOVER_LINES,
    you_submitted: staffId === h.incoming_id ? (round2 ? h.recount_b : false) : false,
  }
}

function outgoingStatus(world: TillWorld) {
  const h = world.handover!
  const recounting = h.state === 'recount'
  return {
    handover_id: h.id,
    state: h.state,
    is_test: world.testMode,
    expires_at: EXPIRES_ISO,
    round: h.round,
    kind: h.round > 1 ? 'recount' : 'spot',
    incoming_name: h.incoming_id ? nameOf(h.incoming_id) : null,
    recount: recounting
      ? { lines: HANDOVER_LINES, cash_required: false, you_submitted: h.recount_a, they_submitted: h.recount_b }
      : null,
    handed_over_to: h.state === 'done' && h.incoming_id ? nameOf(h.incoming_id) : null,
    result: h.state === 'done' ? h.result : null,
  }
}

function endResponse(world: TillWorld, args: { ptName: string; breakdown: Record<string, number>; cashCounted: number; cardTotal: number; closed: boolean }) {
  return {
    shift_id: SHIFT_ID,
    cash_expected: args.cashCounted,
    cash_counted: args.cashCounted,
    card_expected: args.cardTotal,
    card_terminal_total: args.cardTotal,
    qr_total: world.today.qr,
    when_label: '15/12/2026 · 10:00 AM',
    pt_name: args.ptName,
    // A matching count: no stock lines to show, so the result is "All tally".
    display: [],
    back: [],
    all_tally: true,
    is_test: world.testMode,
    cash_breakdown: args.breakdown,
    business_day: BUSINESS_DAY,
    closed_day: args.closed,
  }
}

/** Sale total as the server computes it: subtotal, then the one discount (10 percent here). */
function saleTotal(lines: { key: string; qty: number }[], discountId: string | null): number {
  const subtotal = lines.reduce((s, l) => {
    const p = PRODUCTS.find((x) => productId(x.n) === l.key)
    return s + (p ? p.price * l.qty : 0)
  }, 0)
  const discount = discountId === DISCOUNT_ID ? Math.round(subtotal * 10) / 100 : 0
  return Math.round((subtotal - discount) * 100) / 100
}

// ── Route installation ────────────────────────────────────────────────────────────────────────

const json = (route: RouteLike, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/**
 * Answers every till request for one browser context. `world` is shared by the phones of one
 * topic (the server); `device` is this phone's sign-in.
 */
export async function installTillMocks(context: ContextLike, world: TillWorld, device: TillDevice): Promise<void> {
  await context.route('**/__test-photos/**', (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop() ?? ''
    const sku = file.replace(/\.svg$/, '')
    const body = sku === 'camera' ? TEST_CAMERA_PHOTO : photoSvgFor(sku)
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body })
  })

  // The Company QR (Next image optimiser and the raw file): a placeholder, never the real image.
  await context.route('**/_next/image**', (route) => {
    const target = new URL(route.request().url()).searchParams.get('url') ?? ''
    if (!target.includes('wayne-group-qr')) return route.continue()
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: TEST_QR_SVG })
  })
  await context.route('**/wayne-group-qr.jpg**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: TEST_QR_SVG }))

  await context.route('**/api/cm/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()
    world.calls.push(`${method} ${path}`)
    if (world.netDown) return route.abort('internetdisconnected')

    if (method === 'GET' && path === '/api/cm/staff') return json(route, { staff: STAFF })
    if (method === 'GET' && path === '/api/cm/state') {
      if (!device.me) return json(route, { error: 'Sign in with your PIN.' }, 401)
      return json(route, stateBody(world, device))
    }
    if (path === '/api/cm/opening' && world.opening) {
      if (!device.me) return json(route, { error: 'Sign in with your PIN.' }, 401)
      const o = world.opening
      if (method === 'GET') return json(route, openingView(world))
      const body = (req.postDataJSON() ?? {}) as { lines: { product_id: string; display: number | null; back: number | null }[] }
      if (o.confirmed) return json(route, { error: `Already done by ${o.confirmed.by_name} at 9:00 AM.`, already_done: true, confirmed: o.confirmed }, 409)
      if (method === 'PUT') {
        const at = new Date(Date.now()).toISOString()
        for (const l of body.lines) {
          if (l.display == null && l.back == null) o.lines.delete(l.product_id)
          else o.lines.set(l.product_id, { display: l.display, back: l.back, by: device.me, at })
        }
        return json(route, { ok: true, saved: body.lines.length, saved_at: at })
      }
      if (method === 'POST') {
        const v = openingView(world)
        if (v.counted_skus < v.total_skus) return json(route, { error: `${v.total_skus - v.counted_skus} SKUs still need both boxes filled (type 0 if there are none).` }, 400)
        o.confirmed = { at: new Date(Date.now()).toISOString(), by_name: nameOf(device.me) }
        return json(route, { ok: true, test: world.testMode, skus: v.total_skus, confirmed_at: o.confirmed.at, by_name: o.confirmed.by_name })
      }
    }
    if (method === 'GET' && path === '/api/cm/catalog') {
      if (!device.me) return json(route, { error: 'Sign in with your PIN.' }, 401)
      return json(route, catalogBody())
    }
    if (method === 'POST' && path === '/api/cm/login') {
      const body = req.postDataJSON() as { staff_id: string; pin: string }
      const staff = staffById(body.staff_id)
      if (!staff) return json(route, { error: 'Not a Central Market PT.' }, 404)
      // Any PIN is accepted in the mock. The till only ever sends "0000".
      device.me = staff.id
      return json(route, { ok: true, staff })
    }
    if (method === 'POST' && path === '/api/cm/logout') {
      const body = req.postDataJSON() as { staff_id: string }
      if (body.staff_id === device.me) device.me = null
      return json(route, { ok: true })
    }

    if (method === 'POST' && path === '/api/cm/shift/open') {
      world.openShift = { id: SHIFT_ID, staff_id: device.me!, helpers: [], started_at: SHIFT_STARTED_ISO }
      world.firstOfDay = false
      return json(route, { shift_id: SHIFT_ID })
    }

    if (method === 'POST' && path === '/api/cm/sales') {
      const refusal = world.salesRefusals.shift()
      if (refusal) return json(route, { error: refusal.error }, refusal.status)
      const body = req.postDataJSON() as { payment: 'cash' | 'card' | 'qr'; lines: { key: string; qty: number }[]; discount_id: string | null }
      const total = saleTotal(body.lines, body.discount_id)
      const saleNo = world.nextSaleNo++
      world.today.sales_count += 1
      world.today.total = Math.round((world.today.total + total) * 100) / 100
      world.today[body.payment] = Math.round((world.today[body.payment] + total) * 100) / 100
      return json(route, { sale_id: `sale-test-${saleNo}`, sale_no: saleNo, total })
    }
    const voidMatch = /^\/api\/cm\/sales\/([^/]+)\/void$/.exec(path)
    if (method === 'POST' && voidMatch) {
      world.today.voided_count += 1
      return json(route, { ok: true })
    }
    if (method === 'POST' && (path === '/api/cm/refills' || path === '/api/cm/writeoffs' || path === '/api/cm/exchanges')) {
      return json(route, { ok: true, id: `test-${path.split('/').pop()}-1` })
    }
    // A dead sync item handed to the admin (parked). Only the parked id comes back.
    if (method === 'POST' && path === '/api/cm/parked') return json(route, { id: 'test-parked-1', duplicate: false })
    // Restock count: the event list and the save. No stock figure is sent back.
    if (method === 'GET' && path === '/api/cm/incoming/events') return json(route, { events: TEST_EVENTS })
    if (method === 'POST' && path === '/api/cm/incoming') {
      const body = req.postDataJSON() as { items: { qty: number }[] }
      const total = body.items.reduce((s, i) => s + i.qty, 0)
      return json(route, { incoming_id: 'test-incoming-1', total_pairs: total, duplicate: false, business_day: BUSINESS_DAY })
    }
    if (method === 'POST' && path === '/api/cm/xocks-card/check') {
      return json(route, { ok: false, error: 'Xocks Card is not used in the guide pictures.' }, 400)
    }

    // End of day (no incoming PT): the EndResponse the result screen reads.
    if (method === 'POST' && path === '/api/cm/shift/handover') {
      const body = req.postDataJSON() as { cash_counted: number; cash_breakdown: Record<string, number>; card_terminal_total: number }
      const res = endResponse(world, {
        ptName: nameOf(world.openShift?.staff_id ?? AMIRA.id),
        breakdown: body.cash_breakdown,
        cashCounted: body.cash_counted,
        cardTotal: body.card_terminal_total,
        closed: true,
      })
      world.openShift = null
      world.handoverClosed = true
      return json(route, res)
    }

    // QR and short-code handover.
    if (method === 'POST' && path === '/api/cm/handover/start') {
      const body = req.postDataJSON() as { cash_breakdown: Record<string, number>; cash_counted: number; card_terminal_total: number }
      world.handover = {
        id: HANDOVER_ID, short_code: SHORT_CODE, outgoing_id: device.me!, incoming_id: null, round: 1, state: 'waiting',
        cash_breakdown: body.cash_breakdown, cash_counted: body.cash_counted, card_total: body.card_terminal_total,
        recount_a: false, recount_b: false, result: null,
      }
      return json(route, {
        handover_id: HANDOVER_ID, short_code: SHORT_CODE, expires_at: EXPIRES_ISO, is_test: world.testMode, token_path: TOKEN_PATH,
      })
    }
    if (method === 'GET' && path === '/api/cm/handover/status') {
      if (!world.handover) return json(route, { error: 'That handover code was not found.' }, 404)
      return json(route, outgoingStatus(world))
    }
    if (method === 'POST' && path === '/api/cm/handover/cancel') {
      world.handover = null
      return json(route, { ok: true, state: 'cancelled' })
    }
    if (method === 'POST' && path === '/api/cm/handover/join') {
      const body = req.postDataJSON() as { incoming_staff_id: string; short_code?: string; token?: string }
      const h = world.handover
      const matches = h && (body.short_code === h.short_code || body.token === TOKEN_PATH.split('/').pop())
      if (!h || !matches) return json(route, { error: 'That handover code was not found. Check the code, or ask the outgoing PT to show it again.' }, 404)
      if (h.state !== 'waiting') return json(route, { error: 'Another PT has already taken this handover.' }, 409)
      h.incoming_id = body.incoming_staff_id
      h.state = 'checking'
      return json(route, incomingView(world, body.incoming_staff_id))
    }
    if (method === 'GET' && path === '/api/cm/handover/check') {
      if (!world.handover) return json(route, { error: 'That handover code was not found.' }, 404)
      const staffId = url.searchParams.get('staff_id') ?? ''
      return json(route, incomingView(world, staffId))
    }
    if (method === 'POST' && path === '/api/cm/handover/check') {
      const h = world.handover
      if (!h) return json(route, { error: 'That handover code was not found.' }, 404)
      const body = req.postDataJSON() as { incoming_staff_id: string; round: number }
      if (body.round === 1) {
        // The first count never matches in the guide story, so both PTs recount.
        h.round = 2
        h.state = 'recount'
        h.recount_a = false
        h.recount_b = false
      } else {
        h.recount_b = true
        if (h.recount_a) finishHandover(world, h)
      }
      return json(route, incomingView(world, body.incoming_staff_id))
    }
    if (method === 'POST' && path === '/api/cm/handover/recount') {
      const h = world.handover
      if (!h) return json(route, { error: 'That handover code was not found.' }, 404)
      h.recount_a = true
      if (h.recount_b) finishHandover(world, h)
      return json(route, outgoingStatus(world))
    }

    return json(route, { error: `Not mocked: ${method} ${path}` }, 404)
  })
}

/** Both PTs agree in round 2: the shift changes hands and the outgoing PT gets the closing result. */
function finishHandover(world: TillWorld, h: HandoverRecord): void {
  h.state = 'done'
  h.result = endResponse(world, {
    ptName: nameOf(h.outgoing_id),
    breakdown: h.cash_breakdown,
    cashCounted: h.cash_counted,
    cardTotal: h.card_total,
    closed: false,
  })
  world.openShift = { id: SHIFT_ID, staff_id: h.incoming_id!, helpers: [], started_at: SHIFT_STARTED_ISO }
}

/** Test-mode: the whole device is test PTs, shown by the orange banner. */
