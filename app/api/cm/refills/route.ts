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
  // The PT refilling (stamped on the refill). Must be signed in on this device.
  staff_id: z.string().uuid(),
  items: z.array(z.object({ product_id: z.string().uuid(), qty: z.number().int().min(1).max(10000) })).min(1),
})

// POST — refill DISPLAY from BACK (one batch, logged with PT + shift + time).
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Pick the SKUs and quantities to refill.' }, { status: 400 })

  const { data, error } = await db.rpc('cm_refill', { p_kiosk: kiosk.id,
    p_client_id: parsed.data.client_id,
    p_shift_id: parsed.data.shift_id,
    p_staff_id: staff.id,
    p_items: parsed.data.items,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json(data)
}
