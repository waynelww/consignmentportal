import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmCookieFor, cmCookieOptions, cmCookieWithoutPt, cmDevicePts } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'

export const dynamic = 'force-dynamic'

const Body = z.object({ staff_id: z.string().uuid().nullable().optional() })

// POST — "Log out" for one PT. A helper on the open shift leaves it with no count
// (cm_leave_shift). The owner of an open shift cannot log out until the handover is done.
// With no staff_id, the whole device is signed out.
export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await req.json().catch(() => ({})))
  const staffId = parsed.success ? parsed.data.staff_id ?? null : null

  if (!staffId) {
    const res = NextResponse.json({ ok: true })
    res.cookies.set(cmCookieFor(req), '', cmCookieOptions(0))
    return res
  }

  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const signedIn = await cmDevicePts(req, db)
  if (!signedIn.some((p) => p.id === staffId)) {
    return Response.json({ error: 'That PT is not signed in on this device.' }, { status: 401 })
  }

  const { error } = await db.rpc('cm_leave_shift', { p_kiosk: kiosk.id, p_staff: staffId })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  const remaining = signedIn.filter((p) => p.id !== staffId)
  const res = NextResponse.json({ ok: true, device_pts: remaining })
  if (remaining.length === 0) res.cookies.set(cmCookieFor(req), '', cmCookieOptions(0))
  else res.cookies.set(cmCookieFor(req), cmCookieWithoutPt(req, staffId), cmCookieOptions())
  return res
}
