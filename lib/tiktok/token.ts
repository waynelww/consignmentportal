// The TikTok shop connection, kept in hr_secrets (RLS on, no policies: service role only), two rows:
//   tiktok_tokens  JSON {access_token, refresh_token, access_expires_at, refresh_expires_at, status}
//   tiktok_shop    JSON {shop_id, shop_cipher, shop_name, region, connected_at}
// Never sent to the browser, never logged. Token get/refresh go to the auth host with the app
// secret in the query (TikTok's design), so those URLs are never logged either.
import type { SupabaseClient } from '@supabase/supabase-js'

export const TIKTOK_KEYS = { tokens: 'tiktok_tokens', shop: 'tiktok_shop' } as const
export const ALL_TIKTOK_KEYS = Object.values(TIKTOK_KEYS)

export interface TikTokTokens {
  accessToken: string
  refreshToken: string
  /** ms since epoch */
  accessExpiresAt: number
  /** ms since epoch */
  refreshExpiresAt: number
  /** 'disconnected' once a refresh failed; null = fine. */
  status: 'disconnected' | null
}
export interface TikTokShop {
  shopId: string
  shopCipher: string
  shopName: string | null
  region: string | null
  connectedAt: string
}
export interface TikTokConn { tokens: TikTokTokens; shop: TikTokShop }

export interface TikTokStore {
  load(): Promise<TikTokConn | null>
  saveTokens(t: TikTokTokens): Promise<void>
  saveShop(s: TikTokShop): Promise<void>
  clear(): Promise<void>
  /** Marks the connection broken. true only the first time (so the alert goes out once). */
  markDisconnected(): Promise<boolean>
}

const iso = (ms: number) => new Date(ms || 0).toISOString()
export const tokensJson = (t: TikTokTokens) => JSON.stringify({
  access_token: t.accessToken, refresh_token: t.refreshToken,
  access_expires_at: iso(t.accessExpiresAt), refresh_expires_at: iso(t.refreshExpiresAt), status: t.status ?? 'ok',
})
export const shopJson = (s: TikTokShop) => JSON.stringify({
  shop_id: s.shopId, shop_cipher: s.shopCipher, shop_name: s.shopName, region: s.region, connected_at: s.connectedAt,
})
export function parseTokens(raw: string | null | undefined): TikTokTokens | null {
  try {
    const j = JSON.parse(raw ?? '') as Record<string, unknown>
    if (!j.access_token || !j.refresh_token) return null
    return {
      accessToken: String(j.access_token),
      refreshToken: String(j.refresh_token),
      accessExpiresAt: Date.parse(String(j.access_expires_at ?? '')) || 0,
      refreshExpiresAt: Date.parse(String(j.refresh_expires_at ?? '')) || 0,
      status: j.status === 'disconnected' ? 'disconnected' : null,
    }
  } catch { return null }
}
export function parseShop(raw: string | null | undefined): TikTokShop | null {
  try {
    const j = JSON.parse(raw ?? '') as Record<string, unknown>
    if (!j.shop_id || !j.shop_cipher) return null
    return {
      shopId: String(j.shop_id), shopCipher: String(j.shop_cipher),
      shopName: j.shop_name ? String(j.shop_name) : null, region: j.region ? String(j.region) : null,
      connectedAt: String(j.connected_at || new Date(0).toISOString()),
    }
  } catch { return null }
}

/** db must be a service-role client. */
export function hrSecretsTikTokStore(db: SupabaseClient): TikTokStore {
  const upsert = async (key: string, value: string) => {
    const { error } = await db.from('hr_secrets').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
    if (error) throw new Error(`Could not save the TikTok connection: ${error.message}`)
  }
  const read = async () => {
    const { data, error } = await db.from('hr_secrets').select('key, value').in('key', ALL_TIKTOK_KEYS)
    if (error) throw new Error(`Could not read the TikTok connection: ${error.message}`)
    return new Map(((data ?? []) as { key: string; value: string | null }[]).map((r) => [r.key, r.value ?? '']))
  }
  return {
    async load() {
      const m = await read()
      const tokens = parseTokens(m.get(TIKTOK_KEYS.tokens))
      const shop = parseShop(m.get(TIKTOK_KEYS.shop))
      return tokens && shop ? { tokens, shop } : null
    },
    saveTokens: (t) => upsert(TIKTOK_KEYS.tokens, tokensJson(t)),
    saveShop: (s) => upsert(TIKTOK_KEYS.shop, shopJson(s)),
    async clear() {
      const { error } = await db.from('hr_secrets').delete().in('key', ALL_TIKTOK_KEYS)
      if (error) throw new Error(`Could not clear the TikTok connection: ${error.message}`)
    },
    async markDisconnected() {
      // Compare-and-swap on the exact stored value: only the first caller flips it.
      const raw = (await read()).get(TIKTOK_KEYS.tokens)
      const t = parseTokens(raw)
      if (!raw || !t || t.status === 'disconnected') return false
      const { data } = await db.from('hr_secrets').update({ value: tokensJson({ ...t, status: 'disconnected' }), updated_at: new Date().toISOString() })
        .eq('key', TIKTOK_KEYS.tokens).eq('value', raw).select('key')
      return !!data?.length
    },
  }
}

/** In-memory store for unit tests. */
export function memoryTikTokStore(initial: TikTokConn | null = null) {
  const s = {
    tokens: initial ? { ...initial.tokens } : null as TikTokTokens | null,
    shop: initial ? { ...initial.shop } : null as TikTokShop | null,
    saves: 0,
    async load(): Promise<TikTokConn | null> { return s.tokens && s.shop ? { tokens: { ...s.tokens }, shop: { ...s.shop } } : null },
    async saveTokens(t: TikTokTokens) { s.saves++; s.tokens = { ...t } },
    async saveShop(x: TikTokShop) { s.shop = { ...x } },
    async clear() { s.tokens = null; s.shop = null },
    async markDisconnected() {
      if (!s.tokens || s.tokens.status === 'disconnected') return false
      s.tokens.status = 'disconnected'
      return true
    },
  }
  return s satisfies TikTokStore
}

/** TikTok's *_expire_in fields are unix-second timestamps; a small number is treated as seconds from now. */
export function expiryMs(v: unknown, now: number, fallbackS: number): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return now + fallbackS * 1000
  return n > 1e9 ? n * 1000 : now + n * 1000
}
