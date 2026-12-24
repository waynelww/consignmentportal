// Shopee Open API v2 client — READ-ONLY. The only paths it will call are in ALLOWED_PATHS; anything
// else throws before a request is made (nothing that ships, cancels, refunds, chats or changes
// stock/prices). Tokens and the partner key stay on the server and are never logged; logs hold the
// API path and Shopee's error code only.
import type { ShopeeConfig } from './env'
import { ShopeeError, isAuthErrorCode, isRateLimit } from './errors'
import { signPublic, signShop, unixNow } from './sign'
import type { ShopeeConn, ShopeeStore } from './store'

export const PATHS = {
  authPartner: '/api/v2/shop/auth_partner',
  tokenGet: '/api/v2/auth/token/get',
  refresh: '/api/v2/auth/access_token/get',
  shopInfo: '/api/v2/shop/get_shop_info',
  orderList: '/api/v2/order/get_order_list',
  orderDetail: '/api/v2/order/get_order_detail',
  trackingNumber: '/api/v2/logistics/get_tracking_number',
  trackingInfo: '/api/v2/logistics/get_tracking_info',
} as const
export const ALLOWED_PATHS: readonly string[] = Object.values(PATHS)

/** Refresh when the access token has less than this left. */
export const REFRESH_MARGIN_MS = 10 * 60 * 1000
/** Shopee's refresh token lives 30 days. */
export const REFRESH_TOKEN_LIFE_MS = 30 * 86_400_000
const DEFAULT_ACCESS_LIFE_S = 4 * 3600

type Json = Record<string, unknown>
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface ShopeeClientOpts {
  cfg: ShopeeConfig
  store: ShopeeStore
  fetch?: FetchLike
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Called once when the connection first turns 'disconnected' (the in-app alert). */
  onDisconnected?: () => Promise<void>
  /** Wait before the one retry after a rate limit (default 2 s). */
  rateLimitWaitMs?: number
  timeoutMs?: number
}

// One refresh at a time per shop in this server process (single-flight).
const inflight = new Map<string, Promise<ShopeeConn>>()

export function assertAllowed(path: string) {
  if (!ALLOWED_PATHS.includes(path)) throw new Error(`Shopee path not allowed (read-only): ${path}`)
}

/** The Shopee "Connect" link (shop/auth_partner). */
export function authPartnerUrl(cfg: ShopeeConfig, redirect: string, now = Date.now()): string {
  const ts = unixNow(now)
  const q = new URLSearchParams({
    partner_id: String(cfg.partnerId),
    timestamp: String(ts),
    sign: signPublic(cfg.partnerKey, cfg.partnerId, PATHS.authPartner, ts),
    redirect,
  })
  return `${cfg.baseUrl}${PATHS.authPartner}?${q}`
}

export class ShopeeClient {
  private f: FetchLike
  private now: () => number
  private sleep: (ms: number) => Promise<void>
  constructor(private o: ShopeeClientOpts) {
    this.f = o.fetch ?? ((u, i) => fetch(u, i))
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  private async send(path: string, url: string, init: RequestInit): Promise<{ status: number; body: Json }> {
    assertAllowed(path)
    let res: Response
    try {
      res = await this.f(url, { ...init, signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000), cache: 'no-store' })
    } catch (e) {
      console.error(`[shopee] ${path} network error: ${(e as Error)?.name ?? 'error'}`)
      throw new ShopeeError('network', 'Could not reach Shopee')
    }
    const body = (await res.json().catch(() => ({}))) as Json
    return { status: res.status, body }
  }

  /** Runs once; a rate limit waits and retries once, then gives up with "busy". */
  private async withRateLimit(path: string, run: () => Promise<{ status: number; body: Json }>) {
    let r = await run()
    if (isRateLimit(r.status, String(r.body.error ?? ''))) {
      await this.sleep(this.o.rateLimitWaitMs ?? 2000)
      r = await run()
      if (isRateLimit(r.status, String(r.body.error ?? ''))) {
        console.error(`[shopee] ${path} rate limited twice`)
        throw new ShopeeError('busy', 'Shopee is busy')
      }
    }
    return r
  }

  /** Public (auth) call: POST with partner_id, timestamp, sign in the query. */
  async publicPost(path: string, body: Json): Promise<Json> {
    const { cfg } = this.o
    const r = await this.withRateLimit(path, () => {
      const ts = unixNow(this.now())
      const q = new URLSearchParams({ partner_id: String(cfg.partnerId), timestamp: String(ts), sign: signPublic(cfg.partnerKey, cfg.partnerId, path, ts) })
      return this.send(path, `${cfg.baseUrl}${path}?${q}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, partner_id: cfg.partnerId }) })
    })
    const code = String(r.body.error ?? '')
    if (code || r.status >= 400) {
      console.error(`[shopee] ${path} failed: ${code || `HTTP ${r.status}`}`)
      throw new ShopeeError('api', String(r.body.message || code || `HTTP ${r.status}`), code || `http_${r.status}`)
    }
    return r.body
  }

  /** Exchange the code from the connect redirect for tokens (auth/token/get). */
  async exchangeCode(code: string, shopId: number): Promise<{ accessToken: string; refreshToken: string; accessExpiresAt: number }> {
    const b = await this.publicPost(PATHS.tokenGet, { code, shop_id: shopId })
    const accessToken = String(b.access_token ?? '')
    const refreshToken = String(b.refresh_token ?? '')
    if (!accessToken || !refreshToken) throw new ShopeeError('api', 'Shopee did not return tokens', 'no_tokens')
    return { accessToken, refreshToken, accessExpiresAt: this.now() + Number(b.expire_in || DEFAULT_ACCESS_LIFE_S) * 1000 }
  }

  private async disconnect(why: string): Promise<never> {
    console.error(`[shopee] disconnected: ${why}`)
    const first = await this.o.store.markDisconnected()
    if (first && this.o.onDisconnected) await this.o.onDisconnected().catch(() => {})
    throw new ShopeeError('disconnected', 'Shopee disconnected — reconnect')
  }

  /** The current connection with an access token good for 10+ minutes (refreshing if needed). */
  async connection(force = false): Promise<ShopeeConn> {
    const { cfg, store } = this.o
    if (cfg.missing.length) throw new ShopeeError('missing_env', cfg.missing.join(', '))
    const conn = await store.load()
    if (!conn) throw new ShopeeError('not_connected', 'No Shopee shop connected')
    if (conn.status === 'disconnected') throw new ShopeeError('disconnected', 'Shopee disconnected — reconnect')
    if (conn.env !== cfg.env) throw new ShopeeError('wrong_env', `The connected shop is a ${conn.env === 'test' ? 'test' : 'live'} shop but SHOPEE_ENV is ${cfg.env}. Reconnect the shop.`)
    if (!force && conn.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return conn
    const key = `${cfg.env}:${conn.shopId}`
    const running = inflight.get(key)
    if (running) return running
    const p = this.refresh(conn, force).finally(() => inflight.delete(key))
    inflight.set(key, p)
    return p
  }

  private async refresh(seen: ShopeeConn, force: boolean): Promise<ShopeeConn> {
    // Another server may have refreshed already: read again first.
    const conn = (await this.o.store.load()) ?? seen
    if (conn.status === 'disconnected') throw new ShopeeError('disconnected', 'Shopee disconnected — reconnect')
    if (conn.accessToken !== seen.accessToken && conn.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return conn
    if (!force && conn.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return conn
    if (conn.refreshExpiresAt && conn.refreshExpiresAt <= this.now()) return this.disconnect('refresh token expired')
    let b: Json
    try {
      b = await this.publicPost(PATHS.refresh, { refresh_token: conn.refreshToken, shop_id: conn.shopId })
    } catch (e) {
      if (e instanceof ShopeeError && (e.kind === 'network' || e.kind === 'busy')) throw e
      return this.disconnect(`refresh refused (${e instanceof ShopeeError ? e.code : 'error'})`)
    }
    const accessToken = String(b.access_token ?? '')
    const refreshToken = String(b.refresh_token ?? '')
    if (!accessToken || !refreshToken) return this.disconnect('refresh returned no tokens')
    const next: Partial<ShopeeConn> = {
      accessToken,
      refreshToken,
      accessExpiresAt: this.now() + Number(b.expire_in || DEFAULT_ACCESS_LIFE_S) * 1000,
      refreshExpiresAt: this.now() + REFRESH_TOKEN_LIFE_MS,
    }
    await this.o.store.save(next)
    return { ...conn, ...next } as ShopeeConn
  }

  /** Shop call (GET). Returns the whole JSON body. An auth error refreshes once and retries. */
  async shopGet(path: string, params: Record<string, string | number> = {}): Promise<Json> {
    const { cfg } = this.o
    const call = (conn: ShopeeConn) => this.withRateLimit(path, () => {
      const ts = unixNow(this.now())
      const q = new URLSearchParams({
        partner_id: String(cfg.partnerId),
        timestamp: String(ts),
        access_token: conn.accessToken,
        shop_id: String(conn.shopId),
        sign: signShop(cfg.partnerKey, cfg.partnerId, path, ts, conn.accessToken, conn.shopId),
      })
      for (const [k, v] of Object.entries(params)) q.set(k, String(v))
      return this.send(path, `${cfg.baseUrl}${path}?${q}`, { method: 'GET' })
    })
    let r = await call(await this.connection())
    let code = String(r.body.error ?? '')
    if (isAuthErrorCode(code) || r.status === 401 || r.status === 403) {
      r = await call(await this.connection(true))
      code = String(r.body.error ?? '')
      if (isAuthErrorCode(code) || r.status === 401 || r.status === 403) return this.disconnect(`token refused (${code || r.status})`)
    }
    if (code || r.status >= 400) {
      console.error(`[shopee] ${path} failed: ${code || `HTTP ${r.status}`}`)
      if (/not_found|order_not_exist|no_such|invalid_order/i.test(code)) throw new ShopeeError('not_found', 'Shopee has no such order', code)
      throw new ShopeeError('api', String(r.body.message || code || `HTTP ${r.status}`), code || `http_${r.status}`)
    }
    return r.body
  }

  async shopInfo(): Promise<{ shopName: string | null; region: string | null; status: string | null }> {
    const b = await this.shopGet(PATHS.shopInfo)
    const src = (b.response && typeof b.response === 'object' ? b.response : b) as Json
    return { shopName: (src.shop_name as string) ?? null, region: (src.region as string) ?? null, status: (src.status as string) ?? null }
  }
}
