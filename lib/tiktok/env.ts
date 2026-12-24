// TikTok Shop Partner API settings, read from Vercel env (server only).
//   TIKTOK_APP_KEY (plain)   TIKTOK_APP_SECRET (Secret, PRODUCTION ONLY: previews show the
//   missing-variable message)   TIKTOK_SERVICE_ID (default 7721475047118046997, app "Xocks Customer Service")
// Optional overrides TIKTOK_AUTH_BASE (the authorize page AND the token host) / TIKTOK_API_BASE (the
// shop API host): an override that is empty or not https is ignored and the default is used. The one
// exception is http on localhost / 127.0.0.1, which only the local E2E mock uses.
import { appUrl, overrideUrl } from '@/lib/shopee/env'

export const TIKTOK_DEFAULT_SERVICE_ID = '7721475047118046997'
/** Authorize page (ROW / Malaysia sellers). */
export const TIKTOK_AUTHORIZE_BASE = 'https://services.tiktokshop.com'
/** Token get / refresh. */
export const TIKTOK_TOKEN_BASE = 'https://auth.tiktok-shops.com'
/** Shop API. */
export const TIKTOK_API_BASE = 'https://open-api.tiktokglobalshop.com'
/** Seller Center for Malaysia shops. */
export const TIKTOK_SELLER_BASE = 'https://seller-my.tiktok.com'

export interface TikTokConfig {
  appKey: string
  appSecret: string
  serviceId: string
  authorizeBase: string
  tokenBase: string
  apiBase: string
  sellerUrl: string
  /** Host name of apiBase (shown on Settings; no path, no secrets). */
  host: string
  /** Names (never values) of env vars that are missing or wrong. Empty = ready. */
  missing: string[]
}

export function tiktokConfig(e: Record<string, string | undefined> = process.env): TikTokConfig {
  const missing: string[] = []
  const appKey = (e.TIKTOK_APP_KEY ?? '').trim()
  const appSecret = (e.TIKTOK_APP_SECRET ?? '').trim()
  const sidRaw = (e.TIKTOK_SERVICE_ID ?? '').trim()
  if (!appKey) missing.push('TIKTOK_APP_KEY')
  if (!appSecret) missing.push('TIKTOK_APP_SECRET')
  if (sidRaw && !/^\d+$/.test(sidRaw)) missing.push('TIKTOK_SERVICE_ID (must be digits)')
  const auth = overrideUrl(e.TIKTOK_AUTH_BASE)
  const apiBase = overrideUrl(e.TIKTOK_API_BASE) ?? TIKTOK_API_BASE
  return {
    appKey,
    appSecret,
    serviceId: /^\d+$/.test(sidRaw) ? sidRaw : TIKTOK_DEFAULT_SERVICE_ID,
    authorizeBase: auth ?? TIKTOK_AUTHORIZE_BASE,
    tokenBase: auth ?? TIKTOK_TOKEN_BASE,
    apiBase,
    sellerUrl: TIKTOK_SELLER_BASE,
    host: new URL(apiBase).host,
    missing,
  }
}

/** Must match the redirect URL registered on the TikTok app exactly. */
export const tiktokRedirectUrl = () => `${appUrl()}/api/tiktok/callback`
