import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

// Admin/ops pages only. Part-timers are redirected away.
export async function requireHistoryAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'super_admin' && profile.role !== 'ops_manager')) redirect('/admin')
  return profile.role as 'super_admin' | 'ops_manager'
}
