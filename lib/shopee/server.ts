// Server glue: the client wired to hr_secrets + the one in-app alert, and the signed connect state.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyTeamInApp } from '@/lib/notify'
import { ShopeeClient } from './client'
import { shopeeConfig, type ShopeeConfig } from './env'
import { hrSecretsShopeeStore, type ShopeeConn } from './store'

export const SHOPEE_STATE_COOKIE = 'xcms_shopee_state'

export function shopeeClientFor(db: SupabaseClient, cfg: ShopeeConfig = shopeeConfig()): ShopeeClient {
  return new ShopeeClient({
    cfg,
    store: hrSecretsShopeeStore(db),
    onDisconnected: async () => {
      await notifyTeamInApp(db, {
        title: 'Shopee disconnected',
        message: 'Shopee refused the saved sign-in. Open Shopee orders → Settings and press Connect Shopee shop.',
        reference_id: null,
        reference_type: 'shopee_settings',
      })
    },
  })
}

function stateSecret(): string {
  const s = process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('No server secret to sign the Shopee connect (set CRON_SECRET)')
  return s
}
export function signShopeeState(nonce = randomBytes(18).toString('base64url')): string {
  const mac = createHmac('sha256', stateSecret()).update(`shopee:${nonce}`).digest('base64url')
  return `${nonce}.${mac}`
}
export function verifyShopeeState(state: string | null, cookie: string | null | undefined): boolean {
  if (!state || !cookie || state !== cookie) return false
  const [nonce, mac] = state.split('.')
  if (!nonce || !mac) return false
  const want = createHmac('sha256', stateSecret()).update(`shopee:${nonce}`).digest('base64url')
  const a = Buffer.from(mac)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** What the settings page may see: never a token. */
export interface ShopeePublicStatus {
  env: 'test' | 'live'
  /** Shopee host in use, name only (e.g. openplatform.sandbox.test-stable.shopee.sg). */
  host: string
  missingEnv: string[]
  redirectUrl: string
  connected: boolean
  state: 'not_connected' | 'connected' | 'disconnected' | 'wrong_env'
  shopId: number | null
  shopName: string | null
  connectedEnv: 'test' | 'live' | null
  connectedAt: string | null
  refreshExpiresAt: string | null
}
export function publicStatus(cfg: ShopeeConfig, conn: ShopeeConn | null, redirectUrl: string): ShopeePublicStatus {
  const state = !conn ? 'not_connected' : conn.status === 'disconnected' ? 'disconnected' : conn.env !== cfg.env ? 'wrong_env' : 'connected'
  return {
    env: cfg.env,
    host: cfg.host,
    missingEnv: cfg.missing,
    redirectUrl,
    connected: state === 'connected',
    state,
    shopId: conn?.shopId ?? null,
    shopName: conn?.shopName ?? null,
    connectedEnv: conn?.env ?? null,
    connectedAt: conn?.connectedAt ?? null,
    refreshExpiresAt: conn?.refreshExpiresAt ? new Date(conn.refreshExpiresAt).toISOString() : null,
  }
}
