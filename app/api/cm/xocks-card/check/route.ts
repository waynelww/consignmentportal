import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { loadCmCatalog } from '@/lib/cm/catalog'
import { priceCart } from '@/lib/cm/pricing'
import { lookupCardVoucher, tillCheck } from '@/lib/crm/cm-voucher'
import { cardDiscountAmount, cardLabel } from '@/lib/crm/voucher-rules'
import { formatMytDate } from '@/lib/crm/codes'
import { fromSen, toSen } from '@/lib/cm/money'

export const dynamic = 'force-dynamic'

const Body = z.object({
  staff_id: z.string().uuid(),
  code: z.string().min(4).max(40),
  lines: z.array(z.object({ key: z.string().min(1).max(64), qty: z.number().int() })).min(1),
})

// POST /api/cm/xocks-card/check — the till asks whether a Xocks Card applies to the cart.
// Read-only: it marks nothing. The sale re-checks everything when it is recorded.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Check the cart and try again.' }, { status: 400 })

  const { tiles } = await loadCmCatalog(db, { test: staff.is_test, kiosk: kiosk.id })
  const priced = priceCart(tiles, parsed.data.lines.map((l) => ({ key: l.key, qty: l.qty })), [], null)
  if (!priced.ok) return Response.json({ error: priced.error }, { status: 400 })

  const found = await lookupCardVoucher(db, parsed.data.code)
  if (!found.found) return Response.json({ error: found.error }, { status: found.status })

  const v = found.voucher
  const check = tillCheck(v, priced.subtotal)
  if (!check.ok) return Response.json({ error: check.error }, { status: 400 })

  const amount = cardDiscountAmount(v.percent, [{ unit_price: priced.subtotal, qty: 1, is_pair: false, is_patch: false, design: false }])
  const total = fromSen(toSen(priced.subtotal) - toSen(amount))
  return Response.json({
    ok: true,
    code: v.code,
    label: cardLabel(v.percent),
    discount_amount: amount,
    subtotal: priced.subtotal,
    total,
    min_spend: v.min_spend,
    valid_until: formatMytDate(new Date(v.valid_until)),
  })
}
