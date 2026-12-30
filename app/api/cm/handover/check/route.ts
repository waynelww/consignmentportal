import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { breakdownSen, isCompleteBreakdown } from '@/lib/cm/handover-rules'
import {
  decideRound, isStale, loadCurrentRound, loadHandoverById, loadRound, rpcError,
} from '@/lib/cm/handover-db'
import { incomingViewFor } from '@/lib/cm/handover-responses'

export const dynamic = 'force-dynamic'

const DenomCount = z.number().int().min(0).max(100000)
const Breakdown = z.object({
  '100': DenomCount, '50': DenomCount, '20': DenomCount, '10': DenomCount, '5': DenomCount, '1': DenomCount,
  '0.5': DenomCount, '0.2': DenomCount, '0.1': DenomCount, '0.05': DenomCount,
}).strict()

const Body = z.object({
  handover_id: z.string().uuid(),
  incoming_staff_id: z.string().uuid(),
  round: z.number().int().min(1),
  // The SKUs this round asks for, counted blind. The server refuses any other set.
  counts: z.array(z.object({ product_id: z.string().uuid(), counted: z.number().int().min(0).max(100000) })),
  // Cash: a total in sen (mode total), or the note and coin counts (mode denominations).
  cash: z.union([
    z.object({ total_sen: z.number().int().min(0).max(100000000) }).strict(),
    z.object({ breakdown: Breakdown }).strict(),
  ]).optional(),
})

// GET ?id=&staff_id= — the incoming PT's view of the current round (lines and what to ask).
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const id = req.nextUrl.searchParams.get('id') ?? ''
  const staffId = req.nextUrl.searchParams.get('staff_id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(staffId)) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  const me = await cmSession(req, db, staffId)
  if (!me) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })
  const h = await loadHandoverById(db, kiosk.id, id)
  if (!h || h.incoming_staff_id !== me.id) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  return Response.json(await incomingViewFor(db, h))
}

// POST — the incoming PT's blind counts for the round. Then the server decides: match ->
// the handover completes; mismatch -> the recount round opens for the lines that differ.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Count every SKU and enter the cash.' }, { status: 400 })
  const body = parsed.data

  const me = await cmSession(req, db, body.incoming_staff_id)
  if (!me) return Response.json({ error: 'Sign in with your own PIN first.' }, { status: 401 })
  const h = await loadHandoverById(db, kiosk.id, body.handover_id)
  if (!h || h.incoming_staff_id !== me.id) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  if (body.round !== h.round_no) return Response.json({ error: 'This count has moved on. Check the screen again.' }, { status: 409 })

  const round = await loadRound(db, h.id, body.round)
  if (!round) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  if (round.result !== 'open') return Response.json({ error: 'This count is already decided.' }, { status: 409 })
  const cashNeeded = round.kind === 'spot' || round.cash_recount
  if (cashNeeded && !body.cash) return Response.json({ error: 'Enter the cash in the drawer.' }, { status: 400 })
  if (body.cash && 'breakdown' in body.cash && !isCompleteBreakdown(body.cash.breakdown)) {
    return Response.json({ error: 'Count each note and coin again.' }, { status: 400 })
  }
  const cash = body.cash
    ? ('breakdown' in body.cash
        ? { total_sen: breakdownSen(body.cash.breakdown), breakdown: body.cash.breakdown }
        : { total_sen: body.cash.total_sen })
    : null

  const { error } = await db.rpc('cm_handover_submit', { p_kiosk: kiosk.id,
    p_handover_id: h.id, p_round: body.round, p_side: 'incoming', p_staff_id: me.id,
    p_counts: body.counts, p_cash: cash,
  })
  if (error && isStale(error.message)) {
    return Response.json(await incomingViewFor(db, h, await loadCurrentRound(db, h)))
  }
  if (error) {
    const mapped = rpcError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  const fresh = await loadRound(db, h.id, body.round)
  if (fresh) {
    const decided = await decideRound(db, h, fresh)
    if (decided.error && !isStale(decided.error)) {
      const mapped = rpcError(decided.error, kiosk.name)
      return Response.json({ error: mapped.error }, { status: mapped.status })
    }
  }
  const latest = await loadHandoverById(db, kiosk.id, h.id)
  if (!latest) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  return Response.json(await incomingViewFor(db, latest))
}
