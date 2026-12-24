// Shopee Open API v2 settings, read from Vercel env (server only).
//   SHOPEE_PARTNER_ID  (plain)   SHOPEE_PARTNER_KEY (Secret)   SHOPEE_ENV = 'test' | 'live' (default 'test')
// Optional overrides SHOPEE_BASE_URL / SHOPEE_SELLER_URL: allowed on Vercel (e.g. to point at another
// Shopee host). An override that is empty or not https is ignored and the default for SHOPEE_ENV is used.
// The one exception is http on localhost / 127.0.0.1, which only the local E2E mock uses.
// Test = Shopee's Sandbox v2 (our app, partner_id 1261005, lives there); the old
// partner.test-stable.shopeemobile.com host answers "Wrong sign" for Sandbox v2 apps.
export type ShopeeEnv = 'test' | 'live'

export const SHOPEE_BASE: Record<ShopeeEnv, string> = {
  test: 'https://openplatform.sandbox.test-stable.shopee.sg',
  live: 'https://partner.shopeemobile.com',
}
export const SHOPEE_SELLER: Record<ShopeeEnv, string> = {
  test: 'https://seller.sandbox.test-stable.shopee.com.my',
  live: 'https://seller.shopee.com.my',
}

export interface ShopeeConfig {
  partnerId: number
  partnerKey: string
  env: ShopeeEnv
  baseUrl: string
  sellerUrl: string
  /** Host name of baseUrl (shown on Settings; no path, no secrets). */
  host: string
  /** Names (never values) of env vars that are missing or wrong. Empty = ready. */
  missing: string[]
}

/** A usable override URL (https, or http on loopback for the local mock), without a trailing slash; else null. */
export function overrideUrl(raw: string | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  try {
    const u = new URL(v)
    const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null
    return v.replace(/\/+$/, '')
  } catch { return null }
}

export function shopeeConfig(e: Record<string, string | undefined> = process.env): ShopeeConfig {
  const missing: string[] = []
  const idRaw = (e.SHOPEE_PARTNER_ID ?? '').trim()
  const key = (e.SHOPEE_PARTNER_KEY ?? '').trim()
  const envRaw = (e.SHOPEE_ENV ?? '').trim().toLowerCase()
  if (!/^\d+$/.test(idRaw)) missing.push('SHOPEE_PARTNER_ID')
  if (!key) missing.push('SHOPEE_PARTNER_KEY')
  if (envRaw && envRaw !== 'test' && envRaw !== 'live') missing.push('SHOPEE_ENV (must be test or live)')
  const env: ShopeeEnv = envRaw === 'live' ? 'live' : 'test'
  const baseUrl = overrideUrl(e.SHOPEE_BASE_URL) ?? SHOPEE_BASE[env]
  return {
    partnerId: Number(idRaw) || 0,
    partnerKey: key,
    env,
    baseUrl,
    sellerUrl: overrideUrl(e.SHOPEE_SELLER_URL) ?? SHOPEE_SELLER[env],
    host: new URL(baseUrl).host,
    missing,
  }
}

export const appUrl = (e: Record<string, string | undefined> = process.env) =>
  (e.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/$/, '')
export const shopeeRedirectUrl = () => `${appUrl()}/api/shopee/callback`
