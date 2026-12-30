import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { loadHandoverById, rpcError } from '@/lib/cm/handover-db'

export const dynamic = 'force-dynamic'

const Body = z.object({ handover_id: z.string().uuid(), outgoing_staff_id: z.string().uuid() })

// POST — "Cancel handover". Voids the pending handover; the shift takes sales again.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Bad request.' }, { status: 400 })
  const me = await cmSession(req, db, parsed.data.outgoing_staff_id)
  if (!me) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })
  const h = await loadHandoverById(db, kiosk.id, parsed.data.handover_id)
  if (!h || h.outgoing_staff_id !== me.id) return Response.json({ error: 'Handover not found.' }, { status: 404 })

  const { error } = await db.rpc('cm_handover_cancel', { p_kiosk: kiosk.id, p_handover_id: h.id, p_outgoing_staff_id: me.id })
  if (error) {
    const mapped = rpcError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json({ ok: true, state: 'cancelled' })
}
