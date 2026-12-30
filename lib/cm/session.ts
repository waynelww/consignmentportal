// Central Market PIN sessions (/cm). No XCMS account: a PT picks their tile and
// enters a 4-digit PIN (hash in cm_staff_pins, server-only). A successful PIN adds
// that PT to the device's signed cookie for that kiosk (`xcms_cm` at Central Market,
// `xcms_cm_<code>` at any other kiosk), which holds up to 3 PTs at once:
// during a weekend overlap the outgoing and incoming PT are both on the device.
// Each entry carries a fingerprint of the PIN hash, so an admin PIN reset signs
// that PT out everywhere. 5 wrong PINs -> that PT is locked 5 minutes (counted per
// PT in rate_limit_attempts, not per IP, so shared Wi-Fi never locks everyone).

import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { hashSecret, verifySecret } from '@/lib/hr/portal-session'
import { DEFAULT_KIOSK } from './kiosks'
import { kioskCodeOf } from './kiosk-db'

export { hashSecret, verifySecret }

export const CM_COOKIE = 'xcms_cm'
/** The device cookie for a kiosk: xcms_cm for Central Market (unchanged), xcms_cm_<code> otherwise. */
export const cmCookieName = (kiosk: string) => (kiosk === DEFAULT_KIOSK ? CM_COOKIE : `${CM_COOKIE}_${kiosk}`)
/** The device cookie this request is for (its kiosk, default Central Market). */
export const cmCookieFor = (req: NextRequest) => cmCookieName(kioskCodeOf(req) ?? DEFAULT_KIOSK)
export const CM_PIN_PATTERN = /^\d{4}$/
export const CM_SESSION_MAX_AGE = 60 * 60 * 12
export const CM_MAX_DEVICE_PTS = 3
const LOCK_ENDPOINT = 'cm-pin'
const LOCK_MAX_FAILS = 5
const LOCK_SECONDS = 300

function signingKey(): Buffer {
  const base = process.env.CM_SESSION_SECRET || process.env.HR_PORTAL_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base) throw new Error('No signing secret for Central Market sessions')
  return createHash('sha256').update(`xcms-central-market:${base}`).digest()
}
const fingerprint = (stored: string) => createHash('sha256').update(stored).digest('base64url').slice(0, 12)

interface CmEntry { s: string; v: string; exp: number }
interface CmPayload { t: 'cm'; list: CmEntry[] }

function sign(payload: CmPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${createHmac('sha256', signingKey()).update(body).digest('base64url')}`
}

function unsign(token: string | undefined): CmEntry[] {
  if (!token) return []
  const [body, mac] = token.split('.')
  if (!body || !mac) return []
  const expected = createHmac('sha256', signingKey()).update(body).digest()
  const given = Buffer.from(mac, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return []
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as CmPayload
    if (p.t !== 'cm' || !Array.isArray(p.list)) return []
    const now = Date.now() / 1000
    return p.list.filter((e) => e.exp > now)
  } catch { return [] }
}

export function cmCookieOptions(maxAge = CM_SESSION_MAX_AGE) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge }
}

/** The cookie value after a PT signs in (newest last, capped at CM_MAX_DEVICE_PTS). */
export function cmCookieWithPt(req: NextRequest, staffId: string, pinHash: string): string {
  const exp = Math.floor(Date.now() / 1000) + CM_SESSION_MAX_AGE
  const kept = unsign(req.cookies.get(cmCookieFor(req))?.value).filter((e) => e.s !== staffId)
  const list = [...kept, { s: staffId, v: fingerprint(pinHash), exp }].slice(-CM_MAX_DEVICE_PTS)
  return sign({ t: 'cm', list })
}

/** The cookie value after a PT signs out of the device. */
export function cmCookieWithoutPt(req: NextRequest, staffId: string): string {
  const list = unsign(req.cookies.get(cmCookieFor(req))?.value).filter((e) => e.s !== staffId)
  return sign({ t: 'cm', list })
}

export function generateCmPin(): string {
  return String(randomInt(0, 10000)).padStart(4, '0')
}

export async function setCmPin(db: SupabaseClient, staffId: string, pin: string): Promise<void> {
  const { error } = await db.from('cm_staff_pins')
    .upsert({ staff_id: staffId, pin_hash: hashSecret(pin), updated_at: new Date().toISOString() })
  if (error) throw new Error(`Could not save PIN: ${error.message}`)
}

export interface CmStaff { id: string; name: string; is_test: boolean }

/** Every PT signed in on this device whose PIN is still the one they signed in with. */
export async function cmDevicePts(req: NextRequest, db: SupabaseClient): Promise<CmStaff[]> {
  const entries = unsign(req.cookies.get(cmCookieFor(req))?.value)
  if (entries.length === 0) return []
  const ids = entries.map((e) => e.s)
  const [{ data: pins }, { data: staff }] = await Promise.all([
    db.from('cm_staff_pins').select('staff_id, pin_hash').in('staff_id', ids),
    db.from('cm_staff').select('id, name, active, is_test').in('id', ids),
  ])
  const out: CmStaff[] = []
  for (const e of entries) {
    const st = (staff ?? []).find((x) => x.id === e.s)
    const pin = (pins ?? []).find((x) => x.staff_id === e.s)
    if (!st || !st.active || !pin?.pin_hash) continue
    if (fingerprint(pin.pin_hash) !== e.v) continue
    out.push({ id: st.id, name: st.name, is_test: Boolean(st.is_test) })
  }
  return out
}

/**
 * The PT acting on this request: `staffId` when given (must be signed in on this
 * device), otherwise the only PT signed in. Null when nobody valid is signed in.
 */
export async function cmSession(req: NextRequest, db: SupabaseClient, staffId?: string | null): Promise<CmStaff | null> {
  const pts = await cmDevicePts(req, db)
  if (staffId) return pts.find((p) => p.id === staffId) ?? null
  return pts[0] ?? null
}

export async function cmPinLockedSeconds(db: SupabaseClient, staffId: string): Promise<number> {
  const since = new Date(Date.now() - LOCK_SECONDS * 1000).toISOString()
  const { data } = await db.from('rate_limit_attempts').select('created_at, succeeded')
    .eq('email', `cm-staff:${staffId}`).eq('endpoint', LOCK_ENDPOINT)
    .gte('created_at', since).order('created_at', { ascending: false }).limit(LOCK_MAX_FAILS)
  if (!data || data.length < LOCK_MAX_FAILS || data.some((r) => r.succeeded)) return 0
  const latest = Date.parse(data[0].created_at)
  return Math.max(1, Math.ceil((latest + LOCK_SECONDS * 1000 - Date.now()) / 1000))
}

async function recordAttempt(db: SupabaseClient, req: NextRequest, staffId: string, ok: boolean) {
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  await db.from('rate_limit_attempts').insert({ ip, endpoint: LOCK_ENDPOINT, email: `cm-staff:${staffId}`, succeeded: ok })
}

/** Checks a PT's PIN (lockout + attempt log). */
export async function checkCmPin(db: SupabaseClient, req: NextRequest, staffId: string, pin: string):
  Promise<'ok' | 'wrong' | 'locked' | 'no_pin'> {
  const locked = await cmPinLockedSeconds(db, staffId)
  if (locked > 0) return 'locked'
  const { data } = await db.from('cm_staff_pins').select('pin_hash').eq('staff_id', staffId).maybeSingle()
  if (!data?.pin_hash) return 'no_pin'
  const ok = verifySecret(pin, data.pin_hash)
  await recordAttempt(db, req, staffId, ok)
  return ok ? 'ok' : 'wrong'
}

export async function pinHashOf(db: SupabaseClient, staffId: string): Promise<string | null> {
  const { data } = await db.from('cm_staff_pins').select('pin_hash').eq('staff_id', staffId).maybeSingle()
  return data?.pin_hash ?? null
}
