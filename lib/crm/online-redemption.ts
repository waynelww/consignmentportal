// Isolated step on the Shopify ORDERS_PAID webhook: if the order used a Xocks Card code, mark that
// voucher redeemed online. Idempotent (a retry finds the voucher already redeemed by the same order).
// Gang's handling is not touched: the webhook calls this inside its own try/catch and ignores the result.
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchOrderCardInfo } from './shopify'
import { isCardCode } from './codes'
import { redemptionOutcome } from './rules'

export async function recordCardOnlineRedemption(orderId: string | number): Promise<{ recorded: number; flagged: number }> {
  const info = await fetchOrderCardInfo(orderId)
  if (!info) return { recorded: 0, flagged: 0 }
  const codes = info.discountCodes.map((c) => c.toUpperCase()).filter(isCardCode)
  if (!codes.length) return { recorded: 0, flagged: 0 }

  const db = createAdminClient()
  const orderNumber = info.orderName.replace(/^#/, '')
  const channel = info.sourceName === 'web' ? 'online' : 'shopify_other'
  let recorded = 0
  let flagged = 0

  for (const code of codes) {
    const { data: v } = await db
      .from('crm_vouchers')
      .select('id, member_id, redeemed_at, redeemed_channel, redeemed_order_id')
      .eq('code', code)
      .maybeSingle()
    if (!v) continue

    const outcome = redemptionOutcome(v, String(orderId))
    if (outcome === 'already_recorded') continue // webhook retry for the same order
    if (outcome === 'conflict') {
      await db.from('crm_flags').insert({
        kind: 'double_redemption', voucher_id: v.id, member_id: v.member_id,
        detail: `${code} used on order ${orderNumber} (${channel}) but already redeemed via ${v.redeemed_channel} (order ${v.redeemed_order_id ?? 'Central Market sale'}).`,
      })
      flagged++
      continue
    }

    const { data: updated } = await db
      .from('crm_vouchers')
      .update({
        redeemed_at: new Date().toISOString(),
        redeemed_channel: channel,
        redeemed_order_id: String(orderId),
        redeemed_order_number: orderNumber,
        redeemed_subtotal: info.subtotal,
        redeemed_discount: info.discount,
        updated_at: new Date().toISOString(),
      })
      .eq('id', v.id)
      .is('redeemed_at', null)
      .select('id')
    if (updated?.length) {
      recorded++
      if (channel !== 'online') {
        await db.from('crm_flags').insert({
          kind: 'redeemed_outside_online', voucher_id: v.id, member_id: v.member_id,
          detail: `${code} used on order ${orderNumber} from source "${info.sourceName ?? 'unknown'}", not the online store.`,
        })
        flagged++
      }
    }
  }
  return { recorded, flagged }
}
