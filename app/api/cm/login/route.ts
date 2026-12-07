import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { CM_COOKIE, CM_PIN_PATTERN, checkCmPin, cmCookieOptions, cmToken, pinHashOf } from '@/lib/cm/session'

export const dynamic = 'force-dynamic'

const Body = z.object({ staff_id: z.string().uuid(), pin: z.string().regex(CM_PIN_PATTERN) })

export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Enter your 4-digit PIN.' }, { status: 400 })
  const { staff_id, pin } = parsed.data

  const db = await createServiceClient()
  const { data: staff } = await db.from('cm_staff').select('id, name, active').eq('id', staff_id).maybeSingle()
  if (!staff || !staff.active) return Response.json({ error: 'Not a Central Market PT.' }, { status: 404 })

  const result = await checkCmPin(db, req, staff_id, pin)
  if (result === 'locked') return Response.json({ error: 'Too many wrong PINs. Wait 5 minutes and try again.' }, { status: 429 })
  if (result === 'no_pin') return Response.json({ error: 'No PIN set for you yet. Ask an admin.' }, { status: 403 })
  if (result === 'wrong') return Response.json({ error: 'Wrong PIN.' }, { status: 401 })

  const hash = await pinHashOf(db, staff_id)
  const res = NextResponse.json({ ok: true, staff: { id: staff.id, name: staff.name } })
  res.cookies.set(CM_COOKIE, cmToken(staff_id, hash!), cmCookieOptions())
  return res
}
