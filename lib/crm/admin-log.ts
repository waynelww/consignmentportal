import type { SupabaseClient } from '@supabase/supabase-js'

/** Who changed what, when. Never holds personal details: only the field names or counts. */
export async function logAdmin(db: SupabaseClient, actorId: string | null, action: string, targetType: string, targetId: string | null, detail = ''): Promise<void> {
  const { error } = await db.from('crm_admin_log').insert({ actor_id: actorId, action, target_type: targetType, target_id: targetId, detail })
  if (error) console.error('[crm admin log]', error.message)
}
