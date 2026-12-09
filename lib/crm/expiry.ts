import type { SupabaseClient } from '@supabase/supabase-js'

/** Stamps expired_at on every unused voucher past valid_until. Redeemed vouchers are never touched. Idempotent. */
export async function markExpiredVouchers(db: SupabaseClient, now: Date = new Date()): Promise<number> {
  const iso = now.toISOString()
  const { data, error } = await db
    .from('crm_vouchers')
    .update({ expired_at: iso, updated_at: iso })
    .is('redeemed_at', null)
    .is('expired_at', null)
    .lte('valid_until', iso)
    .select('id')
  if (error) throw new Error(error.message)
  return data?.length ?? 0
}
