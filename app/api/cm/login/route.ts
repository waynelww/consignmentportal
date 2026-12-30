import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmCookieFor, CM_PIN_PATTERN, checkCmPin, cmCookieOptions, cmCookieWithPt, cmDevicePts, pinHashOf } from '@/lib/cm/session'

export const dynamic = 'force-dynamic'

const Body = z.object({ staff_id: z.string().uuid(), pin: z.string().regex(CM_PIN_PATTERN) })

// POST — a PT signs in on this device. Adds them to the device's PT list (the outgoing
// PT stays signed in during a weekend overlap). Wrong PINs are counted per PT.
export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Enter your 4-digit PIN.' }, { status: 400 })
  const { staff_id, pin } = parsed.data

  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const { data: staff } = await db.from('cm_staff').select('id, name, active, is_test').eq('id', staff_id).maybeSingle()
  if (!staff || !staff.active) return Response.json({ error: 'Not a kiosk PT.' }, { status: 404 })

  const result = await checkCmPin(db, req, staff_id, pin)
  if (result === 'locked') return Response.json({ error: 'Too many wrong PINs. Wait 5 minutes and try again.' }, { status: 429 })
  if (result === 'no_pin') return Response.json({ error: 'No PIN set for you yet. Ask an admin.' }, { status: 403 })
  if (result === 'wrong') return Response.json({ error: 'Wrong PIN.' }, { status: 401 })

  // Real and test PTs never share a device: each device runs in one mode.
  const newTest = Boolean(staff.is_test)
  const onDevice = await cmDevicePts(req, db)
  if (onDevice.some((p) => p.id !== staff_id && p.is_test !== newTest)) {
    return Response.json({ error: 'Real and test PTs cannot be signed in on the same device. Sign everyone out first.' }, { status: 409 })
  }

  const hash = await pinHashOf(db, staff_id)
  const res = NextResponse.json({ ok: true, staff: { id: staff.id, name: staff.name } })
  res.cookies.set(cmCookieFor(req), cmCookieWithPt(req, staff_id, hash!), cmCookieOptions())
  return res
}
