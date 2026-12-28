// Flexship portal settings. Sign-in comes ONLY from the env vars FLEXSHIP_USERNAME and
// FLEXSHIP_PASSWORD (set by the operator in Vercel). Never log, print or return them.
//
// The page addresses below are the only places to change if Flexship moves a page.
// FLEXSHIP_BASE_URL exists for local tests (a mock portal on localhost); leave it unset in Vercel.

export const FLEXSHIP_DEFAULT_BASE = 'https://flexship.com.my'

export function flexshipBase(): string {
  return (process.env.FLEXSHIP_BASE_URL || FLEXSHIP_DEFAULT_BASE).replace(/\/+$/, '')
}

export function flexshipConfigured(): boolean {
  return !!(process.env.FLEXSHIP_USERNAME && process.env.FLEXSHIP_PASSWORD)
}

/**
 * Paths, relative to the base. Overridable by env while tuning against the real portal.
 * Real portal (checked 18 Dec 2026):
 *   - /index.php?route=account/login is only a Merchant / Supplier / Dropshipper chooser; the
 *     merchant sign-in form is at …/login/getForm&type=1&merchant=1 (email, password, hidden
 *     code + redirect, action="" so it posts to the same address, no captcha).
 *   - The Delivery Order page (route=account/order) has no filter <form>; its "Search" button is
 *     JavaScript that loads a GET address, which we build directly (see orderSearch).
 */
/**
 * Per-request timeout, default 20 s (env FLEXSHIP_TIMEOUT_MS), clamped to 5–45 s. Pages normally
 * answer in 1–2 s; a stalled one is cut at 20 s and (a GET) tried once more, so one stall no
 * longer eats the whole ~40 s Flexship budget of a run. The run's budget still caps every request.
 */
export const FLEXSHIP_TIMEOUT_DEFAULT_MS = 20_000
export function flexshipTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.FLEXSHIP_TIMEOUT_MS)
  if (!env.FLEXSHIP_TIMEOUT_MS || !Number.isFinite(n)) return FLEXSHIP_TIMEOUT_DEFAULT_MS
  return Math.min(45_000, Math.max(5_000, Math.round(n)))
}

/**
 * How many orders a run reads side by side (env FLEXSHIP_CONCURRENCY, default 3, clamped 1–4).
 * Request starts stay spaced 400 ms apart whatever this is; 1 = the old one-at-a-time reading.
 */
export const FLEXSHIP_CONCURRENCY_DEFAULT = 3
export function flexshipConcurrency(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.FLEXSHIP_CONCURRENCY)
  if (!env.FLEXSHIP_CONCURRENCY || !Number.isFinite(n)) return FLEXSHIP_CONCURRENCY_DEFAULT
  return Math.min(4, Math.max(1, Math.round(n)))
}

export const FLEXSHIP_PATHS = {
  login: () => process.env.FLEXSHIP_LOGIN_PATH || '/index.php?route=account/login/getForm&type=1&merchant=1',
  logout: () => process.env.FLEXSHIP_LOGOUT_PATH || '/index.php?route=account/logout',
  /** Opened after the sign-in POST to prove the session was kept (must not bounce to sign-in). */
  account: () => process.env.FLEXSHIP_ACCOUNT_PATH || '/index.php?route=account/account',
  /** The Delivery Order page. */
  orderList: () => process.env.FLEXSHIP_ORDER_LIST_PATH || '/index.php?route=account/order',
  /** Marketplace Order Error Log. */
  errorLog: () => process.env.FLEXSHIP_ERROR_LOG_PATH || '/index.php?route=account/marketplace_order_error_log',
  tracking: (trackingNo: string) =>
    `/index.php?route=information/order_tracking/orderTrackingSearch&inline=1&order_tracking_search=${encodeURIComponent(trackingNo)}`,
}

/**
 * The Delivery Order search for one Shopify order, as the page's "Search" button loads it:
 * …&transaction_type=0&filter_reference_no=%23<no>&limit=10. Flexship stores the Shopify order
 * number WITH the "#"; without it nothing is found.
 */
export function orderSearchPath(orderNo: string): string {
  const u = new URL(FLEXSHIP_PATHS.orderList(), 'http://x')
  u.searchParams.set('transaction_type', '0')
  u.searchParams.set('filter_reference_no', `#${orderNo.replace(/^#/, '')}`)
  u.searchParams.set('limit', '10')
  return `${u.pathname}${u.search}`
}

/**
 * The Marketplace Order Error Log filtered to ONE Shopify order, by its numeric Shopify order id
 * (e.g. 7092302577972 for #28083): FLEXSHIP_ERROR_LOG_PATH + &filter_marketplace_order_id=<id>.
 */
export function errorLogSearchPath(marketplaceOrderId: string): string {
  const u = new URL(FLEXSHIP_PATHS.errorLog(), 'http://x')
  u.searchParams.set('filter_marketplace_order_id', marketplaceOrderId)
  return `${u.pathname}${u.search}`
}

/** The Delivery Order page filtered by a marketplace's own order number (TikTok / Shopee orders). */
export function marketplaceOrderSearchPath(marketplaceOrderId: string): string {
  const u = new URL(FLEXSHIP_PATHS.orderList(), 'http://x')
  u.searchParams.set('transaction_type', '0')
  u.searchParams.set('filter_marketplace_order_id', marketplaceOrderId.trim())
  u.searchParams.set('limit', '10')
  return `${u.pathname}${u.search}`
}

/** "7092302577972" from "gid://shopify/Order/7092302577972" (or a bare number); null otherwise. */
export function shopifyNumericId(id: string | null | undefined): string | null {
  const m = (id ?? '').match(/(\d{6,})\s*$/)
  return m ? m[1] : null
}

/** True when an address is any variant of the sign-in route (account/login, account/login/getForm, …). */
export function isLoginRoute(url: string): boolean {
  try {
    const route = new URL(url, 'http://x').searchParams.get('route') ?? ''
    return /^account\/login(\/|$)/i.test(route)
  } catch {
    return false
  }
}

/** The parcel's Flexship tracking page (for the team). */
export function flexshipTrackingUrl(trackingNo: string): string {
  return `${FLEXSHIP_DEFAULT_BASE}${FLEXSHIP_PATHS.tracking(trackingNo)}`
}

/** The public J&T Express Malaysia tracking page. */
export function jtTrackingUrl(trackingNo: string): string {
  return `https://www.jtexpress.my/tracking/${encodeURIComponent(trackingNo)}`
}

/**
 * Removes the Flexship username and password (and anything that looks like a cookie) from a
 * string before it is logged, stored or returned.
 */
export function redactSecrets(text: string): string {
  return scrubSecrets(text).slice(0, 500)
}

/** redactSecrets without the length cap (for the structure snapshot). */
export function scrubSecrets(text: string): string {
  let out = String(text ?? '')
  for (const secret of [process.env.FLEXSHIP_PASSWORD, process.env.FLEXSHIP_USERNAME]) {
    if (secret && secret.length >= 3) out = out.split(secret).join('[redacted]')
  }
  return out.replace(/(cookie|set-cookie|password|passwd|pwd)\s*[:=]\s*[^\s;,&"]+/gi, '$1=[redacted]')
}
