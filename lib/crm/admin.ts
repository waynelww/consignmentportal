// Admin guard for /api/admin/crm/*. super_admin + ops_manager only, checked server-side.
// Kept in lib/crm (not imported from lib/cm) so Xocks Card stays its own module.
import { createClient, createServiceClient } from '@/lib/supabase/server'

export async function requireCrmAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: Response.json({ error: 'Unauthorized' }, { status: 401 }) }
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'super_admin' && profile.role !== 'ops_manager')) {
    return { error: Response.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  const db = await createServiceClient()
  return { db, user }
}

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
