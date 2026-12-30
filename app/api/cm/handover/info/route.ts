import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { isHandoverTokenShape } from '@/lib/cm/handover-token'
import { loadHandoverByTokenHash } from '@/lib/cm/handover-db'
import { handoverInfoFor } from '@/lib/cm/handover-responses'

export const dynamic = 'force-dynamic'

const Body = z.object({ token: z.string() })

// POST {token} — public. What the QR page shows before the PT signs in: the state, the
// outgoing PT's name and whether this is a test handover. Never a count.
export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success || !isHandoverTokenShape(parsed.data.token)) {
    return Response.json({ error: 'This handover link is not valid. Ask the outgoing PT to show the code again.' }, { status: 404 })
  }
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const h = await loadHandoverByTokenHash(db, kiosk.id, parsed.data.token)
  if (!h) return Response.json({ error: 'This handover link is not valid. Ask the outgoing PT to show the code again.' }, { status: 404 })
  return Response.json(await handoverInfoFor(db, h))
}
