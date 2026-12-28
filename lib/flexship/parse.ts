// ALL Flexship page parsing lives here, behind small functions with typed results.
// If Flexship changes a page, fix it here (and its fixture in lib/flexship/fixtures/).
//
// Rule: never guess. Each parser returns { ok: false, reason } when the page does not look as
// expected (a missing column, no rows where rows should be), and the sync then keeps the last
// good data and shows the reason on the tracker page. Reasons name columns and counts only,
// never a customer detail.
//
// The exact HTML was not known when this was written (11 Dec notes only), so the parsers look
// for tables by their column headings and for the J&T scan labels, rather than fixed positions.

import { canonicalFlexshipStatus } from '@/lib/orders/stages'
import { mytDateTextToIso, mytTextToIso } from '@/lib/orders/time'
import type { EventKind } from '@/lib/orders/types'

/** perOrder: the problem is with this one order only (the run goes on); otherwise the page is not as expected (the run stops). */
export type Parsed<T> = { ok: true; data: T } | { ok: false; reason: string; perOrder?: boolean }

// ── Tiny HTML helpers (no DOM library in this project) ──────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z0-9#]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
}

/** Visible text of an HTML fragment, whitespace collapsed. */
export function textOf(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      // Quote-aware, so a tag such as <input onclick="a > b"> (the checkbox in the real header
      // cell) is removed whole and leaves only the text after it.
      .replace(/<[a-zA-Z\/!](?:"[^"]*"|'[^']*'|[^'">])*>/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ').trim()
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : null
}

export interface HtmlTable {
  headers: string[]
  rows: string[][]
}

/** Every <table> on the page: header texts (th, or the first row) and the body rows' cell texts. */
export function extractTables(html: string): HtmlTable[] {
  const tables: HtmlTable[] = []
  for (const tm of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const rowsHtml = [...tm[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => r[0])
    let headers: string[] = []
    const rows: string[][] = []
    for (const r of rowsHtml) {
      const ths = [...r.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((c) => textOf(c[1]))
      const tds = [...r.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => textOf(c[1]))
      if (ths.length && !tds.length && !headers.length) headers = ths
      else if (tds.length) rows.push(tds)
    }
    if (!headers.length && rows.length) headers = rows.shift()!
    tables.push({ headers, rows })
  }
  return tables
}

type ColumnSpec = Record<string, RegExp>

/** Finds the table whose headers match every required column. Returns the column positions. */
function findTable<K extends string>(
  tables: HtmlTable[],
  required: Record<K, RegExp>,
  optional: ColumnSpec = {},
): { table: HtmlTable; col: Partial<Record<string, number>> } | null {
  for (const table of tables) {
    const col: Partial<Record<string, number>> = {}
    const take = (key: string, re: RegExp) => {
      const i = table.headers.findIndex((h, idx) => re.test(h) && !Object.values(col).includes(idx))
      if (i >= 0) col[key] = i
    }
    for (const [k, re] of Object.entries(required) as [string, RegExp][]) take(k, re)
    if (!Object.keys(required).every((k) => col[k] !== undefined)) continue
    for (const [k, re] of Object.entries(optional)) take(k, re)
    return { table, col }
  }
  return null
}

const headerList = (tables: HtmlTable[]) =>
  tables.map((t) => `[${t.headers.slice(0, 8).join(' | ')}]`).join(' ').slice(0, 200) || 'no tables'

// ── Sign-in page ────────────────────────────────────────────────────────────────────────────

export interface LoginForm {
  action: string | null
  method: string
  usernameField: string
  passwordField: string
  hidden: Record<string, string>
}

const CAPTCHA_RE = /g-recaptcha|recaptcha|hcaptcha|cf-turnstile|name=["']?captcha|id=["']?captcha|captcha\.(?:png|jpg)|route=tool\/captcha/i
const SECOND_STEP_RE = /\b(otp|one[- ]time (?:password|pin|code)|verification code|2fa|two[- ]factor|authenticator)\b/i

/** The sign-in form: field names and hidden inputs. Fails on a captcha or a missing form. */
export function parseLoginPage(html: string): Parsed<LoginForm> {
  if (CAPTCHA_RE.test(html)) return { ok: false, reason: 'sign-in page shows a captcha: stopped (needs a person)' }
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((m) => m[0]).find((f) => /type\s*=\s*["']?password/i.test(f))
  if (!form) return { ok: false, reason: 'sign-in page: no form with a password box' }
  const openTag = form.match(/<form\b[^>]*>/i)![0]
  const inputs = [...form.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0])
  const hidden: Record<string, string> = {}
  let usernameField = ''
  let passwordField = ''
  for (const tag of inputs) {
    const name = attr(tag, 'name')
    if (!name) continue
    const type = (attr(tag, 'type') ?? 'text').toLowerCase()
    if (type === 'hidden') hidden[name] = attr(tag, 'value') ?? ''
    else if (type === 'password' && !passwordField) passwordField = name
    else if (['text', 'email', 'tel'].includes(type) && (!usernameField || /^(email|username|login)$/i.test(name))) usernameField = name
  }
  if (!usernameField || !passwordField) return { ok: false, reason: 'sign-in page: username or password box not found' }
  return { ok: true, data: { action: attr(openTag, 'action'), method: (attr(openTag, 'method') ?? 'post').toLowerCase(), usernameField, passwordField, hidden } }
}

export type SignInState = 'signed_in' | 'bad_login' | 'captcha' | 'second_step' | 'unknown'

/** After posting the sign-in form: did it work? */
export function signInResult(html: string): SignInState {
  const hasPassword = /type\s*=\s*["']?password/i.test(html)
  if (CAPTCHA_RE.test(html)) return 'captcha'
  if (!hasPassword && SECOND_STEP_RE.test(textOf(html)) && /<input\b/i.test(html)) return 'second_step'
  if (/logout|log out|sign out/i.test(html) && !hasPassword) return 'signed_in'
  if (hasPassword) return 'bad_login'
  return 'unknown'
}

// ── Delivery Order page (route=account/order) ───────────────────────────────────────────────
//
// Real headers (18 Dec 2026): Delivery Order ID | Shipping Note | Date Added | Shipping Deadline |
// Recipient | Delivery Method | Total(RM) | Order Status | Action. Columns are found by their
// header text, never by position. The table has no Reference No column: we load the page already
// filtered by reference no (see orderSearchPath), so its rows belong to that order. The tracking
// number is in Shipping Note when there is one. Recipient is never read.

export interface FlexshipOrderRow {
  referenceNo: string          // the Shopify order number we searched for (no #)
  deliveryOrderId: string | null
  status: string | null        // canonical status, or null when the text is not a known status
  statusText: string
  trackingNo: string | null
  courier: string | null       // Delivery Method
  dateAdded: string | null     // ISO
  stockOutDate: string | null  // ISO (not on the Delivery Order page: null)
  deliveredDate: string | null // ISO (not on the Delivery Order page: null)
  marketplace: string | null
  /** Seller SKU lines on the Delivery Order row ("KB-8B" ×1), [] when the row shows none. */
  skus?: SkuLine[]
}

export interface SkuLine { sku: string; qty: number }

export interface DeliveryOrderRow {
  deliveryOrderId: string | null
  statusText: string
  shippingNote: string
  deliveryMethod: string | null
  dateAdded: string | null
  /** Seller SKU lines read from the row (the detail row's "Seller SKU -" labels, a "Seller SKU" column, or "Seller SKU: X" text). */
  skus?: SkuLine[]
  /** "Reference No: #28119" from the row's detail row (no "#"); null/absent when there is none. */
  referenceNo?: string | null
  /** "Marketplace Order ID: #5764…" from the detail row (no "#"); null/absent when there is none. */
  marketplaceOrderId?: string | null
  /** The row's raw HTML, plus its detail row's (to match the exact "#<no>" when several rows come back). Never stored. */
  html: string
}

export interface OrderListResult {
  rows: DeliveryOrderRow[]
  columnsFound: string[]
  /** "No results" shown (an empty search), as opposed to a page we could not read. */
  empty: boolean
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Header names, normalised (lowercase, letters and digits only). */
export const DELIVERY_ORDER_COLUMNS = {
  required: {
    deliveryOrderId: ['deliveryorderid', 'deliveryorderno', 'deliveryorder'],
    shippingNote: ['shippingnote', 'shippingnotes'],
    orderStatus: ['orderstatus', 'status'],
  },
  optional: {
    dateAdded: ['dateadded'],
    deliveryMethod: ['deliverymethod'],
    shippingDeadline: ['shippingdeadline'],
    sellerSku: ['sellersku', 'sellerskus', 'sku', 'skus', 'items', 'item', 'products', 'product'],
  },
} as const
const COLUMN_LABEL: Record<string, string> = {
  deliveryOrderId: 'Delivery Order ID', shippingNote: 'Shipping Note', orderStatus: 'Order Status',
}
const EMPTY_RE = /no (results|records?|orders?|data)( found)?|tiada rekod/i
/**
 * The live portal's "nothing found" page for a Delivery Order search: no results table at all,
 * only the text "You have not made any previous orders!" (and footer tables). "Showing 0 to 0"
 * is the paging line OpenCart prints for an empty list.
 */
export const NO_ORDERS_RE = /you have not made any previous orders|showing 0 to 0\b/i

function isoOrNull(text: string | undefined): string | null {
  const t = (text ?? '').trim()
  if (!t || t === '-') return null
  const dmy = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}:\d{2}(?::\d{2})?)$/) // DD/MM/YYYY HH:MM
  if (dmy) return mytTextToIso(`${dmy[3]}-${dmy[2]}-${dmy[1]} ${dmy[4]}`)
  return mytDateTextToIso(t) ?? mytTextToIso(t)
}

interface RawCell { text: string; html: string; cls: string }
interface RawTable { cls: string; id: string; headers: RawCell[]; rows: { cls: string; html: string; cells: RawCell[] }[] }

/** Like extractTables, but keeps each cell's HTML and class (for row matching and the snapshot). */
export function extractRawTables(html: string): RawTable[] {
  const out: RawTable[] = []
  for (const tm of html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)) {
    const open = `<table ${tm[1]}>`
    const t: RawTable = { cls: attr(open, 'class') ?? '', id: attr(open, 'id') ?? '', headers: [], rows: [] }
    for (const rm of tm[2].matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
      const cell = (m: RegExpMatchArray): RawCell => ({ text: textOf(m[2]), html: m[2], cls: attr(`<x ${m[1]}>`, 'class') ?? '' })
      const ths = [...rm[2].matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)].map(cell)
      const tds = [...rm[2].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)].map(cell)
      if (ths.length && !tds.length && !t.headers.length) t.headers = ths
      else if (tds.length) t.rows.push({ cls: attr(`<tr ${rm[1]}>`, 'class') ?? '', html: rm[0], cells: tds })
    }
    // OpenCart-style tables put the headings in <td> cells of the first (thead) row.
    if (!t.headers.length && t.rows.length) t.headers = t.rows.shift()!.cells
    out.push(t)
  }
  return out
}

/** The tracking number inside a Shipping Note cell (J&T Malaysia: 12+ digits), or null. */
export function trackingFromShippingNote(text: string): string | null {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t || /^-+$/.test(t)) return null
  const digits = t.match(/(?<![A-Za-z0-9])(\d{10,20})(?![A-Za-z0-9])/)
  if (digits) return digits[1]
  const code = t.match(/(?<![A-Za-z0-9])([A-Z]{2,4}\d{8,18}[A-Z]{0,2})(?![A-Za-z0-9])/)
  if (code) return code[1]
  return null
}

/** One SKU code as Flexship shows it: letters, digits and dashes, any case ("KB-8B", "C26", "CBlack3P", "GX"). */
const SKU_CODE = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}[A-Za-z0-9])?'
/** The real Delivery Order detail row (21 Dec 2026): "… Seller SKU - KB-8B (1) H10 (2)". */
const SELLER_SKU_DASH_RE = /seller\s*skus?\s*[-–—]/i
const SKU_QTY_RE = new RegExp(`^(${SKU_CODE})\\s*\\(\\s*(\\d{1,4})\\s*\\)$`)

function addSku(out: Map<string, number>, code: string, qty: number) {
  out.set(code, (out.get(code) ?? 0) + qty)
}
const skuList = (out: Map<string, number>): SkuLine[] => [...out].map(([sku, qty]) => ({ sku, qty }))

/**
 * Seller SKU lines in a cell or row text.
 *
 * The live format (checked 21 Dec 2026 on #28119): everything after "Seller SKU -", as tokens
 * "CODE (qty)", e.g. "Seller SKU - KB-8B (1)" or "Seller SKU - H6 (1) H10 (1) H34 (1)". CODE is
 * letters/digits/dashes, any case, with or without a dash, and is kept as Flexship writes it.
 *
 * Older guesses still read (no "Seller SKU -" in the text): "Seller SKU: KB-8B x 1", "KB-8B ×2",
 * "KB-8B (Qty: 2)", "KB-8B * 2", or a bare dashed code (qty 1); those codes are upper-cased.
 * The same SKU twice adds up. Returns [] when nothing matches.
 */
export function skusFromText(text: string): SkuLine[] {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return []
  const out = new Map<string, number>()
  const dash = t.match(SELLER_SKU_DASH_RE)
  if (dash) {
    const after = t.slice(dash.index! + dash[0].length)
    const tok = new RegExp(`(?<![A-Za-z0-9-])(${SKU_CODE})\\s*\\(\\s*(\\d{1,4})\\s*\\)`, 'g')
    for (const m of after.matchAll(tok)) addSku(out, m[1], Number(m[2]))
    return skuList(out)
  }
  const CODE = '([A-Z][A-Z0-9]{0,5}(?:-[A-Z0-9]{1,8}){1,3})'
  const QTY = '(?:\\s*\\(?\\s*(?:[xX×*]|[Qq][Tt][Yy]\\s*:?)\\s*(\\d{1,3})\\)?)?'
  const labelled = new RegExp(`seller\\s*sku\\s*:?\\s*${CODE}${QTY}`, 'gi')
  const bare = new RegExp(`(?<![A-Za-z0-9-])${CODE}${QTY}(?![A-Za-z0-9-])`, 'g')
  const add = (code: string, q: string | undefined) => addSku(out, code.toUpperCase(), q ? Number(q) : 1)
  let any = false
  for (const m of t.matchAll(labelled)) { add(m[1], m[2]); any = true }
  if (!any) for (const m of t.matchAll(bare)) add(m[1], m[2])
  return skuList(out)
}

/**
 * Seller SKU lines from a Delivery Order detail row's HTML: each <span class="label …"> after the
 * <span class="label label-default">Seller SKU -</span> is one line ("KB-8B (1)"). Falls back to
 * skusFromText on the row's text when a span does not read as "CODE (qty)".
 */
export function skusFromDetailHtml(html: string): SkuLine[] {
  const spans = [...html.matchAll(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi)].map((m) => ({ cls: attr(`<x ${m[1]}>`, 'class') ?? '', text: textOf(m[2]) }))
  const at = spans.findIndex((sp) => /\blabel\b/.test(sp.cls) && SELLER_SKU_DASH_RE.test(sp.text))
  if (at >= 0) {
    const lines = spans.slice(at + 1).filter((sp) => /\blabel\b/.test(sp.cls) && sp.text)
    const out = new Map<string, number>()
    let clean = true
    for (const sp of lines) {
      const m = sp.text.match(SKU_QTY_RE)
      if (!m) { clean = false; break }
      addSku(out, m[1], Number(m[2]))
    }
    if (clean) return skuList(out)
  }
  return skusFromText(textOf(html))
}

/** "Reference No: #28119" in a detail row's text → "28119" (null when absent). */
export function referenceNoFromText(text: string): string | null {
  const m = text.match(/reference\s*no\.?\s*:?\s*#?\s*([A-Za-z0-9][A-Za-z0-9-]*)/i)
  return m ? m[1] : null
}

/** "Marketplace Order ID: #576461413000000001" in a detail row's text → "576461413000000001" (null when absent). */
export function marketplaceOrderIdFromText(text: string): string | null {
  const m = text.match(/marketplace\s*order\s*id\s*:?\s*#?\s*([A-Za-z0-9][A-Za-z0-9-]*)/i)
  return m ? m[1] : null
}

/** A Delivery Order detail row: ONE cell (colspan) under the order row, with Reference No / Seller SKU. */
const DETAIL_ROW_RE = /reference\s*no|seller\s*skus?|marketplace\s*(order|status)/i

/** "KB-8B ×1, KB-12B ×2" */
export function fmtSkus(skus: SkuLine[]): string {
  return skus.map((s) => `${s.sku} ×${s.qty}`).join(', ')
}

/** Back from fmtSkus. */
export function parseSkuText(text: string | null | undefined): SkuLine[] {
  const out: SkuLine[] = []
  for (const m of String(text ?? '').matchAll(/([A-Za-z0-9][A-Za-z0-9-]*)\s*×\s*(\d+)/g)) out.push({ sku: m[1], qty: Number(m[2]) })
  return out
}

/**
 * The Delivery Order table. Fails (never guesses) when the page is the sign-in form, or when a
 * needed column (Delivery Order ID, Shipping Note, Order Status) is missing.
 */
export function parseOrderList(html: string): Parsed<OrderListResult> {
  if (/type\s*=\s*["']?password/i.test(html)) return { ok: false, reason: 'delivery order page: shows the sign-in form (signed out)' }
  const tables = extractRawTables(html)
  const all = { ...DELIVERY_ORDER_COLUMNS.required, ...DELIVERY_ORDER_COLUMNS.optional } as Record<string, readonly string[]>
  let best: { table: RawTable; col: Record<string, number>; missing: string[] } | null = null
  for (const table of tables) {
    const heads = table.headers.length ? table.headers.map((h) => norm(h.text)) : []
    if (!heads.length) continue
    const col: Record<string, number> = {}
    for (const [k, names] of Object.entries(all)) {
      const i = heads.findIndex((h, idx) => names.includes(h) && !Object.values(col).includes(idx))
      if (i >= 0) col[k] = i
    }
    const missing = Object.keys(DELIVERY_ORDER_COLUMNS.required).filter((k) => col[k] === undefined)
    if (!best || missing.length < best.missing.length) best = { table, col, missing }
    if (!missing.length) break
  }
  if (!best || best.missing.length === Object.keys(DELIVERY_ORDER_COLUMNS.required).length) {
    // No results table, but the page says there is nothing: "not in Flexship yet", not an error.
    // A page with neither the table nor that text is still a layout change.
    if (NO_ORDERS_RE.test(textOf(html))) return { ok: true, data: { rows: [], columnsFound: [], empty: true } }
    const seen = tables.map((t) => `[${t.headers.slice(0, 9).map((h) => h.text).join(' | ')}]`).join(' ').slice(0, 200) || 'no tables'
    return { ok: false, reason: `delivery order page: no table with "Delivery Order ID", "Shipping Note" and "Order Status" columns (saw ${seen})` }
  }
  if (best.missing.length) {
    const heads = best.table.headers.map((h) => h.text).join(' | ').slice(0, 160)
    return { ok: false, reason: `delivery order page: column ${best.missing.map((k) => `"${COLUMN_LABEL[k]}"`).join(', ')} not found (headers: ${heads})` }
  }
  const { table, col } = best
  const cell = (r: RawCell[], k: string) => (col[k] !== undefined ? (r[col[k]]?.text ?? '').trim() : '')
  const rows: DeliveryOrderRow[] = []
  let empty = false
  // The live page (21 Dec 2026) shows each order as TWO <tr>: the columns, then ONE <td colspan>
  // with "Reference No: #28119 … Seller SKU - KB-8B (1)". `prev` is the order row just above.
  let prev: DeliveryOrderRow | null = null
  for (const r of table.rows) {
    if (r.cells.length === 1 && DETAIL_ROW_RE.test(r.cells[0].text)) {
      if (prev) {
        prev.html += r.html
        prev.referenceNo = referenceNoFromText(r.cells[0].text)
        prev.marketplaceOrderId = marketplaceOrderIdFromText(r.cells[0].text)
        const skus = skusFromDetailHtml(r.cells[0].html)
        if (skus.length || !prev.skus?.length) prev.skus = skus
      }
      prev = null
      continue
    }
    prev = null
    if (r.cells.length === 1 && (EMPTY_RE.test(r.cells[0].text) || NO_ORDERS_RE.test(r.cells[0].text))) { empty = true; continue }
    if (r.cells.length < Object.keys(DELIVERY_ORDER_COLUMNS.required).length) continue
    const statusText = cell(r.cells, 'orderStatus')
    const id = cell(r.cells, 'deliveryOrderId')
    if (!id && !statusText) continue
    rows.push(prev = {
      deliveryOrderId: id || null,
      statusText,
      shippingNote: cell(r.cells, 'shippingNote'),
      deliveryMethod: cell(r.cells, 'deliveryMethod') || null,
      dateAdded: isoOrNull(cell(r.cells, 'dateAdded')),
      skus: col.sellerSku !== undefined ? skusFromText(cell(r.cells, 'sellerSku')) : /seller\s*sku/i.test(textOf(r.html)) ? skusFromText(textOf(r.html)) : [],
      html: r.html,
    })
  }
  if (!rows.length && !empty && table.rows.length) {
    return { ok: false, reason: `delivery order page: ${table.rows.length} row(s) but none readable` }
  }
  return { ok: true, data: { rows, columnsFound: Object.keys(col), empty: !rows.length } }
}

/**
 * The row for one Shopify order out of a search by its reference no. No row (or only rows whose
 * Reference No is another order's) = not in Flexship yet (null, not an error). Several rows: the one whose HTML shows the exact "#<no>", else the
 * only one that is not Cancelled; otherwise the order is skipped with a reason (never guessed).
 */
export function pickOrderRow(rows: DeliveryOrderRow[], orderNo: string): Parsed<FlexshipOrderRow | null> {
  const ref = orderNo.replace(/^#/, '')
  // A row whose detail row names another Reference No is another order (the search can match a
  // longer number): drop it. Rows with no Reference No shown are kept as before.
  rows = rows.filter((r) => !r.referenceNo || r.referenceNo.toLowerCase() === ref.toLowerCase())
  if (!rows.length) return { ok: true, data: null }
  let pick: DeliveryOrderRow | undefined
  if (rows.length === 1) pick = rows[0]
  else {
    const exact = new RegExp(`(#|%23)${ref}(?!\\d)`)
    const named = rows.filter((r) => exact.test(r.html))
    const pool = named.length ? named : rows
    const live = pool.filter((r) => canonicalFlexshipStatus(r.statusText) !== 'Cancelled')
    if (pool.length === 1) pick = pool[0]
    else if (live.length === 1) pick = live[0]
    else if (!live.length) pick = pool[0]
  }
  if (!pick) return { ok: false, perOrder: true, reason: `delivery order page: ${rows.length} delivery orders for #${ref}, cannot tell which` }
  return { ok: true, data: orderRowOf(pick, ref) }
}

/**
 * The row for one TikTok / Shopee order out of a search by its marketplace order ID. Rows whose
 * detail row names another Marketplace Order ID are dropped (the filter can match a longer
 * number); several left: the only one not Cancelled, else skipped with a reason (never guessed).
 */
export function pickMarketplaceRow(rows: DeliveryOrderRow[], marketplaceOrderId: string): Parsed<FlexshipOrderRow | null> {
  const id = marketplaceOrderId.trim().replace(/^#/, '')
  rows = rows.filter((r) => !r.marketplaceOrderId || r.marketplaceOrderId.toLowerCase() === id.toLowerCase())
  if (!rows.length) return { ok: true, data: null }
  let pick: DeliveryOrderRow | undefined
  if (rows.length === 1) pick = rows[0]
  else {
    const named = rows.filter((r) => r.marketplaceOrderId?.toLowerCase() === id.toLowerCase())
    const pool = named.length ? named : rows
    const live = pool.filter((r) => canonicalFlexshipStatus(r.statusText) !== 'Cancelled')
    if (pool.length === 1) pick = pool[0]
    else if (live.length === 1) pick = live[0]
    else if (!live.length) pick = pool[0]
  }
  if (!pick) return { ok: false, perOrder: true, reason: `delivery order page: ${rows.length} delivery orders for marketplace order ${id}, cannot tell which` }
  return { ok: true, data: orderRowOf(pick, pick.referenceNo ?? id) }
}

function orderRowOf(pick: DeliveryOrderRow, ref: string): FlexshipOrderRow {
  return {
      referenceNo: ref,
      deliveryOrderId: pick.deliveryOrderId,
      status: canonicalFlexshipStatus(pick.statusText),
      statusText: pick.statusText,
      trackingNo: trackingFromShippingNote(pick.shippingNote),
      courier: pick.deliveryMethod,
      dateAdded: pick.dateAdded,
      stockOutDate: null,
      deliveredDate: null,
      marketplace: null,
      skus: pick.skus ?? [],
  }
}

// ── Structure snapshot (for tuning the reader; no customer text) ────────────────────────────

const PERSONAL_COL = /recipient|name|address|phone|mobile|email|contact|customer/i

/** A link address with every number replaced by N and every query value other than route hidden. */
export function maskHref(href: string): string {
  const h = href.trim()
  if (/^(mailto|tel|sms):/i.test(h)) return `${h.split(':')[0].toLowerCase()}:*`
  if (/^javascript:/i.test(h)) return `javascript:${h.slice(11).replace(/\d+/g, 'N').replace(/'[^']*'|"[^"]*"/g, "'*'").slice(0, 80)}`
  if (h.startsWith('#')) return '#'
  try {
    const u = new URL(h, 'http://portal.invalid')
    const q = [...u.searchParams].map(([k, v]) => `${k}=${k === 'route' ? v.replace(/\d+/g, 'N') : /^\d+$/.test(v) ? 'N' : v ? '*' : ''}`)
    const host = u.host === 'portal.invalid' ? '' : `//${u.host}`
    return `${host}${u.pathname.replace(/\d+/g, 'N')}${q.length ? `?${q.join('&')}` : ''}`
  } catch {
    return '*'
  }
}

/** Letters → a, digits → 9 (keeps the shape of a value, not the value). */
const shape = (t: string) => t.replace(/\p{L}/gu, 'a').replace(/\d/g, '9').slice(0, 40)
/** Script/onclick text: quoted addresses masked like links, other quoted strings hidden, numbers → N. */
const maskCode = (t: string) =>
  t.replace(/'([^'\n]{0,300})'|"([^"\n]{0,300})"/g, (_m, a: string | undefined, b: string | undefined) => {
    const q = a ?? b ?? ''
    return /route=|filter_|index\.php|[?&][a-z_]+=/.test(q) ? `'${maskHref(q)}'` : /^[a-z_#.\-]{0,30}$/i.test(q) ? `'${q}'` : "'*'"
  }).replace(/\d+/g, 'N').replace(/[A-Za-z0-9_-]{24,}/g, '*')

export interface PageSnapshot {
  route: string | null
  params: string[]
  shows_sign_in_form: boolean
  forms: number
  inputs: { tag: string; type: string | null; name: string | null; id: string | null; class: string | null }[]
  buttons: { id: string | null; class: string | null; text: string; onclick: string | null }[]
  tables: {
    id: string; class: string; headers: string[]; header_classes: string[]; rows: number
    sample_rows: { class: string; cells: { column: string; class: string; shape?: string; status?: string; links: string[] }[] }[]
  }[]
  links: string[]
  search_script: string[]
}

/** A redacted outline of a page: what the reader needs to be tuned, with no customer text. */
export function pageSnapshot(rawHtml: string, url: string): PageSnapshot {
  const html = rawHtml.replace(/<!--[\s\S]*?-->/g, '')
  let route: string | null = null
  let params: string[] = []
  try {
    const u = new URL(url, 'http://portal.invalid')
    route = u.searchParams.get('route')
    params = [...u.searchParams.keys()]
  } catch { /* keep nulls */ }
  const inputs = [...html.matchAll(/<(input|select|textarea)\b[^>]*>/gi)].slice(0, 40).map((m) => ({
    tag: m[1].toLowerCase(), type: attr(m[0], 'type'), name: attr(m[0], 'name'), id: attr(m[0], 'id'), class: attr(m[0], 'class'),
  }))
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)].slice(0, 20).map((m) => {
    const tag = `<button ${m[1]}>`
    const onclick = attr(tag, 'onclick')
    return { id: attr(tag, 'id'), class: attr(tag, 'class'), text: textOf(m[2]).slice(0, 30), onclick: onclick ? maskCode(onclick).slice(0, 160) : null }
  })
  const tables = extractRawTables(html).slice(0, 6).map((t) => {
    const heads = t.headers.map((h) => h.text.slice(0, 40))
    return {
      id: t.id, class: t.cls, headers: heads, header_classes: t.headers.map((h) => h.cls), rows: t.rows.length,
      sample_rows: t.rows.slice(0, 3).map((r) => ({
        class: r.cls,
        cells: r.cells.map((c, i) => {
          const column = heads[i] ?? `#${i + 1}`
          const links = [...c.html.matchAll(/<a\b[^>]*>/gi)].map((a) => maskHref(attr(a[0], 'href') ?? '')).slice(0, 4)
          const status = canonicalFlexshipStatus(c.text)
          if (PERSONAL_COL.test(column)) return { column, class: c.cls, links }
          if (status) return { column, class: c.cls, status, links }
          return { column, class: c.cls, shape: shape(c.text), links }
        }),
      })),
    }
  })
  const links = [...new Set([...html.matchAll(/<a\b[^>]*>/gi)].map((a) => maskHref(attr(a[0], 'href') ?? '')))].slice(0, 60)
  const search_script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1])
    .filter((js) => /filter_|route=account\/order/.test(js))
    .slice(0, 3)
    .map((js) => {
      const i = Math.max(0, js.search(/filter_|route=account\/order/) - 150)
      return maskCode(js.slice(i, i + 450)).replace(/\s+/g, ' ')
    })
  return { route, params, shows_sign_in_form: /type\s*=\s*["']?password/i.test(html), forms: (html.match(/<form\b/gi) ?? []).length, inputs, buttons, tables, links, search_script }
}

// ── Marketplace Order Error Log (one order) ─────────────────────────────────────────────────

/**
 * One row of the Marketplace Order Error Log, read per order with
 * `&filter_marketplace_order_id=<Shopify numeric order id>`. The whole log's first pages are full
 * of POS sales ("Location ID not match orders"), so older web-order refusals were missed there
 * (#28083, refused 19 Dec 2026 for 7 food patch SKUs with spaces, e.g. PKAM HEONG CRAB).
 */
export interface ErrorLogRow {
  /** "Affected by SKU" (as Flexship writes it; may hold spaces, e.g. PKAM HEONG CRAB). */
  sku: string | null
  /** Comments: what Flexship said ("Product not found in the product management"). */
  comment: string
  /** Date Added (ISO), or null. */
  at: string | null
  /** "Fail" (red fa-times icon), "Success" (fa-check icon, not counted), or null when there is no icon. */
  status: string | null
}

/** POS sales: Flexship logs them as "Location ID not match orders". Never a case, never link-down. */
export const POS_LOCATION_RE = /location\s*id\s*not\s*match/i

/**
 * The real filtered page (checked 21 Dec 2026 on #28083, 7 entries). Header:
 * Error Log ID | Marketplace Order ID | Information | Status | Action. Each entry is TWO <tr>:
 *  - row 1 (5 cells): checkbox + log id | <img> SHOPIFY <span class="label …">7092302577972</span> |
 *    "AGENT" Xocks Shopify, then <b><small>Affected by SKU</small></b><br><span class="label
 *    label-primary">PKAM HEONG CRAB</span> (POS entries have no "Affected by SKU") |
 *    <i class="fa fa-times" style="color:red"> (Fail) + "Date Added" <span>2026-12-19 14:17:19</span> | buttons
 *  - row 2 (1 cell, colspan 5): <b><small>Comments : </small></b>Product not found in the product management
 */
const ERROR_LOG_HEADERS = {
  info: /^information$/i,
}
const ERROR_LOG_HEADERS_OPTIONAL = {
  orderId: /marketplace\s*order/i,
  status: /^status$/i,
  logId: /error\s*log\s*id/i,
}
const COMMENTS_RE = /comments?\s*:/i
const LABEL_RE = /<span\b[^>]*class\s*=\s*["'][^"']*\blabel\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i

/** The label right after "Affected by SKU" in the Information cell (spaces kept), or null. */
function affectedSku(infoHtml: string): string | null {
  const i = infoHtml.search(/affected\s*by\s*sku/i)
  if (i < 0) return null
  const m = infoHtml.slice(i).match(LABEL_RE)
  const sku = m ? textOf(m[1]) : ''
  return sku && sku !== '-' ? sku.slice(0, 80) : null
}

/** Status icon: fa-times (red) = Fail; fa-check (green) = Success; no icon = null (counted). */
function statusFromIcon(html: string): string | null {
  if (/\bfa-(times|close|remove|ban)\b/i.test(html)) return 'Fail'
  if (/\bfa-check(-circle|-square)?\b/i.test(html)) return 'Success'
  return null
}

/**
 * The filtered error log for ONE Shopify order (real layout above). Each entry row is paired with
 * the "Comments :" row after it. An entry whose Marketplace Order ID is another order's is dropped
 * (the filter should never return one). "No results" = no rows. A page that is the error log but
 * has no table with an "Information" column is read as no rows with `noTable` set (counted in the
 * run summary, not an error: a wrong guess must not hold every case). Anything else is that
 * order's problem (perOrder).
 */
export function parseOrderErrorLog(html: string, marketplaceOrderId: string): Parsed<{ rows: ErrorLogRow[]; columnsFound: string[]; noTable?: boolean }> {
  const raw = extractRawTables(html)
  let table: (typeof raw)[number] | undefined
  const col: Partial<Record<keyof typeof ERROR_LOG_HEADERS | keyof typeof ERROR_LOG_HEADERS_OPTIONAL, number>> = {}
  for (const t of raw) {
    const idx = (re: RegExp) => t.headers.findIndex((h) => re.test(h.text))
    const info = idx(ERROR_LOG_HEADERS.info)
    if (info < 0) continue
    table = t
    col.info = info
    for (const [k, re] of Object.entries(ERROR_LOG_HEADERS_OPTIONAL) as [keyof typeof ERROR_LOG_HEADERS_OPTIONAL, RegExp][]) {
      const i = idx(re)
      if (i >= 0) col[k] = i
    }
    break
  }
  const text = textOf(html)
  if (!table) {
    if (EMPTY_RE.test(text) || NO_ORDERS_RE.test(text)) return { ok: true, data: { rows: [], columnsFound: [] } }
    const tables = extractTables(html)
    if (/error\s*log/i.test(text)) return { ok: true, data: { rows: [], columnsFound: [], noTable: true } }
    return { ok: false, reason: `error log: no table with an "Information" column (saw ${headerList(tables)})`, perOrder: true }
  }
  type Entry = { row: ErrorLogRow; orderIds: string[] | null }
  const entries: Entry[] = []
  let open: Entry | null = null
  for (const r of table.rows) {
    if (r.cells.length === 1) {
      const t = r.cells[0].text
      if (open && COMMENTS_RE.test(t)) {
        open.row.comment = t.slice(t.search(COMMENTS_RE)).replace(COMMENTS_RE, '').trim().slice(0, 300)
        open = null
      }
      continue // "No results!" or a row we do not know
    }
    if (r.cells.length <= col.info!) continue
    const cell = (k: keyof typeof col) => (col[k] !== undefined ? r.cells[col[k]!] : undefined)
    const statusCell = cell('status')
    const date = statusCell?.text.match(/\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?/)
    open = {
      row: {
        sku: affectedSku(cell('info')!.html),
        comment: '',
        at: date ? isoOrNull(date[0].replace(/\s+/g, ' ')) : null,
        status: statusCell ? statusFromIcon(statusCell.html) : null,
      },
      orderIds: cell('orderId')?.text.match(/\d{8,}/g) ?? null,
    }
    entries.push(open)
  }
  const rows = entries
    .filter((e) => e.row.comment && (!e.orderIds || e.orderIds.includes(marketplaceOrderId)))
    .map((e) => e.row)
  return { ok: true, data: { rows, columnsFound: Object.keys(col) } }
}

export interface ErrorLogVerdict {
  /** The refused reason to keep, or null when nothing counts (no rows, or only POS / non-Fail rows). */
  reason: string | null
  /** Earliest Date Added of the rows that count. */
  at: string | null
  /** "Product not found" SKUs, in page order, no repeats. */
  skus: string[]
  /** Rows ignored as POS sales ("Location ID not match orders"). */
  posIgnored: number
}

/**
 * What one order's error-log rows mean (pure). Only Fail rows count when the page shows a status.
 * POS rows are ignored. "Product not found…" rows → "Product not found: <SKU list>"; otherwise
 * the first remaining comment.
 */
export function errorLogVerdict(rows: ErrorLogRow[]): ErrorLogVerdict {
  let posIgnored = 0
  const counted = rows.filter((r) => {
    if (POS_LOCATION_RE.test(r.comment)) { posIgnored++; return false }
    return !r.status || /fail/i.test(r.status)
  })
  const notFound = counted.filter((r) => /product not found/i.test(r.comment))
  const skus = [...new Set(notFound.map((r) => r.sku).filter((x): x is string => !!x))]
  const dates = counted.map((r) => r.at).filter((x): x is string => !!x).sort()
  let reason: string | null = null
  if (notFound.length) reason = skus.length ? `Product not found: ${skus.join(', ')}` : notFound[0].comment
  else if (counted.length) reason = counted[0].comment
  return { reason: reason?.slice(0, 1000) ?? null, at: dates[0] ?? null, skus, posIgnored }
}

// ── J&T tracking page ───────────────────────────────────────────────────────────────────────

/** The six J&T scan labels (Chinese) and what they mean. */
export const SCAN_LABELS: Record<string, EventKind> = {
  快件揽收: 'picked_up',
  发件扫描: 'departed',
  到件扫描: 'arrived',
  出仓扫描: 'out_for_delivery',
  快件签收: 'delivered',
  问题件扫描: 'problem',
}

/**
 * GDEX parcels (tracking numbers starting "MY": BOOM collab orders sent by hand from Office) show
 * English statuses on the same Flexship tracking page. Matched as whole words, case-insensitive,
 * ignoring spaces, underscores and hyphens. Anything else is counted as unrecognised (no error,
 * never guessed).
 */
export const SCAN_LABELS_EN: Record<string, EventKind> = {
  pickedup: 'picked_up',
  pickup: 'picked_up',
  intransit: 'arrived', // a scan at a hub or station on the way
  departed: 'departed',
  arrived: 'arrived',
  outfordelivery: 'out_for_delivery',
  delivered: 'delivered',
  failed: 'problem',
  faileddelivery: 'problem',
  exception: 'problem',
  return: 'problem',
  returnedtosender: 'problem',
  onhold: 'problem',
}

/** Event kind for a scan label (Chinese, possibly with extra text around it; or a GDEX English status), or null. */
export function mapScanLabel(label: string): EventKind | null {
  const en = SCAN_LABELS_EN[label.replace(/[\s_-]+/g, '').toLowerCase()]
  if (en) return en
  // Longest first, so 问题件扫描 is not mistaken for a shorter label.
  for (const key of Object.keys(SCAN_LABELS).sort((a, b) => b.length - a.length)) {
    if (label.includes(key)) return SCAN_LABELS[key]
  }
  return null
}

export interface Scan {
  at: string           // ISO
  kind: EventKind | null
  label: string        // the raw label text (Chinese)
  place: string | null
}

const DATETIME_RE = /(\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?)/

function placeFrom(text: string, cells: string[] | null, placeCol: number | undefined): string | null {
  if (cells && placeCol !== undefined) return cells[placeCol]?.trim() || null
  const bracket = text.match(/【([^】]+)】/) ?? text.match(/\[([^\]]+)\]/)
  return bracket ? bracket[1].trim() : null
}

/**
 * Scans on a parcel's tracking page. Reads table rows first (time | label | place, in any order,
 * found by headings or by content); falls back to list items / text blocks with a date-time.
 */
const TRACKING_ITEM_RE = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\btracking-item\b[^"']*["'][^>]*>/gi
const TRACKING_LIST_RE = /<div\b[^>]*\b(?:id\s*=\s*["']tracking["']|class\s*=\s*["'][^"']*\btracking-list\b[^"']*["'])/i

function classDiv(html: string, cls: string): string | null {
  const re = new RegExp(`<div\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${cls}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/div>`, 'i')
  const m = html.match(re)
  return m ? m[1] : null
}

const DMY_DATETIME_RE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}:\d{2}(?::\d{2})?)/

/**
 * Date and time of a tracking item as "YYYY-MM-DD HH:MM[:SS]" (Malaysia time), or null.
 * J&T items show "2026-12-18 09:00:43"; GDEX items show "19/11/2026 12:06:07" (day first,
 * as everywhere on Flexship).
 */
export function itemDateTime(text: string): string | null {
  const iso = text.match(DATETIME_RE)
  if (iso) return iso[1].replace(/\//g, '-')
  const d = text.match(DMY_DATETIME_RE)
  if (!d) return null
  const [, day, month, year, time] = d
  if (+month < 1 || +month > 12 || +day < 1 || +day > 31) return null
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')} ${time}`
}

/**
 * The .tracking-item scans of the real tracking page (J&T or GDEX), or null if the page has no tracking list.
 * `found` counts the item blocks seen, including any without a readable date.
 */
export function trackingItems(html: string): { found: number; items: { date: string; label: string; place: string | null }[] } | null {
  // Comments and scripts out: the live page's script builds more "tracking-item" blocks from
  // JSON templates, which are not scans.
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[\s\S]*?<\/script>/gi, '')
  const starts = [...clean.matchAll(TRACKING_ITEM_RE)].map((m) => m.index!)
  if (!starts.length) return TRACKING_LIST_RE.test(clean) ? { found: 0, items: [] } : null
  const out: { date: string; label: string; place: string | null }[] = []
  for (let i = 0; i < starts.length; i++) {
    const chunk = clean.slice(starts[i], starts[i + 1] ?? clean.length)
    const dateHtml = classDiv(chunk, 'date')
    const contentHtml = classDiv(chunk, 'content')
    if (dateHtml == null) continue
    const when = itemDateTime(textOf(dateHtml))
    if (!when) continue
    const content = contentHtml ?? ''
    const spanAt = content.search(/<span\b/i)
    const label = textOf(spanAt >= 0 ? content.slice(0, spanAt) : content)
    const span = content.match(/<span\b[^>]*>([\s\S]*?)<\/span>/i)
    const place = span ? textOf(span[1]).replace(/^[\s,，]+|[\s,，]+$/g, '').replace(/\s+/g, ' ') : ''
    out.push({ date: when, label, place: place || null })
  }
  return { found: starts.length, items: out }
}

export function parseTracking(html: string): Parsed<{ scans: Scan[]; unrecognised: number }> {
  const scans: Scan[] = []
  let unrecognised = 0
  // The real J&T page (orderTrackingSearch&inline=1) has no table: each scan is
  // a nested <div class="tracking-item"> with a .date and a .content div,
  // newest first. "outfordelivery" on the newest item is only a CSS marker.
  const list = trackingItems(html)
  if (list) {
    for (const it of list.items) {
      const at = mytTextToIso(it.date.replace(/\//g, '-'))
      if (!at) continue
      const kind = mapScanLabel(it.label)
      if (!kind) unrecognised++
      scans.push({ at, kind, label: it.label.slice(0, 80), place: it.place })
    }
    // A tracking list with no items is a parcel with no scans yet.
    if (!list.found) return { ok: true, data: { scans: [], unrecognised: 0 } }
    if (!scans.length) return { ok: false, reason: 'tracking page: tracking items have no readable date and time', perOrder: true }
    scans.sort((a, b) => a.at.localeCompare(b.at))
    return { ok: true, data: { scans, unrecognised } }
  }
  const tables = extractTables(html).filter((t) => t.rows.some((r) => r.some((c) => DATETIME_RE.test(c))))
  const blocks: { text: string; cells: string[] | null; placeCol?: number }[] = []
  for (const t of tables) {
    const placeCol = t.headers.findIndex((h) => /location|place|地点|网点|city|station/i.test(h))
    for (const r of t.rows) blocks.push({ text: r.join(' '), cells: r, placeCol: placeCol >= 0 ? placeCol : undefined })
  }
  if (!blocks.length) {
    for (const m of html.matchAll(/<(li|div|p)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const text = textOf(m[2])
      if (DATETIME_RE.test(text) && !/<(li|div|p)\b/i.test(m[2])) blocks.push({ text, cells: null })
    }
  }
  for (const b of blocks) {
    const dt = b.text.match(DATETIME_RE)
    if (!dt) continue
    const at = mytTextToIso(dt[1].replace(/\//g, '-'))
    if (!at) continue
    const kind = mapScanLabel(b.text)
    const label = Object.keys(SCAN_LABELS).find((k) => b.text.includes(k)) ?? b.text.replace(dt[1], '').trim().slice(0, 80)
    if (!kind) unrecognised++
    scans.push({ at, kind, label, place: placeFrom(b.text, b.cells, b.placeCol) })
  }
  if (!scans.length) {
    const text = textOf(html)
    if (/no (record|result|tracking)|not found|tiada/i.test(text)) return { ok: true, data: { scans: [], unrecognised: 0 } }
    // One parcel's page: the run reads on (perOrder).
    return { ok: false, reason: 'tracking page: no scan rows with a date and time found', perOrder: true }
  }
  scans.sort((a, b) => a.at.localeCompare(b.at))
  return { ok: true, data: { scans, unrecognised } }
}
