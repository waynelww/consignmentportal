import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { closingResult } from '@/lib/cm/handover-db'

export const dynamic = 'force-dynamic'

const Count = z.object({ product_id: z.string().uuid(), counted: z.number().int().min(0).max(100000) })

// Cash by denomination: exactly these ten keys (RM notes, then 50 to 5 sen), whole counts.
// The SQL (cm_handover_cash) checks that they add up to cash_counted, to the sen.
const DenomCount = z.number().int().min(0).max(100000)
const CashBreakdown = z.object({
  '100': DenomCount, '50': DenomCount, '20': DenomCount, '10': DenomCount, '5': DenomCount, '1': DenomCount,
  '0.5': DenomCount, '0.2': DenomCount, '0.1': DenomCount, '0.05': DenomCount,
}).strict()

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  // The PT ending the shift (owner of the open shift). Must be signed in on this device.
  outgoing_staff_id: z.string().uuid(),
  // A handover to another PT never goes here: it uses the QR flow (/api/cm/handover/*).
  incoming_staff_id: z.string().uuid().nullable().optional(),
  display: z.array(Count),                       // every active SKU, blind, by the outgoing PT
  back: z.array(Count).nullable().optional(),    // every active SKU: the last shift of the day counts BACK too
  cash_counted: z.number().min(0).max(1000000),
  cash_breakdown: CashBreakdown,
  card_terminal_total: z.number().min(0).max(1000000),
  // Kept for the offline queue's shape. Not used at the end of the day: nothing to recount without a second PT.
  flags: z.array(z.string().uuid()).default([]),
  recounts: z.array(z.object({
    product_id: z.string().uuid(),
    count_a: z.number().int().min(0).max(100000),
    count_b: z.number().int().min(0).max(100000),
  })).default([]),
  keep_helper: z.boolean().default(false),
})

// POST — end of day (no incoming PT): the outgoing PT's blind count of DISPLAY and BACK,
// the cash and the card total close the shift for the day. The handover to another PT is
// /api/cm/handover/* (QR and spot check).
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Count every SKU and enter cash and card totals.' }, { status: 400 })
  const body = parsed.data
  if (body.incoming_staff_id || body.flags.length > 0 || body.recounts.length > 0) {
    return Response.json({ error: 'Hand over with the QR code, not here.' }, { status: 400 })
  }

  const outgoing = await cmSession(req, db, body.outgoing_staff_id)
  if (!outgoing) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })

  const { data, error } = await db.rpc('cm_handover_cash', { p_kiosk: kiosk.id,
    p_client_id: body.client_id,
    p_shift_id: body.shift_id,
    p_outgoing_staff_id: outgoing.id,
    p_incoming_staff_id: null,
    p_display: body.display,
    p_back: body.back ?? null,
    p_cash_counted: body.cash_counted,
    p_card_terminal: body.card_terminal_total,
    p_flags: [],
    p_recounts: [],
    p_keep_helper: false,
    p_cash_breakdown: body.cash_breakdown,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  const closedId = (data as { shift_id?: string } | null)?.shift_id ?? body.shift_id
  const result = await closingResult(db, closedId, outgoing.name)
  return Response.json({ ...((data ?? {}) as Record<string, unknown>), ...(result ?? {}), pt_name: outgoing.name })
}
