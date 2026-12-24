// Shopee Open API v2 settings, read from Vercel env (server only).
//   SHOPEE_PARTNER_ID  (plain)   SHOPEE_PARTNER_KEY (Secret)   SHOPEE_ENV = 'test' | 'live' (default 'test')
// SHOPEE_BASE_URL / SHOPEE_SELLER_URL are overrides for the local E2E mock only. Never set them on Vercel.
export type ShopeeEnv = 'test' | 'live'

export const SHOPEE_BASE: Record<ShopeeEnv, string> = {
  test: 'https://partner.test-stable.shopeemobile.com',
  live: 'https://partner.shopeemobile.com',
}
export const SHOPEE_SELLER: Record<ShopeeEnv, string> = {
  test: 'https://seller.test-stable.shopee.com.my',
  live: 'https://seller.shopee.com.my',
}

export interface ShopeeConfig {
  partnerId: number
  partnerKey: string
  env: ShopeeEnv
  baseUrl: string
  sellerUrl: string
  /** Names (never values) of env vars that are missing or wrong. Empty = ready. */
  missing: string[]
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
  return {
    partnerId: Number(idRaw) || 0,
    partnerKey: key,
    env,
    baseUrl: (e.SHOPEE_BASE_URL || SHOPEE_BASE[env]).replace(/\/$/, ''),
    sellerUrl: (e.SHOPEE_SELLER_URL || SHOPEE_SELLER[env]).replace(/\/$/, ''),
    missing,
  }
}

export const appUrl = (e: Record<string, string | undefined> = process.env) =>
  (e.NEXT_PUBLIC_APP_URL || 'https://consignmentportal.vercel.app').replace(/\/$/, '')
export const shopeeRedirectUrl = () => `${appUrl()}/api/shopee/callback`
