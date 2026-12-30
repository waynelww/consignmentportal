import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  reason: z.string().trim().min(1).max(200),
  // The PT voiding (stamped on the audit row). Must be signed in on this device.
  staff_id: z.string().uuid(),
})

// POST — void a sale made in the open shift. Reason required; stock goes back to DISPLAY.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const { id } = await params
  if (!z.string().uuid().safeParse(id).success) return Response.json({ error: 'Sale not found.' }, { status: 404 })

  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'A reason is required to void a sale.' }, { status: 400 })

  const { data, error } = await db.rpc('cm_void_sale', { p_kiosk: kiosk.id,
    p_client_id: parsed.data.client_id,
    p_sale_id: id,
    p_shift_id: parsed.data.shift_id,
    p_staff_id: staff.id,
    p_reason: parsed.data.reason,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json(data)
}
