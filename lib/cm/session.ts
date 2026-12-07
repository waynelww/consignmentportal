// Central Market PIN sessions (/cm). No XCMS account: a PT picks their tile and
// enters a 4-digit PIN (hash in cm_staff_pins, server-only) -> HMAC-signed cookie
// `xcms_cm`. The cookie carries a fingerprint of the PIN hash, so an admin PIN
// reset signs that PT out everywhere. 5 wrong PINs -> that PT is locked 5 minutes
// (counted per PT in rate_limit_attempts, not per IP, so shared Wi-Fi never locks
// everyone). Same pattern as lib/pos/session.ts, kept separate on purpose.

import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { hashSecret, verifySecret } from '@/lib/hr/portal-session'

export { hashSecret, verifySecret }

export const CM_COOKIE = 'xcms_cm'
export const CM_PIN_PATTERN = /^\d{4}$/
export const CM_SESSION_MAX_AGE = 60 * 60 * 12
const LOCK_ENDPOINT = 'cm-pin'
const LOCK_MAX_FAILS = 5
const LOCK_SECONDS = 300

function signingKey(): Buffer {
  const base = process.env.CM_SESSION_SECRET || process.env.HR_PORTAL_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base) throw new Error('No signing secret for Central Market sessions')
  return createHash('sha256').update(`xcms-central-market:${base}`).digest()
}
const fingerprint = (stored: string) => createHash('sha256').update(stored).digest('base64url').slice(0, 12)

interface CmToken { t: 'cm'; s: string; v: string; exp: number }

export function cmToken(staffId: string, pinHash: string): string {
  const payload: CmToken = { t: 'cm', s: staffId, v: fingerprint(pinHash), exp: Math.floor(Date.now() / 1000) + CM_SESSION_MAX_AGE }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${createHmac('sha256', signingKey()).update(body).digest('base64url')}`
}

function unsign(token: string | undefined): CmToken | null {
  if (!token) return null
  const [body, mac] = token.split('.')
  if (!body || !mac) return null
  const expected = createHmac('sha256', signingKey()).update(body).digest()
  const given = Buffer.from(mac, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as CmToken
    return p.t === 'cm' && p.exp > Date.now() / 1000 ? p : null
  } catch { return null }
}

export function cmCookieOptions(maxAge = CM_SESSION_MAX_AGE) {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge }
}

export function generateCmPin(): string {
  return String(randomInt(0, 10000)).padStart(4, '0')
}

export async function setCmPin(db: SupabaseClient, staffId: string, pin: string): Promise<void> {
  const { error } = await db.from('cm_staff_pins')
    .upsert({ staff_id: staffId, pin_hash: hashSecret(pin), updated_at: new Date().toISOString() })
  if (error) throw new Error(`Could not save PIN: ${error.message}`)
}

export interface CmStaff { id: string; name: string }

/** The signed-in PT, or null. Needs a valid cookie, an active PT and an unchanged PIN. */
export async function cmSession(req: NextRequest, db: SupabaseClient): Promise<CmStaff | null> {
  const token = unsign(req.cookies.get(CM_COOKIE)?.value)
  if (!token) return null
  const [{ data: pin }, { data: staff }] = await Promise.all([
    db.from('cm_staff_pins').select('pin_hash').eq('staff_id', token.s).maybeSingle(),
    db.from('cm_staff').select('id, name, active').eq('id', token.s).maybeSingle(),
  ])
  if (!staff || !staff.active || !pin?.pin_hash) return null
  if (fingerprint(pin.pin_hash) !== token.v) return null
  return { id: staff.id, name: staff.name }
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

/** Checks a PT's PIN (lockout + attempt log). Used for log-in and for the second PT's PIN in a recount. */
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
