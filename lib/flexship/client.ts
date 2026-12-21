// Read-only Flexship portal reader. It only ever: signs in, searches, opens pages, and signs out.
// It never submits anything else (no create, change or cancel). The session cookie stays in
// memory for one run. Polite: request STARTS are spaced 400 ms apart (at most ~2.5 per second),
// with a few requests in flight at once when the run reads orders side by side (FLEXSHIP_CONCURRENCY).
// The public tracking page is read without the session cookie (and its cookies are not kept), so
// it never waits behind the portal's per-session lock. Each request waits up to FLEXSHIP_TIMEOUT_MS
// (default 20 s); a timed-out GET is tried once more, the sign-in POST never is. A run deadline (setDeadline) caps every wait: past it the reader stops with
// FlexshipOutOfTime, which the run treats as a clean stop, not an error.
//
// Credentials come only from FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD. They are sent once, in the
// sign-in POST body, and never logged or returned (errors pass through redactSecrets).
import { FLEXSHIP_PATHS, errorLogSearchPath, flexshipBase, flexshipTimeoutMs, isLoginRoute, orderSearchPath, redactSecrets } from './config'
import {
  parseLoginPage, parseOrderErrorLog, parseOrderList, parseTracking, pickOrderRow, signInResult,
  type ErrorLogRow, type FlexshipOrderRow, type Parsed, type Scan,
} from './parse'

export class FlexshipError extends Error {
  constructor(message: string) {
    super(redactSecrets(message))
    this.name = 'FlexshipError'
  }
}

/** The run's time budget ran out before or during a Flexship request: stop reading, cleanly. */
export class FlexshipOutOfTime extends FlexshipError {
  constructor() {
    super('out of time')
    this.name = 'FlexshipOutOfTime'
  }
}

export function isOutOfTime(e: unknown): e is FlexshipOutOfTime {
  return e instanceof FlexshipOutOfTime
}

export interface FlexshipReader {
  signIn(): Promise<void>
  /** The Delivery Order row for a Shopify order number (no #). null = not in Flexship yet. */
  findOrder(referenceNo: string): Promise<Parsed<FlexshipOrderRow | null>>
  /** The Marketplace Order Error Log rows of ONE Shopify order (numeric Shopify order id). */
  readOrderErrorLog(marketplaceOrderId: string): Promise<Parsed<{ rows: ErrorLogRow[]; columnsFound: string[]; noTable?: boolean }>>
  readTracking(trackingNo: string): Promise<Parsed<{ scans: Scan[]; unrecognised: number }>>
  signOut(): Promise<void>
  /** Optional: stop with FlexshipOutOfTime instead of starting or waiting past this time (ms epoch). */
  setDeadline?(at: number): void
  readonly requests: number
  /** Optional timing, for the run summary: requests that timed out, and the slowest one. */
  readonly timeouts?: number
  readonly slowest?: { route: string; ms: number } | null
}

const MIN_GAP_MS = 400
/** Not worth starting a request with less time than this left. */
const MIN_REQUEST_MS = 2_000
/** Sign-out is best effort and short, even past the deadline. */
const SIGN_OUT_TIMEOUT_MS = 5_000

export class FlexshipClient implements FlexshipReader {
  private cookies = new Map<string, string>()
  /** When the next request may start (each request reserves its own start slot). */
  private nextAt = 0
  private signedIn = false
  requests = 0
  /** Requests tried a second time after a timeout (GET only). */
  retries = 0
  /** Requests that timed out (incl. ones cut by the run deadline). */
  timeouts = 0
  /** The slowest request this run: its route (page name only, never a number or ref) and ms. */
  slowest: { route: string; ms: number } | null = null
  private deadline = Infinity
  private readonly timeoutMs: number
  /** What sign-in saw, as routes and yes/no only (no page text, no secrets). For the connection test. */
  signInTrace: Record<string, string | number | boolean | null> = {}

  constructor(
    private readonly base = flexshipBase(),
    private readonly creds = { username: process.env.FLEXSHIP_USERNAME ?? '', password: process.env.FLEXSHIP_PASSWORD ?? '' },
    opts: { timeoutMs?: number; deadline?: number } = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? flexshipTimeoutMs()
    if (opts.deadline) this.deadline = opts.deadline
  }

  setDeadline(at: number) {
    this.deadline = at
  }

  private cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  private keepCookies(res: Response) {
    const list = typeof (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (res.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : (res.headers.get('set-cookie') ?? '').split(/,(?=[^;]+=)/)
    for (const c of list) {
      const [pair, ...attrs] = c.split(';')
      const i = pair.indexOf('=')
      if (i <= 0) continue
      const name = pair.slice(0, i).trim()
      const value = pair.slice(i + 1).trim()
      const expired = attrs.some((a) => {
        const [k, v = ''] = a.split('=').map((x) => x.trim())
        if (/^max-age$/i.test(k)) return Number(v) <= 0
        if (/^expires$/i.test(k)) return Date.parse(v) < Date.now()
        return false
      })
      if (expired || !value || value === 'deleted') this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  /**
   * One polite request; follows redirects by hand so every cookie is kept. Returns final URL + HTML.
   * A GET that times out is tried once more; a POST (the sign-in) never is. Every wait is capped
   * by the run deadline: if the deadline cuts a request short, or too little time is left to
   * start one, it throws FlexshipOutOfTime.
   */
  private async request(
    url: string,
    init: { method?: 'GET' | 'POST'; form?: Record<string, string>; final?: boolean; anonymous?: boolean } = {},
  ): Promise<{ url: string; html: string }> {
    let current = new URL(url, this.base + '/').toString()
    if (!current.startsWith(this.base)) throw new FlexshipError('refused to leave the Flexship site')
    let method = init.method ?? 'GET'
    let body: string | undefined = init.form ? new URLSearchParams(init.form).toString() : undefined
    for (let hop = 0; hop < 6; hop++) {
      const attempts = method === 'GET' && !init.final ? 2 : 1
      let got: { status: number; location: string | null; html: string } | null = null
      for (let attempt = 1; attempt <= attempts && !got; attempt++) {
        // Reserve a start slot (synchronously, so concurrent callers start in call order).
        const slot = Math.max(Date.now(), this.nextAt)
        this.nextAt = slot + MIN_GAP_MS
        const wait = slot - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        let timeout = this.timeoutMs
        let cutByDeadline = false
        if (init.final) timeout = Math.min(timeout, SIGN_OUT_TIMEOUT_MS)
        else {
          const left = this.deadline - Date.now()
          if (left < MIN_REQUEST_MS) throw new FlexshipOutOfTime()
          if (left < timeout) { timeout = left; cutByDeadline = true }
        }
        this.requests++
        if (attempt > 1) this.retries++
        const t0 = Date.now()
        const route = new URL(current).searchParams.get('route') ?? new URL(current).pathname
        const timed = () => {
          const ms = Date.now() - t0
          if (!this.slowest || ms > this.slowest.ms) this.slowest = { route, ms }
        }
        try {
          const res = await fetch(current, {
            method,
            redirect: 'manual',
            cache: 'no-store',
            signal: AbortSignal.timeout(timeout),
            headers: {
              'User-Agent': 'XCMS order tracker (read-only)',
              Accept: 'text/html,application/xhtml+xml',
              ...(this.cookies.size && !init.anonymous ? { Cookie: this.cookieHeader() } : {}),
              ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
            },
            body,
          })
          if (!init.anonymous) this.keepCookies(res)
          const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
          // The body is read under the same timeout (a slow page can stall mid-download).
          got = { status: res.status, location, html: location ? '' : await res.text() }
          timed()
        } catch (e) {
          timed()
          const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
          if (timedOut) this.timeouts++
          if (timedOut && cutByDeadline) throw new FlexshipOutOfTime()
          if (timedOut && attempt < attempts) continue // a slow GET: try once more
          throw new FlexshipError(`could not reach Flexship (${e instanceof Error ? e.name : 'network error'}${timedOut ? ` after ${Math.round(timeout / 1000)} s` : ''})`)
        }
      }
      if (!got) throw new FlexshipError('could not reach Flexship')
      if (got.location) {
        current = new URL(got.location, current).toString()
        method = 'GET'
        body = undefined
        continue
      }
      if (got.status >= 400) throw new FlexshipError(`Flexship answered HTTP ${got.status}`)
      return { url: current, html: got.html }
    }
    throw new FlexshipError('too many redirects')
  }

  /**
   * Sign in, then PROVE it: open the account page with the same cookie jar. Signed in only if
   * that page does not end on any sign-in route and shows no password box.
   */
  async signIn(): Promise<void> {
    if (!this.creds.username || !this.creds.password) throw new FlexshipError('Flexship not connected: FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD not set')
    const routeOf = (u: string) => new URL(u).searchParams.get('route')
    const page = await this.request(FLEXSHIP_PATHS.login())
    this.signInTrace = { login_route: routeOf(page.url) }
    const form = parseLoginPage(page.html)
    if (!form.ok) throw new FlexshipError(form.reason)
    const { action, usernameField, passwordField, hidden } = form.data
    // action="" (the real form) posts back to the same address.
    const target = action ? new URL(action, page.url).toString() : page.url
    const res = await this.request(target, {
      method: 'POST',
      form: { ...hidden, [usernameField]: this.creds.username, [passwordField]: this.creds.password },
    })
    const state = signInResult(res.html)
    Object.assign(this.signInTrace, {
      hidden_fields: Object.keys(hidden).sort().join(','),
      after_post_route: routeOf(res.url),
      after_post_password_box: /type\s*=\s*["']?password/i.test(res.html),
      after_post_state: state,
      cookies: [...this.cookies.keys()].sort().join(','),
    })
    if (state === 'captcha') throw new FlexshipError('sign-in shows a captcha: stopped (needs a person)')
    if (state === 'second_step') throw new FlexshipError('sign-in asks for a second step (code): stopped (needs a person)')
    const check = await this.request(FLEXSHIP_PATHS.account())
    const bounced = isLoginRoute(check.url) || /type\s*=\s*["']?password/i.test(check.html)
    Object.assign(this.signInTrace, { check_route: routeOf(check.url), check_password_box: /type\s*=\s*["']?password/i.test(check.html), signed_in: !bounced })
    if (bounced) {
      throw new FlexshipError('sign-in refused or not kept: the account page still goes to sign-in (check FLEXSHIP_USERNAME / FLEXSHIP_PASSWORD in Vercel)')
    }
    this.signedIn = true
  }

  /** The Delivery Order page filtered by one order's reference no ("#" + number). Raw page. */
  async readOrderPage(referenceNo: string): Promise<{ url: string; html: string }> {
    if (!this.signedIn) throw new FlexshipError('not signed in')
    return this.request(orderSearchPath(referenceNo))
  }

  async findOrder(referenceNo: string): Promise<Parsed<FlexshipOrderRow | null>> {
    const page = await this.readOrderPage(referenceNo)
    if (isLoginRoute(page.url)) return { ok: false, reason: 'delivery order page: went to sign-in (session lost)' }
    const parsed = parseOrderList(page.html)
    if (!parsed.ok) return parsed
    return pickOrderRow(parsed.data.rows, referenceNo)
  }

  async readOrderErrorLog(marketplaceOrderId: string) {
    if (!this.signedIn) throw new FlexshipError('not signed in')
    const page = await this.request(errorLogSearchPath(marketplaceOrderId))
    if (isLoginRoute(page.url)) return { ok: false as const, reason: 'error log: went to sign-in (session lost)' }
    return parseOrderErrorLog(page.html, marketplaceOrderId)
  }

  async readTracking(trackingNo: string): Promise<Parsed<{ scans: Scan[]; unrecognised: number }>> {
    let page: { url: string; html: string }
    try {
      // Public page: no session cookie, so it is not queued behind the session's other pages.
      page = await this.request(FLEXSHIP_PATHS.tracking(trackingNo), { anonymous: true })
    } catch (e) {
      // An HTTP error on one parcel's page is that parcel's problem: the run reads on.
      // Unreachable, timed out (after the retry) or out of time still stops the run.
      if (e instanceof FlexshipError && !(e instanceof FlexshipOutOfTime) && /^Flexship answered HTTP \d+$/.test(e.message)) {
        return { ok: false, reason: `tracking page: ${e.message}`, perOrder: true }
      }
      throw e
    }
    if (isLoginRoute(page.url)) return { ok: false, reason: 'tracking page: went to sign-in (session lost)' }
    return parseTracking(page.html)
  }

  async signOut(): Promise<void> {
    try {
      await this.request(FLEXSHIP_PATHS.logout(), { final: true })
    } catch {
      // Best effort; the in-memory cookie is dropped either way.
    }
    this.cookies.clear()
    this.signedIn = false
  }
}
