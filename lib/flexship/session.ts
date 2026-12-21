// Keeps the Flexship session cookie between runs, so a run signs in only when Flexship has
// dropped the session (sign-in took 20–39 s from Sydney on 21 Dec 2026).
//
// Stored server-side only, in hr_secrets (RLS on, no policies: only the service role can read
// or write it; the browser never can). Key FLEXSHIP_SESSION_KEY. The value is the cookie jar as
// JSON and is never logged, returned by an API route, or written to a run summary.
import type { SupabaseClient } from '@supabase/supabase-js'

export const FLEXSHIP_SESSION_KEY = 'flexship_session'

export interface FlexshipSessionStore {
  /** The saved cookie jar (name → value), or null when there is none. */
  load(): Promise<{ cookies: [string, string][]; savedAt: string | null } | null>
  /** Save the jar (null = forget it). Best effort: a failed save never fails the run. */
  save(cookies: [string, string][] | null): Promise<void>
}

/** db must be a service-role client: hr_secrets has no policies. */
export function dbSessionStore(db: SupabaseClient): FlexshipSessionStore {
  return {
    async load() {
      try {
        const { data } = await db.from('hr_secrets').select('value, updated_at').eq('key', FLEXSHIP_SESSION_KEY).maybeSingle()
        const row = data as { value: string; updated_at: string | null } | null
        if (!row?.value) return null
        const parsed = JSON.parse(row.value) as { cookies?: unknown }
        const cookies = Array.isArray(parsed.cookies)
          ? (parsed.cookies as unknown[]).filter((c): c is [string, string] => Array.isArray(c) && typeof c[0] === 'string' && typeof c[1] === 'string')
          : []
        return cookies.length ? { cookies, savedAt: row.updated_at ?? null } : null
      } catch {
        return null
      }
    },
    async save(cookies) {
      try {
        if (!cookies?.length) await db.from('hr_secrets').delete().eq('key', FLEXSHIP_SESSION_KEY)
        else await db.from('hr_secrets').upsert({ key: FLEXSHIP_SESSION_KEY, value: JSON.stringify({ cookies }), updated_at: new Date().toISOString() }, { onConflict: 'key' })
      } catch {
        // Next run signs in again.
      }
    },
  }
}

/** In-memory store (tests). */
export function memorySessionStore(initial: [string, string][] | null = null): FlexshipSessionStore & { cookies: [string, string][] | null } {
  const s = {
    cookies: initial,
    async load() { return s.cookies?.length ? { cookies: s.cookies, savedAt: null } : null },
    async save(c: [string, string][] | null) { s.cookies = c?.length ? c : null },
  }
  return s
}
