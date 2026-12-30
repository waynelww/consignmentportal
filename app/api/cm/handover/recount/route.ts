import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { breakdownSen, isCompleteBreakdown } from '@/lib/cm/handover-rules'
import { decideRound, isStale, loadCurrentRound, loadHandoverById, loadRound, rpcError } from '@/lib/cm/handover-db'
import { outgoingStatusFor } from '@/lib/cm/handover-responses'

export const dynamic = 'force-dynamic'

const DenomCount = z.number().int().min(0).max(100000)
const Body = z.object({
  handover_id: z.string().uuid(),
  outgoing_staff_id: z.string().uuid(),
  round: z.number().int().min(1),
  // Only the SKUs this round asks for. The server refuses any other set.
  counts: z.array(z.object({ product_id: z.string().uuid(), counted: z.number().int().min(0).max(100000) })),
  // Only when this round recounts cash (the mismatch flagged it).
  cash_breakdown: z.object({
    '100': DenomCount, '50': DenomCount, '20': DenomCount, '10': DenomCount, '5': DenomCount, '1': DenomCount,
    '0.5': DenomCount, '0.2': DenomCount, '0.1': DenomCount, '0.05': DenomCount,
  }).strict().optional(),
})

// POST — the outgoing PT's blind recount of the lines the incoming PT disagreed with.
// When the incoming PT has also counted, the server decides: agree -> handover completes;
// disagree -> the same lines are recounted again.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Count every flagged SKU again.' }, { status: 400 })
  const body = parsed.data
  const me = await cmSession(req, db, body.outgoing_staff_id)
  if (!me) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })

  const h = await loadHandoverById(db, kiosk.id, body.handover_id)
  if (!h || h.outgoing_staff_id !== me.id) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  const round = await loadRound(db, h.id, body.round)
  if (!round || round.kind !== 'recount' || body.round !== h.round_no) {
    return Response.json({ error: 'This recount has moved on. Check the handover screen.' }, { status: 409 })
  }
  if (round.cash_recount && !body.cash_breakdown) {
    return Response.json({ error: 'Count the cash again by note and coin.' }, { status: 400 })
  }
  if (body.cash_breakdown && !isCompleteBreakdown(body.cash_breakdown)) {
    return Response.json({ error: 'Count each note and coin again.' }, { status: 400 })
  }
  const cash = body.cash_breakdown
    ? { total_sen: breakdownSen(body.cash_breakdown), breakdown: body.cash_breakdown }
    : null

  const { error } = await db.rpc('cm_handover_submit', { p_kiosk: kiosk.id,
    p_handover_id: h.id, p_round: body.round, p_side: 'outgoing', p_staff_id: me.id,
    p_counts: body.counts, p_cash: cash,
  })
  if (error && !isStale(error.message)) {
    const mapped = rpcError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  if (!error) {
    const fresh = await loadRound(db, h.id, body.round)
    if (fresh?.incoming_counts) {
      await decideRound(db, h, fresh)
    }
  }
  const latest = await loadHandoverById(db, kiosk.id, h.id)
  if (!latest) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  return Response.json(await outgoingStatusFor(db, latest, await loadCurrentRound(db, latest)))
}
