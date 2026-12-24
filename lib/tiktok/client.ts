// TikTok Shop Partner API client — READ-ONLY. Only the calls in ROUTES may be made; anything else
// throws before a request is made (nothing that ships, cancels, refunds, chats or changes stock or
// prices). The app secret and tokens stay on the server and are never logged; logs hold the API path
// and TikTok's error code only (never a URL: the token URLs carry the app secret).
import type { TikTokConfig } from './env'
import { TikTokError, isAuthError, isRateLimit, isScopeError } from './errors'
import { tiktokSign, unixNow } from './sign'
import { expiryMs, type TikTokConn, type TikTokShop, type TikTokStore, type TikTokTokens } from './token'

export const PATHS = {
  authorize: '/open/authorize',
  tokenGet: '/api/v2/token/get',
  tokenRefresh: '/api/v2/token/refresh',
  shops: '/authorization/202309/shops',
  orderSearch: '/order/202309/orders/search',
  orderDetail: '/order/202309/orders',
} as const
export const trackingPath = (orderId: string) => `/fulfillment/202309/orders/${orderId}/tracking`

/** The read-only allow-list: method + path (the tracking path takes a numeric order id). */
export const ROUTES: readonly { method: 'GET' | 'POST'; path: string | RegExp }[] = [
  { method: 'GET', path: PATHS.authorize }, // browser redirect only, never fetched by the server
  { method: 'GET', path: PATHS.tokenGet },
  { method: 'GET', path: PATHS.tokenRefresh },
  { method: 'GET', path: PATHS.shops },
  { method: 'POST', path: PATHS.orderSearch },
  { method: 'GET', path: PATHS.orderDetail },
  { method: 'GET', path: /^\/fulfillment\/202309\/orders\/\d{6,25}\/tracking$/ },
]

export function isAllowed(method: string, path: string): boolean {
  return ROUTES.some((r) => r.method === method && (typeof r.path === 'string' ? r.path === path : r.path.test(path)))
}
export function assertAllowed(method: string, path: string) {
  if (!isAllowed(method, path)) throw new Error(`TikTok path not allowed (read-only): ${method} ${path}`)
}

/** Refresh when the access token has less than this left. */
export const REFRESH_MARGIN_MS = 10 * 60 * 1000
const DEFAULT_ACCESS_LIFE_S = 7 * 86_400
const DEFAULT_REFRESH_LIFE_S = 30 * 86_400

type Json = Record<string, unknown>
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface TikTokClientOpts {
  cfg: TikTokConfig
  store: TikTokStore
  fetch?: FetchLike
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Called once when the connection first turns 'disconnected' (the in-app alert). */
  onDisconnected?: () => Promise<void>
  /** Wait before the one retry after a rate limit (default 2 s, or Retry-After up to 10 s). */
  rateLimitWaitMs?: number
  timeoutMs?: number
}

// One refresh at a time in this server process (single-flight).
const inflight = new Map<string, Promise<TikTokConn>>()

/** The "Connect TikTok Shop" link. The redirect is the one registered on the app (not a parameter). */
export function authorizeUrl(cfg: TikTokConfig, state: string): string {
  assertAllowed('GET', PATHS.authorize)
  return `${cfg.authorizeBase}${PATHS.authorize}?${new URLSearchParams({ service_id: cfg.serviceId, state })}`
}

interface Answer { status: number; body: Json; retryAfter: number | null }

export class TikTokClient {
  private f: FetchLike
  private now: () => number
  private sleep: (ms: number) => Promise<void>
  constructor(private o: TikTokClientOpts) {
    this.f = o.fetch ?? ((u, i) => fetch(u, i))
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  private async send(method: 'GET' | 'POST', path: string, url: string, init: RequestInit): Promise<Answer> {
    assertAllowed(method, path)
    let res: Response
    try {
      res = await this.f(url, { ...init, method, signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000), cache: 'no-store' })
    } catch (e) {
      console.error(`[tiktok] ${path} network error: ${(e as Error)?.name ?? 'error'}`)
      throw new TikTokError('network', 'Could not reach TikTok')
    }
    const body = (await res.json().catch(() => ({}))) as Json
    const ra = Number(res.headers.get('retry-after'))
    return { status: res.status, body, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null }
  }

  /** Runs once; a rate limit waits and retries once, then gives up with "busy". */
  private async withRateLimit(path: string, run: () => Promise<Answer>): Promise<Answer> {
    let r = await run()
    if (isRateLimit(r.status, Number(r.body.code))) {
      await this.sleep(r.retryAfter ? Math.min(r.retryAfter * 1000, 10_000) : this.o.rateLimitWaitMs ?? 2000)
      r = await run()
      if (isRateLimit(r.status, Number(r.body.code))) {
        console.error(`[tiktok] ${path} rate limited twice`)
        throw new TikTokError('busy', 'TikTok is busy')
      }
    }
    return r
  }

  // ── Tokens (auth host) ─────────────────────────────────────────────────────────────────────
  private async tokenCall(path: string, params: Record<string, string>): Promise<Json> {
    const { cfg } = this.o
    const q = new URLSearchParams({ app_key: cfg.appKey, app_secret: cfg.appSecret, ...params })
    const r = await this.withRateLimit(path, () => this.send('GET', path, `${cfg.tokenBase}${path}?${q}`, { headers: { 'content-type': 'application/json' } }))
    const code = Number(r.body.code ?? (r.status >= 400 ? r.status : 0))
    if (code !== 0 || r.status >= 400) {
      console.error(`[tiktok] ${path} failed: ${code || `HTTP ${r.status}`}`)
      throw new TikTokError('api', String(r.body.message || `HTTP ${r.status}`), String(code || `http_${r.status}`))
    }
    return (r.body.data ?? {}) as Json
  }

  private tokensFrom(d: Json): TikTokTokens {
    const accessToken = String(d.access_token ?? '')
    const refreshToken = String(d.refresh_token ?? '')
    if (!accessToken || !refreshToken) throw new TikTokError('api', 'TikTok did not return tokens', 'no_tokens')
    const now = this.now()
    return {
      accessToken,
      refreshToken,
      accessExpiresAt: expiryMs(d.access_token_expire_in, now, DEFAULT_ACCESS_LIFE_S),
      refreshExpiresAt: expiryMs(d.refresh_token_expire_in, now, DEFAULT_REFRESH_LIFE_S),
      status: null,
    }
  }

  /** Exchange the auth code from the connect redirect for tokens (grant_type=authorized_code). */
  async exchangeCode(authCode: string): Promise<TikTokTokens> {
    return this.tokensFrom(await this.tokenCall(PATHS.tokenGet, { auth_code: authCode, grant_type: 'authorized_code' }))
  }

  private async disconnect(why: string): Promise<never> {
    console.error(`[tiktok] disconnected: ${why}`)
    const first = await this.o.store.markDisconnected()
    if (first && this.o.onDisconnected) await this.o.onDisconnected().catch(() => {})
    throw new TikTokError('disconnected', 'TikTok disconnected — reconnect')
  }

  /** The current connection with an access token good for 10+ minutes (refreshing if needed). */
  async connection(force = false): Promise<TikTokConn> {
    const { cfg, store } = this.o
    if (cfg.missing.length) throw new TikTokError('missing_env', cfg.missing.join(', '))
    const conn = await store.load()
    if (!conn) throw new TikTokError('not_connected', 'No TikTok shop connected')
    if (conn.tokens.status === 'disconnected') throw new TikTokError('disconnected', 'TikTok disconnected — reconnect')
    if (!force && conn.tokens.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return conn
    const key = `tiktok:${conn.shop.shopId}`
    const running = inflight.get(key)
    if (running) return running
    const p = this.refresh(conn, force).finally(() => inflight.delete(key))
    inflight.set(key, p)
    return p
  }

  private async refresh(seen: TikTokConn, force: boolean): Promise<TikTokConn> {
    // Another server may have refreshed already: read again first.
    const conn = (await this.o.store.load()) ?? seen
    const t = conn.tokens
    if (t.status === 'disconnected') throw new TikTokError('disconnected', 'TikTok disconnected — reconnect')
    if (t.accessToken !== seen.tokens.accessToken && t.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return conn
    if (!force && t.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return conn
    if (t.refreshExpiresAt && t.refreshExpiresAt <= this.now()) return this.disconnect('refresh token expired')
    let next: TikTokTokens
    try {
      next = this.tokensFrom(await this.tokenCall(PATHS.tokenRefresh, { refresh_token: t.refreshToken, grant_type: 'refresh_token' }))
    } catch (e) {
      if (e instanceof TikTokError && (e.kind === 'network' || e.kind === 'busy')) throw e
      return this.disconnect(`refresh refused (${e instanceof TikTokError ? e.code : 'error'})`)
    }
    await this.o.store.saveTokens(next)
    return { ...conn, tokens: next }
  }

  // ── Shop API ───────────────────────────────────────────────────────────────────────────────
  /** One signed call with a given token (no refresh handling). */
  private signed(method: 'GET' | 'POST', path: string, accessToken: string, params: Record<string, string>, body?: Json): Promise<Answer> {
    const { cfg } = this.o
    return this.withRateLimit(path, () => {
      const query: Record<string, string> = { ...params, app_key: cfg.appKey, timestamp: String(unixNow(this.now())) }
      const raw = body ? JSON.stringify(body) : ''
      const q = new URLSearchParams({ ...query, sign: tiktokSign(cfg.appSecret, path, query, raw) })
      return this.send(method, path, `${cfg.apiBase}${path}?${q}`, {
        headers: { 'content-type': 'application/json', 'x-tts-access-token': accessToken },
        ...(body ? { body: raw } : {}),
      })
    })
  }

  private fail(path: string, r: Answer): never {
    const code = Number(r.body.code ?? 0)
    const msg = String(r.body.message ?? '')
    console.error(`[tiktok] ${path} failed: ${code || `HTTP ${r.status}`}`)
    if (isScopeError(code)) throw new TikTokError('scope', 'Scope not granted', String(code))
    if (r.status === 404 || /not.?(found|exist)/i.test(msg)) throw new TikTokError('not_found', 'TikTok has no such order', String(code || 404))
    throw new TikTokError('api', msg || `HTTP ${r.status}`, String(code || `http_${r.status}`))
  }

  /** Shop call with the saved connection. An auth error refreshes once and retries, then disconnects. */
  async shopCall(method: 'GET' | 'POST', path: string, params: Record<string, string> = {}, body?: Json, opts: { cipher?: boolean } = {}): Promise<Json> {
    const withCipher = opts.cipher ?? true
    const call = (c: TikTokConn) => this.signed(method, path, c.tokens.accessToken, withCipher ? { ...params, shop_cipher: c.shop.shopCipher } : params, body)
    let r = await call(await this.connection())
    const bad = (a: Answer) => isAuthError(a.status, Number(a.body.code ?? 0), String(a.body.message ?? ''))
    if (bad(r)) {
      r = await call(await this.connection(true))
      if (bad(r)) return this.disconnect(`token refused (${Number(r.body.code) || r.status})`)
    }
    if (Number(r.body.code ?? 0) !== 0 || r.status >= 400) this.fail(path, r)
    return (r.body.data ?? {}) as Json
  }

  /** Get Authorized Shops with a token that is not saved yet (the connect callback). */
  async shopsWithToken(accessToken: string): Promise<TikTokShop[]> {
    const r = await this.signed('GET', PATHS.shops, accessToken, {})
    if (Number(r.body.code ?? 0) !== 0 || r.status >= 400) this.fail(PATHS.shops, r)
    return shopsOf((r.body.data ?? {}) as Json, this.now())
  }

  /** Get Authorized Shops with the saved connection (Test connection). Takes no shop_cipher. */
  async shops(): Promise<TikTokShop[]> {
    return shopsOf(await this.shopCall('GET', PATHS.shops, {}, undefined, { cipher: false }), this.now())
  }
}

function shopsOf(d: Json, now: number): TikTokShop[] {
  const list = (Array.isArray(d.shops) ? d.shops : []) as Json[]
  return list.filter((s) => s.id && s.cipher).map((s) => ({
    shopId: String(s.id), shopCipher: String(s.cipher), shopName: s.name ? String(s.name) : null,
    region: s.region ? String(s.region) : null, connectedAt: new Date(now).toISOString(),
  }))
}

/** The shop to save: the Malaysia one if there are several, else the first. */
export const pickShop = (shops: TikTokShop[]) => shops.find((s) => s.region === 'MY') ?? shops[0] ?? null
