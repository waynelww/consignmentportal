import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  staff_id: z.string().uuid(),
  opening_float: z.number().min(0).max(100000),
})

// POST — open the FIRST shift of the day (nothing open, no previous handover). Every
// later shift starts with /api/cm/shift/handover. One open shift at a time.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Enter the opening float.' }, { status: 400 })
  const staff = await cmSession(req, db, parsed.data.staff_id)
  if (!staff) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })

  const { data, error } = await db.rpc('cm_open_shift', { p_kiosk: kiosk.id,
    p_client_id: parsed.data.client_id,
    p_staff_id: staff.id,
    p_opening_float: parsed.data.opening_float,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json(data)
}
