// The Shopee shop connection, kept in hr_secrets (RLS on, no policies: service role only), one
// row per value, like the Gmail token. Never sent to the browser, never logged.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ShopeeEnv } from './env'

export const SHOPEE_KEYS = {
  shopId: 'shopee_shop_id',
  accessToken: 'shopee_access_token',
  refreshToken: 'shopee_refresh_token',
  accessExpiresAt: 'shopee_access_expires_at',
  refreshExpiresAt: 'shopee_refresh_expires_at',
  connectedAt: 'shopee_connected_at',
  env: 'shopee_env',
  shopName: 'shopee_shop_name',
  status: 'shopee_status',
} as const
export const ALL_SHOPEE_KEYS = Object.values(SHOPEE_KEYS)

export interface ShopeeConn {
  shopId: number
  accessToken: string
  refreshToken: string
  /** ms since epoch */
  accessExpiresAt: number
  /** ms since epoch */
  refreshExpiresAt: number
  connectedAt: string
  env: ShopeeEnv
  shopName: string | null
  /** 'disconnected' once a refresh failed; null = fine. */
  status: 'disconnected' | null
}

export interface ShopeeStore {
  load(): Promise<ShopeeConn | null>
  save(c: Partial<ShopeeConn>): Promise<void>
  clear(): Promise<void>
  /** Marks the connection broken. true only the first time (so the alert goes out once). */
  markDisconnected(): Promise<boolean>
}

const toRow = (c: Partial<ShopeeConn>): Record<string, string> => {
  const out: Record<string, string> = {}
  if (c.shopId != null) out[SHOPEE_KEYS.shopId] = String(c.shopId)
  if (c.accessToken != null) out[SHOPEE_KEYS.accessToken] = c.accessToken
  if (c.refreshToken != null) out[SHOPEE_KEYS.refreshToken] = c.refreshToken
  if (c.accessExpiresAt != null) out[SHOPEE_KEYS.accessExpiresAt] = new Date(c.accessExpiresAt).toISOString()
  if (c.refreshExpiresAt != null) out[SHOPEE_KEYS.refreshExpiresAt] = new Date(c.refreshExpiresAt).toISOString()
  if (c.connectedAt != null) out[SHOPEE_KEYS.connectedAt] = c.connectedAt
  if (c.env != null) out[SHOPEE_KEYS.env] = c.env
  if (c.shopName != null) out[SHOPEE_KEYS.shopName] = c.shopName
  if (c.status !== undefined) out[SHOPEE_KEYS.status] = c.status ?? 'ok'
  return out
}

/** db must be a service-role client. */
export function hrSecretsShopeeStore(db: SupabaseClient): ShopeeStore {
  return {
    async load() {
      const { data, error } = await db.from('hr_secrets').select('key, value').in('key', ALL_SHOPEE_KEYS)
      if (error) throw new Error(`Could not read the Shopee connection: ${error.message}`)
      const m = new Map(((data ?? []) as { key: string; value: string | null }[]).map((r) => [r.key, (r.value ?? '').trim()]))
      const shopId = Number(m.get(SHOPEE_KEYS.shopId))
      const accessToken = m.get(SHOPEE_KEYS.accessToken)
      const refreshToken = m.get(SHOPEE_KEYS.refreshToken)
      if (!shopId || !accessToken || !refreshToken) return null
      return {
        shopId,
        accessToken,
        refreshToken,
        accessExpiresAt: Date.parse(m.get(SHOPEE_KEYS.accessExpiresAt) ?? '') || 0,
        refreshExpiresAt: Date.parse(m.get(SHOPEE_KEYS.refreshExpiresAt) ?? '') || 0,
        connectedAt: m.get(SHOPEE_KEYS.connectedAt) || new Date(0).toISOString(),
        env: m.get(SHOPEE_KEYS.env) === 'live' ? 'live' : 'test',
        shopName: m.get(SHOPEE_KEYS.shopName) || null,
        status: m.get(SHOPEE_KEYS.status) === 'disconnected' ? 'disconnected' : null,
      }
    },
    async save(c) {
      const now = new Date().toISOString()
      const rows = Object.entries(toRow(c)).map(([key, value]) => ({ key, value, updated_at: now }))
      if (!rows.length) return
      const { error } = await db.from('hr_secrets').upsert(rows, { onConflict: 'key' })
      if (error) throw new Error(`Could not save the Shopee connection: ${error.message}`)
    },
    async clear() {
      const { error } = await db.from('hr_secrets').delete().in('key', ALL_SHOPEE_KEYS)
      if (error) throw new Error(`Could not clear the Shopee connection: ${error.message}`)
    },
    async markDisconnected() {
      // Only flips a row that is not already 'disconnected' → the first caller wins.
      const now = new Date().toISOString()
      const { data: upd } = await db.from('hr_secrets').update({ value: 'disconnected', updated_at: now })
        .eq('key', SHOPEE_KEYS.status).neq('value', 'disconnected').select('key')
      if (upd?.length) return true
      const { data: ins, error } = await db.from('hr_secrets').insert({ key: SHOPEE_KEYS.status, value: 'disconnected', updated_at: now }).select('key')
      return !error && !!ins?.length
    },
  }
}

/** In-memory store for unit tests. */
export function memoryShopeeStore(initial: ShopeeConn | null = null): ShopeeStore & { conn: ShopeeConn | null; saves: number } {
  const s = {
    conn: initial ? { ...initial } : null as ShopeeConn | null,
    saves: 0,
    async load() { return s.conn ? { ...s.conn } : null },
    async save(c: Partial<ShopeeConn>) { s.saves++; s.conn = { ...(s.conn ?? ({} as ShopeeConn)), ...c } },
    async clear() { s.conn = null },
    async markDisconnected() {
      if (!s.conn || s.conn.status === 'disconnected') return false
      s.conn.status = 'disconnected'
      return true
    },
  }
  return s
}
