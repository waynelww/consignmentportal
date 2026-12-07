import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { cmSession } from '@/lib/cm/session'
import { loadCmCatalog } from '@/lib/cm/catalog'
import { priceCart } from '@/lib/cm/pricing'
import { cmDbError } from '@/lib/cm/errors'
import { fromSen, toSen } from '@/lib/cm/money'
import type { PosDiscount } from '@/lib/pos/discounts'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  // The PT ringing the sale (stamped on the sale). Must be signed in on this device.
  staff_id: z.string().uuid(),
  payment: z.enum(['cash', 'card', 'qr']),
  lines: z.array(z.object({ key: z.string().min(1).max(64), qty: z.number().int() })).min(1),
  discount_id: z.string().uuid().nullable().optional(),
  cash_received: z.number().min(0).max(1000000).nullable().optional(),
  offline: z.boolean().default(false),
})

// POST — record a sale in the open shift. Prices, the patch rule and the discount are
// recalculated here; the client's numbers are never trusted. Stock comes off DISPLAY.
// Offline replays (offline = true) are never blocked on stock: the SQL flags any shortfall.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Check the cart and try again.' }, { status: 400 })
  const body = parsed.data

  const [{ tiles }, { data: discounts }] = await Promise.all([
    loadCmCatalog(db, { test: staff.is_test }),
    db.from('cm_discounts').select('id, label, type, params, sort').eq('active', true),
  ])
  const priced = priceCart(
    tiles,
    body.lines.map((l) => ({ key: l.key, qty: l.qty })),
    (discounts ?? []) as PosDiscount[],
    body.discount_id ?? null,
  )
  if (!priced.ok) return Response.json({ error: priced.error }, { status: 400 })

  let change: number | null = null
  let cashReceived: number | null = null
  if (body.payment === 'cash') {
    if (body.cash_received == null) return Response.json({ error: 'Enter the cash received.' }, { status: 400 })
    if (toSen(body.cash_received) < toSen(priced.total)) return Response.json({ error: 'Cash received is less than the total.' }, { status: 400 })
    cashReceived = body.cash_received
    change = fromSen(toSen(body.cash_received) - toSen(priced.total))
  }

  const { data, error } = await db.rpc('cm_record_sale', {
    p_client_id: body.client_id,
    p_shift_id: body.shift_id,
    p_staff_id: staff.id,
    p_payment: body.payment,
    p_subtotal: priced.subtotal,
    p_discount_label: priced.discount_label,
    p_discount_amount: priced.discount_amount,
    p_total: priced.total,
    p_cash_received: cashReceived,
    p_change: change,
    p_items: priced.items,
    p_offline: body.offline,
  })
  if (error) {
    const mapped = cmDbError(error.message)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json({ ...(data as Record<string, unknown>), change, total: priced.total })
}
