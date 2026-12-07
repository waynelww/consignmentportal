// Admin access for the Central Market pages and /api/admin/cm/*.
// super_admin + ops_manager only, checked server-side (same roles as the rest of
// the admin app). Copied rather than imported from lib/events so CM stays its own module.
import { createClient, createServiceClient } from '@/lib/supabase/server'

export async function requireCmAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: Response.json({ error: 'Unauthorized' }, { status: 401 }) }

  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'super_admin' && profile.role !== 'ops_manager')) {
    return { error: Response.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  const db = await createServiceClient()
  return { db, user, role: profile.role as 'super_admin' | 'ops_manager' }
}
