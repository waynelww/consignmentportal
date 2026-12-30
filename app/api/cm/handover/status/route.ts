import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { loadHandoverById } from '@/lib/cm/handover-db'
import { outgoingStatusFor } from '@/lib/cm/handover-responses'

export const dynamic = 'force-dynamic'

// GET ?id= — the outgoing PT's handover screen: waiting, checking, recount (names only),
// done (with the closing result). Only the outgoing PT, signed in on this device, can read it.
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const h = await loadHandoverById(db, kiosk.id, id)
  if (!h) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  const me = await cmSession(req, db, h.outgoing_staff_id)
  if (!me) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })
  return Response.json(await outgoingStatusFor(db, h))
}
