import type { SupabaseClient } from '@supabase/supabase-js'
import { logAdmin } from './admin-log'

/**
 * Anonymise a member: personal fields are replaced/cleared, counts and voucher state are kept, the member is
 * out of future draws. Consent history stays (it is the record of what they agreed to). Flags that quoted their
 * contact details are scrubbed. Returns false if the member is missing or already anonymised.
 */
export async function anonymiseMember(db: SupabaseClient, memberId: string, actorId: string, now: Date = new Date()): Promise<boolean> {
  const iso = now.toISOString()
  const { data, error } = await db
    .from('crm_members')
    .update({
      first_name: 'Anonymised member',
      whatsapp: null,
      email: null,
      birthday_month: null,
      lucky_draw_opt_in: false,
      lucky_draw_consented_at: null,
      anonymised_at: iso,
      anonymised_by: actorId,
      updated_at: iso,
    })
    .eq('id', memberId)
    .is('anonymised_at', null)
    .select('id')
  if (error) throw new Error(error.message)
  if (!data?.length) return false
  await db.from('crm_flags').update({ detail: '[anonymised]' }).eq('member_id', memberId)
  await logAdmin(db, actorId, 'member.anonymise', 'member', memberId, 'personal fields removed; counts and voucher state kept')
  return true
}
