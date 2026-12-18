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

export type Parsed<T> = { ok: true; data: T } | { ok: false; reason: string }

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
    else if (['text', 'email', 'tel'].includes(type) && !usernameField) usernameField = name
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

/** Absolute address of the first link whose text matches `re` (menu discovery after sign-in). */
export function findLink(html: string, re: RegExp, base: string): string | null {
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(`<a ${m[1]}>`, 'href')
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue
    if (re.test(textOf(m[2]))) return new URL(href, base + '/').toString()
  }
  return null
}

// ── Order list ──────────────────────────────────────────────────────────────────────────────

export interface FlexshipOrderRow {
  referenceNo: string
  status: string | null       // canonical status, or null when the text is not a known status
  statusText: string
  trackingNo: string | null
  courier: string | null
  dateAdded: string | null    // ISO
  stockOutDate: string | null // ISO
  deliveredDate: string | null // ISO
  marketplace: string | null
}

export interface OrderListResult {
  rows: FlexshipOrderRow[]
  columnsFound: string[]
  /** "No results" shown (an empty search), as opposed to a page we could not read. */
  empty: boolean
}

const ORDER_COLUMNS = {
  referenceNo: /reference/i,
  status: /^(order\s*)?status$/i,
}
const ORDER_OPTIONAL = {
  trackingNo: /tracking|awb|airway|consignment/i,
  courier: /courier|logistic|shipping (provider|method|company)/i,
  dateAdded: /date\s*added|created/i,
  stockOutDate: /stock\s*-?\s*out/i,
  deliveredDate: /deliver/i,
  marketplace: /marketplace|platform|channel|store/i,
}
const EMPTY_RE = /no (results|records?|orders?|data)( found)?|tiada rekod/i

function isoOrNull(text: string | undefined): string | null {
  const t = (text ?? '').trim()
  if (!t || t === '-') return null
  return mytDateTextToIso(t) ?? mytTextToIso(t)
}

export function parseOrderList(html: string): Parsed<OrderListResult> {
  const tables = extractTables(html)
  const found = findTable(tables, ORDER_COLUMNS, ORDER_OPTIONAL)
  if (!found) {
    return { ok: false, reason: `order list: no table with "Reference No" and "Status" columns (saw ${headerList(tables)})` }
  }
  const { table, col } = found
  const cell = (r: string[], k: string) => (col[k] !== undefined ? (r[col[k]!] ?? '').trim() : '')
  const rows: FlexshipOrderRow[] = []
  let empty = false
  for (const r of table.rows) {
    if (r.length === 1 && EMPTY_RE.test(r[0])) { empty = true; continue }
    const ref = cell(r, 'referenceNo').replace(/^#/, '')
    if (!ref) continue
    const statusText = cell(r, 'status')
    rows.push({
      referenceNo: ref,
      status: canonicalFlexshipStatus(statusText),
      statusText,
      trackingNo: cell(r, 'trackingNo').replace(/\s+/g, '') || null,
      courier: cell(r, 'courier') || null,
      dateAdded: isoOrNull(cell(r, 'dateAdded')),
      stockOutDate: isoOrNull(cell(r, 'stockOutDate')),
      deliveredDate: isoOrNull(cell(r, 'deliveredDate')),
      marketplace: cell(r, 'marketplace') || null,
    })
  }
  if (!rows.length && !empty && table.rows.length) {
    return { ok: false, reason: `order list: ${table.rows.length} row(s) but none with a reference number` }
  }
  return { ok: true, data: { rows, columnsFound: Object.keys(col), empty: empty || !rows.length } }
}

/** The order list's filter form, to search by reference no (the only form field we fill). */
export interface SearchForm {
  action: string
  method: 'get' | 'post'
  referenceField: string
  fields: Record<string, string>
}

export function parseOrderSearchForm(html: string, pageUrl: string): Parsed<SearchForm> {
  for (const fm of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)) {
    const form = fm[0]
    const openTag = form.match(/<form\b[^>]*>/i)![0]
    const fields: Record<string, string> = {}
    let referenceField = ''
    for (const im of form.matchAll(/<(input|select)\b[^>]*>/gi)) {
      const tag = im[0]
      const name = attr(tag, 'name')
      if (!name) continue
      const type = (attr(tag, 'type') ?? 'text').toLowerCase()
      if (['submit', 'button', 'checkbox', 'radio', 'file'].includes(type)) continue
      if (/reference/i.test(name) || /reference/i.test(attr(tag, 'placeholder') ?? '') || /reference/i.test(attr(tag, 'id') ?? '')) {
        referenceField ||= name
      }
      fields[name] = type === 'hidden' ? attr(tag, 'value') ?? '' : ''
    }
    if (referenceField) {
      const action = new URL(attr(openTag, 'action') || pageUrl, pageUrl).toString()
      return { ok: true, data: { action, method: (attr(openTag, 'method') ?? 'get').toLowerCase() === 'post' ? 'post' : 'get', referenceField, fields } }
    }
  }
  return { ok: false, reason: 'order list: no filter form with a "reference no" box' }
}

// ── Marketplace Order Error Log ─────────────────────────────────────────────────────────────

export interface RefusedOrder {
  referenceNo: string
  reason: string
  at: string | null
}

export function parseErrorLog(html: string): Parsed<{ rows: RefusedOrder[]; columnsFound: string[] }> {
  const tables = extractTables(html)
  const found = findTable(tables, { referenceNo: /reference|order\s*(no|id|number|#)/i, reason: /reason|error|message|remark/i }, { at: /date|time/i })
  if (!found) {
    if (EMPTY_RE.test(textOf(html)) && /error log/i.test(textOf(html))) return { ok: true, data: { rows: [], columnsFound: [] } }
    return { ok: false, reason: `error log: no table with "Reference No" and "Reason" columns (saw ${headerList(tables)})` }
  }
  const { table, col } = found
  const rows: RefusedOrder[] = []
  for (const r of table.rows) {
    if (r.length === 1 && EMPTY_RE.test(r[0])) continue
    const ref = (r[col.referenceNo!] ?? '').trim().replace(/^#/, '')
    const reason = (r[col.reason!] ?? '').trim()
    if (!ref || !reason) continue
    rows.push({ referenceNo: ref, reason: reason.slice(0, 300), at: col.at !== undefined ? isoOrNull(r[col.at]) : null })
  }
  return { ok: true, data: { rows, columnsFound: Object.keys(col) } }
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

/** Event kind for a scan label (Chinese, possibly with extra text around it), or null. */
export function mapScanLabel(label: string): EventKind | null {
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
export function parseTracking(html: string): Parsed<{ scans: Scan[]; unrecognised: number }> {
  const scans: Scan[] = []
  let unrecognised = 0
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
    return { ok: false, reason: 'tracking page: no scan rows with a date and time found' }
  }
  scans.sort((a, b) => a.at.localeCompare(b.at))
  return { ok: true, data: { scans, unrecognised } }
}
