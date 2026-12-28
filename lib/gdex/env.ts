// GDEX myGDEX Prime Open API settings, read from Vercel env (server only).
//   GDEX_ENV               'test' | 'live'  (anything else, or missing = not configured)
//   GDEX_API_TOKEN         (Secret) the User Token: the test token now, the Production User Token at go-live
//   GDEX_SUBSCRIPTION_KEY  (Secret) the API subscription key for the same environment
// Neither secret is ever logged, stored, shown in the browser or put in an error text (see redact()).
// GDEX_BASE_URL is honoured ONLY when it points at localhost / 127.0.0.1 (the local E2E mock); any
// other value is ignored, so a stray override can never send real calls somewhere else.
export type GdexEnv = 'test' | 'live'

export const GDEX_BASE: Record<GdexEnv, string> = {
  test: 'https://myopenapi.gdexpress.com/api/demo/prime',
  live: 'https://myopenapi.gdexpress.com/api/prime',
}

export const GDEX_TRACKING_URL = (cn: string) => `https://gdexpress.com/tracking/?consignmentno=${encodeURIComponent(cn)}`

export interface GdexConfig {
  /** null when GDEX_ENV is missing or not test/live: nothing may be called. */
  env: GdexEnv | null
  token: string
  subscriptionKey: string
  baseUrl: string
  /** Host of baseUrl (shown on the admin page; no path, no secrets). */
  host: string
  /** Names (never values) of env vars that are missing or wrong. Empty = ready. */
  missing: string[]
}

/** The mock override: loopback only, without a trailing slash; else null. */
export function mockOverride(raw: string | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  try {
    const u = new URL(v)
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return v.replace(/\/+$/, '')
  } catch { return null }
}

export function gdexConfig(e: Record<string, string | undefined> = process.env): GdexConfig {
  const missing: string[] = []
  const envRaw = (e.GDEX_ENV ?? '').trim().toLowerCase()
  const token = (e.GDEX_API_TOKEN ?? '').trim()
  const subscriptionKey = (e.GDEX_SUBSCRIPTION_KEY ?? '').trim()
  const env: GdexEnv | null = envRaw === 'test' || envRaw === 'live' ? envRaw : null
  if (!env) missing.push(envRaw ? 'GDEX_ENV (must be test or live)' : 'GDEX_ENV')
  if (!token) missing.push('GDEX_API_TOKEN')
  if (!subscriptionKey) missing.push('GDEX_SUBSCRIPTION_KEY')
  const baseUrl = mockOverride(e.GDEX_BASE_URL) ?? GDEX_BASE[env ?? 'test']
  return { env, token, subscriptionKey, baseUrl, host: new URL(baseUrl).host, missing }
}

/** Plain-words "not configured" line, like Shopee's (names only, never values). */
export function missingMessage(c: GdexConfig): string | null {
  return c.missing.length ? `GDEX is not set up: missing or wrong ${c.missing.join(', ')} in Vercel env.` : null
}

/** Banner text for the environment (null = not configured). */
export function envBanner(env: GdexEnv | null): string | null {
  if (env === 'test') return 'GDEX TEST — sandbox, nothing is real'
  if (env === 'live') return 'Live — real pickups, GDEX charges apply'
  return null
}

/** Remove the token / key (and anything that looks like a bearer value) from a text. */
export function redact(text: string, c: Pick<GdexConfig, 'token' | 'subscriptionKey'> = gdexConfig()): string {
  let out = String(text ?? '')
  for (const s of [c.token, c.subscriptionKey]) if (s && s.length >= 4) out = out.split(s).join('[hidden]')
  return out.replace(/(ApiToken|Ocp-Apim-Subscription-Key|Subscription-Key|Authorization)\s*[:=]\s*\S+/gi, '$1: [hidden]')
}
