import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor, giftSetConfigOf } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { loadCmCatalog } from '@/lib/cm/catalog'
import { priceSale, GIFT_SET_MAX } from '@/lib/cm/pricing'
import { cmDbError } from '@/lib/cm/errors'
import { fromSen, toSen } from '@/lib/cm/money'
import type { PosDiscount } from '@/lib/pos/discounts'
import { lookupCardVoucher, crmDbError, tillCheck } from '@/lib/crm/cm-voucher'
import { cardDiscountAmount, cardLabel } from '@/lib/crm/voucher-rules'
import { deactivateCardVoucher } from '@/lib/crm/deactivate'
import { cmMarkDecision } from '@/lib/crm/rules'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  // The PT ringing the sale (stamped on the sale). Must be signed in on this device.
  staff_id: z.string().uuid(),
  payment: z.enum(['cash', 'card', 'qr']),
  lines: z.array(z.object({ key: z.string().min(1).max(64), qty: z.number().int() })).default([]),
  // Gift sets (kiosks with gift sets on): the pair's tile id only; the server adds the patch
  // (PATCHES product, RM0) and prices the set. A `patch` field from an older queued sale is ignored.
  gift_sets: z.array(z.object({ pair_key: z.string().min(1).max(64) })).max(GIFT_SET_MAX).default([]),
  discount_id: z.string().uuid().nullable().optional(),
  // Xocks Card code. One discount per sale: never combined with discount_id.
  voucher_code: z.string().min(4).max(40).nullable().optional(),
  cash_received: z.number().min(0).max(1000000).nullable().optional(),
  offline: z.boolean().default(false),
})

// POST — record a sale in the open shift. Prices, the patch rule and the discount are
// recalculated here; the client's numbers are never trusted. Stock comes off DISPLAY.
// Offline replays (offline = true) are never blocked on stock: the SQL flags any shortfall.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Check the cart and try again.' }, { status: 400 })
  const body = parsed.data

  if (body.voucher_code && body.discount_id) {
    return Response.json({ error: 'Use either a discount or a Xocks Card on one sale, not both.' }, { status: 400 })
  }
  if (body.voucher_code && body.offline) {
    return Response.json({ error: 'A Xocks Card needs a connection. Try again when the till is online.' }, { status: 400 })
  }

  const [{ tiles }, { data: discounts }] = await Promise.all([
    loadCmCatalog(db, { test: staff.is_test, kiosk: kiosk.id }),
    db.from('cm_discounts').select('id, label, type, params, sort').eq('active', true),
  ])
  const priced = priceSale(
    tiles,
    body.lines.map((l) => ({ key: l.key, qty: l.qty })),
    body.gift_sets,
    (discounts ?? []) as PosDiscount[],
    body.discount_id ?? null,
    giftSetConfigOf(kiosk),
  )
  if (!priced.ok) {
    // A gift set sent to a kiosk without them (e.g. Central Market) is refused outright.
    if (priced.code === 'GIFT_SET_OFF') return Response.json({ error: priced.error, code: 'CM:GIFT_SET_OFF' }, { status: 403 })
    return Response.json({ error: priced.error }, { status: 400 })
  }

  // The sale's money: either the normal priced cart, or the cart with the Xocks Card applied.
  let finalLabel = priced.discount_label
  let finalAmount = priced.discount_amount
  let finalTotal = priced.total
  let voucher: { id: string; code: string; percent: number; deactivate_status: string | null } | null = null
  if (body.voucher_code) {
    const found = await lookupCardVoucher(db, body.voucher_code)
    if (!found.found) return Response.json({ error: found.error }, { status: found.status })
    // Gift sets never count towards or get the card discount: loose items only.
    const check = tillCheck(found.voucher, priced.loose_subtotal)
    if (!check.ok) return Response.json({ error: check.error }, { status: 400 })
    finalAmount = cardDiscountAmount(found.voucher.percent, [{ unit_price: priced.loose_subtotal, qty: 1, is_pair: false, is_patch: false, design: false }])
    finalTotal = fromSen(toSen(priced.subtotal) - toSen(finalAmount) - toSen(priced.gift_set_saving))
    finalLabel = cardLabel(found.voucher.percent)
    voucher = found.voucher
  }

  let change: number | null = null
  let cashReceived: number | null = null
  if (body.payment === 'cash') {
    if (body.cash_received == null) return Response.json({ error: 'Enter the cash received.' }, { status: 400 })
    if (toSen(body.cash_received) < toSen(finalTotal)) return Response.json({ error: 'Cash received is less than the total.' }, { status: 400 })
    cashReceived = body.cash_received
    change = fromSen(toSen(body.cash_received) - toSen(finalTotal))
  }

  const common = {
    p_kiosk: kiosk.id,
    p_client_id: body.client_id,
    p_shift_id: body.shift_id,
    p_staff_id: staff.id,
    p_payment: body.payment,
    p_subtotal: priced.subtotal,
    p_discount_label: finalLabel,
    p_discount_amount: finalAmount,
    p_total: finalTotal,
    p_cash_received: cashReceived,
    p_change: change,
    p_items: priced.items,
    p_offline: body.offline,
  }

  // Real sale with a Xocks Card: the voucher is marked in the SAME transaction as the sale (crm_record_cm_sale).
  // Test PT: the sale runs exactly as a normal test sale, the real voucher is never marked and Shopify is not called.
  const markDecision = cmMarkDecision({ isTest: staff.is_test, hasVoucher: Boolean(voucher) })
  let data: unknown = null
  let error: { message: string } | null = null
  if (voucher && markDecision === 'mark') {
    ;({ data, error } = await db.rpc('crm_record_cm_sale', { p_kiosk: kiosk.id,
      p_voucher_code: voucher.code,
      p_client_id: common.p_client_id,
      p_shift_id: common.p_shift_id,
      p_staff_id: common.p_staff_id,
      p_payment: common.p_payment,
      p_subtotal: common.p_subtotal,
      p_discount_label: common.p_discount_label,
      p_discount_amount: common.p_discount_amount,
      p_total: common.p_total,
      p_cash_received: common.p_cash_received,
      p_change: common.p_change,
      p_items: common.p_items,
      p_offline: common.p_offline,
    }))
  } else {
    ;({ data, error } = await db.rpc('cm_record_sale', common))
  }
  if (error) {
    const crm = crmDbError(error.message)
    if (crm) return Response.json({ error: crm.error }, { status: crm.status })
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }

  const result = data as Record<string, unknown>
  let voucherOut: Record<string, unknown> | null = null
  if (voucher && markDecision === 'mark') {
    // Switch the Shopify code off so it cannot also be used online. Retries and flags on failure.
    // Also runs for a retried sale whose code was not yet switched off.
    const { data: row } = await db.from('crm_vouchers').select('id, deactivate_status').eq('id', voucher.id).single()
    let status = row?.deactivate_status ?? 'pending'
    if (status !== 'done') status = await deactivateCardVoucher(db, voucher.id)
    voucherOut = { code: voucher.code, percent: voucher.percent, deactivate_status: status }
  }

  return Response.json({
    ...result,
    change,
    total: finalTotal,
    discount_label: finalLabel,
    discount_amount: finalAmount,
    gift_sets: priced.gift_sets,
    gift_set_total: priced.gift_set_total,
    gift_set_saving: priced.gift_set_saving,
    ...(voucherOut ? { voucher: voucherOut } : {}),
  })
}
