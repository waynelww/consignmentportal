// Server side of the kiosk model: which kiosk a request is for, and its cm_kiosks row.
// The till sends the kiosk in the x-cm-kiosk header; admin APIs take ?kiosk=. Both
// default to Central Market ('cm'), so old phones and old links keep working.
import type { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_KIOSK, KIOSK_HEADER, kioskOrDefault } from './kiosks'
import type { GiftSetConfig } from './pricing'

export interface KioskRow {
  id: string
  code: string
  name: string
  location_id: string
  default_float: number
  default_par: number
  baseline_at: string | null
  baseline_by_staff: string | null
  baseline_by_user: string | null
  test_baseline_at: string | null
  test_baseline_by_staff: string | null
  till_start: string
  active: boolean
  sort: number
  gift_set_enabled: boolean
  gift_set_price: number
  gift_set_bundle_price: number
  gift_set_patches: string[]
}

export const KIOSK_COLS = 'id, code, name, location_id, default_float, default_par, baseline_at, baseline_by_staff, baseline_by_user, test_baseline_at, test_baseline_by_staff, till_start, active, sort, gift_set_enabled, gift_set_price, gift_set_bundle_price, gift_set_patches'

/** The kiosk code a request asks for (?kiosk= first, then the header). '' = not given. */
export function requestedKioskCode(req: NextRequest | Request): string {
  const url = new URL(req.url)
  return (url.searchParams.get('kiosk') ?? req.headers.get(KIOSK_HEADER) ?? '').trim().toLowerCase()
}

/** The kiosk code for a request, defaulting to cm. Null when the code is not a known kiosk. */
export function kioskCodeOf(req: NextRequest | Request): string | null {
  return kioskOrDefault(requestedKioskCode(req))?.code ?? null
}

function normalise(r: Record<string, unknown>): KioskRow {
  return {
    ...(r as unknown as KioskRow),
    default_float: Number(r.default_float),
    default_par: Number(r.default_par),
    gift_set_enabled: r.gift_set_enabled === true,
    gift_set_price: Number(r.gift_set_price ?? 0),
    gift_set_bundle_price: Number(r.gift_set_bundle_price ?? 0),
    gift_set_patches: Array.isArray(r.gift_set_patches) ? (r.gift_set_patches as string[]) : [],
  }
}

/** The kiosk's gift set settings, as the pricing and the till use them. */
export function giftSetConfigOf(k: KioskRow): GiftSetConfig {
  return { enabled: k.gift_set_enabled, price: k.gift_set_price, bundle_price: k.gift_set_bundle_price, patches: k.gift_set_patches }
}

export async function loadKiosk(db: SupabaseClient, code: string): Promise<KioskRow | null> {
  const { data, error } = await db.from('cm_kiosks').select(KIOSK_COLS).eq('code', code).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? normalise(data as Record<string, unknown>) : null
}

export async function loadKioskById(db: SupabaseClient, id: string): Promise<KioskRow | null> {
  const { data, error } = await db.from('cm_kiosks').select(KIOSK_COLS).eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? normalise(data as Record<string, unknown>) : null
}

export async function loadKiosks(db: SupabaseClient): Promise<KioskRow[]> {
  const { data, error } = await db.from('cm_kiosks').select(KIOSK_COLS).order('sort')
  if (error) throw new Error(error.message)
  return ((data ?? []) as Record<string, unknown>[]).map(normalise)
}

/** Every kiosk stock location id (the BACK-only rule and the location lists use this). */
export async function kioskLocationIds(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from('cm_kiosks').select('location_id')
  if (error) throw new Error(error.message)
  return new Set(((data ?? []) as { location_id: string }[]).map((r) => r.location_id))
}

/**
 * The kiosk row for a request, or a 404 Response for an unknown kiosk.
 * Use: `const k = await kioskFor(req, db); if (k instanceof Response) return k`.
 */
export async function kioskFor(req: NextRequest | Request, db: SupabaseClient): Promise<KioskRow | Response> {
  const code = kioskCodeOf(req)
  if (!code) return Response.json({ error: 'Unknown kiosk.' }, { status: 404 })
  const row = await loadKiosk(db, code)
  if (!row) return Response.json({ error: 'Unknown kiosk.' }, { status: 404 })
  return row
}

export { DEFAULT_KIOSK }
