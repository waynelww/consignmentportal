import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { cmSession, checkCmPin, CM_PIN_PATTERN } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  // Required for the opening shift of the day; ignored later (the float is last shift's counted cash).
  opening_float: z.number().min(0).max(100000).nullable().optional(),
  // SKUs the incoming PT disagreed with the previous handover count.
  flags: z.array(z.string().uuid()).default([]),
  // Second PT who recounts the flagged SKUs, with their PIN.
  second_staff_id: z.string().uuid().nullable().optional(),
  second_pin: z.string().regex(CM_PIN_PATTERN).nullable().optional(),
  // Both counts for each flagged SKU.
  recounts: z.array(z.object({
    product_id: z.string().uuid(),
    count_a: z.number().int().min(0).max(100000),
    count_b: z.number().int().min(0).max(100000),
  })).default([]),
})

// POST — start a shift. Opening shift of the day: opening float required. Otherwise
// the incoming PT agrees with the last handover count, or flags SKUs; flagged SKUs
// are recounted by both PTs (the second PT signs in with their PIN) before it opens.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const staff = await cmSession(req, db)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })

  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Check the shift details and try again.' }, { status: 400 })
  const body = parsed.data

  if (body.flags.length > 0 || body.recounts.length > 0) {
    if (!body.second_staff_id || !body.second_pin) {
      return Response.json({ error: 'A second PT must sign in with their PIN to recount the flagged SKUs.' }, { status: 400 })
    }
    if (body.second_staff_id === staff.id) return Response.json({ error: 'The second counter must be a different PT.' }, { status: 400 })
    const pinResult = await checkCmPin(db, req, body.second_staff_id, body.second_pin)
    if (pinResult === 'locked') return Response.json({ error: 'The second PT is locked for 5 minutes after wrong PINs.' }, { status: 429 })
    if (pinResult !== 'ok') return Response.json({ error: 'The second PT’s PIN is wrong.' }, { status: 401 })
  }

  const recountsJson = body.recounts.map((r) => ({ ...r, second_staff_id: body.second_staff_id ?? null }))
  const { data, error } = await db.rpc('cm_start_shift', {
    p_client_id: body.client_id,
    p_staff_id: staff.id,
    p_opening_float: body.opening_float ?? null,
    p_flags: body.flags,
    p_recounts: recountsJson,
  })
  if (error) {
    const mapped = cmDbError(error.message)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json(data)
}
