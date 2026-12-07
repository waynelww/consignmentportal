import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { classifyVariances } from '@/lib/cm/variance'
import { cmWhenLabel } from '@/lib/cm/day'

export const dynamic = 'force-dynamic'

const Count = z.object({ product_id: z.string().uuid(), counted: z.number().int().min(0).max(100000) })

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  display: z.array(Count),             // every active SKU, blind
  back: z.array(Count).nullable().optional(), // every active SKU, only when closing
  closing: z.boolean().default(false),
  cash_counted: z.number().min(0).max(1000000),
  card_terminal_total: z.number().min(0).max(1000000),
})

// POST — end the shift (the handover). Blind counts only: the PT never sees the expected
// figure before submitting. The response carries the variance and the classification.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const staff = await cmSession(req, db)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })

  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Count every SKU and enter cash and card totals.' }, { status: 400 })
  const body = parsed.data

  const { data, error } = await db.rpc('cm_end_shift', {
    p_client_id: body.client_id,
    p_shift_id: body.shift_id,
    p_staff_id: staff.id,
    p_display: body.display,
    p_back: body.closing ? (body.back ?? []) : null,
    p_closing: body.closing,
    p_cash_counted: body.cash_counted,
    p_card_terminal: body.card_terminal_total,
  })
  if (error) {
    const mapped = cmDbError(error.message)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  // Results: variance per SKU and zone, classified (likely rung wrong vs missing).
  const { data: counts } = await db.from('cm_shift_counts')
    .select('product_id, zone, expected, counted, variance, products(sku, name, category)')
    .eq('shift_id', body.shift_id)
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
    pt_name: staff.name,
    display: classified,
    back: backRows.sort((a, b) => a.sku.localeCompare(b.sku)),
    all_tally: classified.every((r) => r.variance === 0) && backRows.every((r) => r.variance === 0),
  })
}
