// Server glue: the client wired to hr_secrets + the one in-app alert, and the signed connect state.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyTeamInApp } from '@/lib/notify'
import { TikTokClient } from './client'
import { tiktokConfig, type TikTokConfig } from './env'
import { hrSecretsTikTokStore, type TikTokConn } from './token'

export const TIKTOK_STATE_COOKIE = 'xcms_tiktok_state'

export function tiktokClientFor(db: SupabaseClient, cfg: TikTokConfig = tiktokConfig()): TikTokClient {
  return new TikTokClient({
    cfg,
    store: hrSecretsTikTokStore(db),
    onDisconnected: async () => {
      await notifyTeamInApp(db, {
        title: 'TikTok Shop disconnected',
        message: 'TikTok refused the saved sign-in. Open TikTok orders → Settings and press Connect TikTok Shop (use the MAIN TikTok Shop login).',
        reference_id: null,
        reference_type: 'tiktok_settings',
      })
    },
  })
}

function stateSecret(): string {
  const s = process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('No server secret to sign the TikTok connect (set CRON_SECRET)')
  return s
}
export function signTikTokState(nonce = randomBytes(18).toString('base64url')): string {
  const mac = createHmac('sha256', stateSecret()).update(`tiktok:${nonce}`).digest('base64url')
  return `${nonce}.${mac}`
}
export function verifyTikTokState(state: string | null, cookie: string | null | undefined): boolean {
  if (!state || !cookie || state !== cookie) return false
  const [nonce, mac] = state.split('.')
  if (!nonce || !mac) return false
  const want = createHmac('sha256', stateSecret()).update(`tiktok:${nonce}`).digest('base64url')
  const a = Buffer.from(mac)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** What the settings page may see: never a token or the shop cipher. */
export interface TikTokPublicStatus {
  host: string
  missingEnv: string[]
  redirectUrl: string
  connected: boolean
  state: 'not_connected' | 'connected' | 'disconnected'
  shopId: string | null
  shopName: string | null
  region: string | null
  connectedAt: string | null
}
export function publicStatus(cfg: TikTokConfig, conn: TikTokConn | null, redirectUrl: string): TikTokPublicStatus {
  const state = !conn ? 'not_connected' : conn.tokens.status === 'disconnected' ? 'disconnected' : 'connected'
  return {
    host: cfg.host,
    missingEnv: cfg.missing,
    redirectUrl,
    connected: state === 'connected',
    state,
    shopId: conn?.shop.shopId ?? null,
    shopName: conn?.shop.shopName ?? null,
    region: conn?.shop.region ?? null,
    connectedAt: conn?.shop.connectedAt ?? null,
  }
}
