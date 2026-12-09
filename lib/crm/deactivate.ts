// Switches a Xocks Card code off on Shopify after its voucher was used at the Central Market till.
// Retries inline, records the outcome on the voucher, and leaves a failed one visible on the admin page
// (crm_vouchers.deactivate_status = 'failed') so an admin can retry it there.
import type { SupabaseClient } from '@supabase/supabase-js'
import { deactivateCardDiscount } from './shopify'

const INLINE_ATTEMPTS = 3

export async function deactivateCardVoucher(db: SupabaseClient, voucherId: string): Promise<'done' | 'failed'> {
  const { data: v } = await db
    .from('crm_vouchers')
    .select('id, code, shopify_discount_id, deactivate_attempts')
    .eq('id', voucherId)
    .single()
  if (!v) throw new Error('voucher not found')
  if (!v.shopify_discount_id) {
    await db.from('crm_vouchers').update({ deactivate_status: 'failed', deactivate_error: 'No Shopify discount id on this voucher' }).eq('id', voucherId)
    return 'failed'
  }

  let lastError = ''
  let attempts = v.deactivate_attempts ?? 0
  for (let i = 0; i < INLINE_ATTEMPTS; i++) {
    attempts++
    try {
      await deactivateCardDiscount(v.shopify_discount_id)
      await db.from('crm_vouchers').update({
        deactivate_status: 'done', deactivate_attempts: attempts, deactivate_error: null,
        deactivated_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', voucherId)
      return 'done'
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      await new Promise((r) => setTimeout(r, 400 * (i + 1)))
    }
  }
  await db.from('crm_vouchers').update({
    deactivate_status: 'failed', deactivate_attempts: attempts, deactivate_error: lastError.slice(0, 500),
    updated_at: new Date().toISOString(),
  }).eq('id', voucherId)
  console.error('[crm deactivate] failed after retries', v.code, lastError)
  return 'failed'
}
