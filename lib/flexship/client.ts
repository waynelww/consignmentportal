// Read-only Flexship portal reader. It only ever: signs in, searches, opens pages, and signs out.
// It never submits anything else (no create, change or cancel). The session cookie stays in
// memory for one run. Polite: one request at a time, at most ~2.5 per second, 15 s timeout.
//
// Credentials come only from FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD. They are sent once, in the
// sign-in POST body, and never logged or returned (errors pass through redactSecrets).
import { FLEXSHIP_PATHS, flexshipBase, redactSecrets } from './config'
import {
  findLink, parseErrorLog, parseLoginPage, parseOrderList, parseOrderSearchForm, parseTracking, signInResult,
  type FlexshipOrderRow, type OrderListResult, type Parsed, type RefusedOrder, type Scan,
} from './parse'

export class FlexshipError extends Error {
  constructor(message: string) {
    super(redactSecrets(message))
    this.name = 'FlexshipError'
  }
}

export interface FlexshipReader {
  signIn(): Promise<void>
  readOrderListPage(): Promise<Parsed<OrderListResult>>
  findOrder(referenceNo: string): Promise<Parsed<FlexshipOrderRow | null>>
  readErrorLog(): Promise<Parsed<{ rows: RefusedOrder[]; columnsFound: string[] }>>
  readTracking(trackingNo: string): Promise<Parsed<{ scans: Scan[]; unrecognised: number }>>
  signOut(): Promise<void>
  readonly requests: number
}

const MIN_GAP_MS = 400
const TIMEOUT_MS = 15_000

export class FlexshipClient implements FlexshipReader {
  private cookies = new Map<string, string>()
  private lastAt = 0
  private home: { url: string; html: string } | null = null
  private orderList: { url: string; html: string } | null = null
  requests = 0

  constructor(
    private readonly base = flexshipBase(),
    private readonly creds = { username: process.env.FLEXSHIP_USERNAME ?? '', password: process.env.FLEXSHIP_PASSWORD ?? '' },
  ) {}

  private cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  private keepCookies(res: Response) {
    const list = typeof (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (res.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : (res.headers.get('set-cookie') ?? '').split(/,(?=[^;]+=)/)
    for (const c of list) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim())
    }
  }

  /** One polite request; follows redirects by hand so every cookie is kept. Returns final URL + HTML. */
  private async request(url: string, init: { method?: 'GET' | 'POST'; form?: Record<string, string> } = {}): Promise<{ url: string; html: string }> {
    let current = new URL(url, this.base + '/').toString()
    if (!current.startsWith(this.base)) throw new FlexshipError('refused to leave the Flexship site')
    let method = init.method ?? 'GET'
    let body: string | undefined = init.form ? new URLSearchParams(init.form).toString() : undefined
    for (let hop = 0; hop < 6; hop++) {
      const wait = this.lastAt + MIN_GAP_MS - Date.now()
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      this.lastAt = Date.now()
      this.requests++
      let res: Response
      try {
        res = await fetch(current, {
          method,
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            'User-Agent': 'XCMS order tracker (read-only)',
            Accept: 'text/html,application/xhtml+xml',
            ...(this.cookies.size ? { Cookie: this.cookieHeader() } : {}),
            ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          },
          body,
        })
      } catch (e) {
        throw new FlexshipError(`could not reach Flexship (${e instanceof Error ? e.name : 'network error'})`)
      }
      this.keepCookies(res)
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location')!, current).toString()
        method = 'GET'
        body = undefined
        continue
      }
      if (res.status >= 400) throw new FlexshipError(`Flexship answered HTTP ${res.status}`)
      return { url: current, html: await res.text() }
    }
    throw new FlexshipError('too many redirects')
  }

  async signIn(): Promise<void> {
    if (!this.creds.username || !this.creds.password) throw new FlexshipError('Flexship not connected: FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD not set')
    const page = await this.request(FLEXSHIP_PATHS.login())
    if (signInResult(page.html) === 'signed_in') { this.home = page; return }
    const form = parseLoginPage(page.html)
    if (!form.ok) throw new FlexshipError(form.reason)
    const { action, usernameField, passwordField, hidden } = form.data
    const res = await this.request(new URL(action || page.url, page.url).toString(), {
      method: 'POST',
      form: { ...hidden, [usernameField]: this.creds.username, [passwordField]: this.creds.password },
    })
    const state = signInResult(res.html)
    if (state === 'captcha') throw new FlexshipError('sign-in shows a captcha: stopped (needs a person)')
    if (state === 'second_step') throw new FlexshipError('sign-in asks for a second step (code): stopped (needs a person)')
    if (state === 'bad_login') throw new FlexshipError('sign-in refused: check FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD in Vercel')
    if (state !== 'signed_in') throw new FlexshipError('sign-in: page after sign-in not recognised')
    this.home = res
  }

  private async locate(kind: 'orderList' | 'errorLog'): Promise<string> {
    const fixed = kind === 'orderList' ? FLEXSHIP_PATHS.orderList() : FLEXSHIP_PATHS.errorLog()
    if (fixed) return fixed
    if (!this.home) throw new FlexshipError('not signed in')
    const re = kind === 'orderList' ? /^(order list|orders?|all orders|manage orders?)$/i : /error log/i
    const link = findLink(this.home.html, re, this.base)
    if (!link) throw new FlexshipError(`menu: no "${kind === 'orderList' ? 'Order List' : 'Error Log'}" link found after sign-in`)
    return link
  }

  async readOrderListPage(): Promise<Parsed<OrderListResult>> {
    if (!this.orderList) this.orderList = await this.request(await this.locate('orderList'))
    return parseOrderList(this.orderList.html)
  }

  /** Search the order list by reference no (the Shopify order number, without #). */
  async findOrder(referenceNo: string): Promise<Parsed<FlexshipOrderRow | null>> {
    if (!this.orderList) this.orderList = await this.request(await this.locate('orderList'))
    const form = parseOrderSearchForm(this.orderList.html, this.orderList.url)
    if (!form.ok) return form
    const { action, method, referenceField, fields } = form.data
    const values = { ...fields, [referenceField]: referenceNo }
    const res = method === 'post'
      ? await this.request(action, { method: 'POST', form: values })
      : await this.request(`${action}${action.includes('?') ? '&' : '?'}${new URLSearchParams(values).toString()}`)
    const parsed = parseOrderList(res.html)
    if (!parsed.ok) return parsed
    return { ok: true, data: parsed.data.rows.find((r) => r.referenceNo === referenceNo) ?? null }
  }

  async readErrorLog() {
    const page = await this.request(await this.locate('errorLog'))
    return parseErrorLog(page.html)
  }

  async readTracking(trackingNo: string) {
    const page = await this.request(FLEXSHIP_PATHS.tracking(trackingNo))
    return parseTracking(page.html)
  }

  async signOut(): Promise<void> {
    try {
      await this.request(FLEXSHIP_PATHS.logout())
    } catch {
      // Best effort; the in-memory cookie is dropped either way.
    }
    this.cookies.clear()
    this.home = null
    this.orderList = null
  }
}
