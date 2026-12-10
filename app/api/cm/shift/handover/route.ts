import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { classifyVariances } from '@/lib/cm/variance'
import { cmWhenLabel } from '@/lib/cm/day'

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
  // The PT taking over, signed in on this device. Null = last shift of the day (close).
  incoming_staff_id: z.string().uuid().nullable().optional(),
  display: z.array(Count),                       // every active SKU, blind, by the outgoing PT
  back: z.array(Count).nullable().optional(),    // every active SKU, only when closing
  cash_counted: z.number().min(0).max(1000000),
  cash_breakdown: CashBreakdown,
  card_terminal_total: z.number().min(0).max(1000000),
  // SKUs the incoming PT did not agree with. Each is recounted by BOTH PTs.
  flags: z.array(z.string().uuid()).default([]),
  recounts: z.array(z.object({
    product_id: z.string().uuid(),
    count_a: z.number().int().min(0).max(100000), // incoming PT
    count_b: z.number().int().min(0).max(100000), // outgoing PT
  })).default([]),
  // Outgoing PT stays on the new shift as a helper (uses their own PIN session).
  keep_helper: z.boolean().default(false),
})

// POST — the handover. Runs when the incoming PT arrives: the outgoing PT's blind count
// closes the shift, the incoming PT agrees or flags SKUs, flagged SKUs are recounted by
// both PTs, and the new shift opens (or the day closes when no incoming PT is given).
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Count every SKU and enter cash and card totals.' }, { status: 400 })
  const body = parsed.data

  const outgoing = await cmSession(req, db, body.outgoing_staff_id)
  if (!outgoing) return Response.json({ error: 'The outgoing PT must sign in with their PIN.' }, { status: 401 })

  let incomingId: string | null = null
  if (body.incoming_staff_id) {
    const incoming = await cmSession(req, db, body.incoming_staff_id)
    if (!incoming) return Response.json({ error: 'The incoming PT must sign in with their PIN.' }, { status: 401 })
    incomingId = incoming.id
  }

  // cm_handover_cash checks the breakdown, runs cm_handover unchanged, and stores the breakdown
  // on the closed shift, all in one transaction.
  const { data, error } = await db.rpc('cm_handover_cash', {
    p_client_id: body.client_id,
    p_shift_id: body.shift_id,
    p_outgoing_staff_id: outgoing.id,
    p_incoming_staff_id: incomingId,
    p_display: body.display,
    p_back: body.back ? body.back : null,
    p_cash_counted: body.cash_counted,
    p_card_terminal: body.card_terminal_total,
    p_flags: body.flags,
    p_recounts: body.recounts,
    p_keep_helper: body.keep_helper,
    p_cash_breakdown: body.cash_breakdown,
  })
  if (error) {
    const mapped = cmDbError(error.message)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  // Results of the shift that just closed: variance per SKU, classified.
  const closedId = (data as { shift_id?: string } | null)?.shift_id ?? body.shift_id
  const { data: counts } = await db.from('cm_shift_counts')
    .select('product_id, zone, expected, counted, variance, products(sku, name, category)')
    .eq('shift_id', closedId)
  const rows = ((counts ?? []) as unknown as { product_id: string; zone: string; expected: number; counted: number; variance: number; products: { sku: string; name: string; category: string | null } }[])
  const display = rows.filter((r) => r.zone === 'display')
  const classified = classifyVariances(display.map((r) => ({
    product_id: r.product_id, sku: r.products.sku, category: r.products.category ?? '', variance: r.variance,
  })))
  const backRows = rows.filter((r) => r.zone === 'back').map((r) => ({
    product_id: r.product_id, sku: r.products.sku, name: r.products.name, expected: r.expected, counted: r.counted, variance: r.variance,
  }))

  return Response.json({
    ...((data ?? {}) as Record<string, unknown>),
    when_label: cmWhenLabel(),
    pt_name: outgoing.name,
    display: classified,
    back: backRows.sort((a, b) => a.sku.localeCompare(b.sku)),
    all_tally: classified.every((r) => r.variance === 0) && backRows.every((r) => r.variance === 0),
  })
}
