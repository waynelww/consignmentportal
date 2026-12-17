// Who may open the Colour Catalogue, and which view they get.
// Admin + ops: admin view (with quantities), or the store view as a preview.
// Store logins (store_owner): the store view only, whatever they ask for.
import { createClient } from '@/lib/supabase/server'

export type CatalogueView = 'admin' | 'store'

export function resolveView(role: string | null | undefined, hasStore: boolean, requested: string | null): CatalogueView | null {
  if (role === 'super_admin' || role === 'ops_manager') return requested === 'store' ? 'store' : 'admin'
  if (role === 'store_owner' && hasStore) return 'store'
  return null
}

export function canManagePhotos(role: string | null | undefined): boolean {
  return role === 'super_admin' || role === 'ops_manager'
}

export async function currentViewer(): Promise<{ userId: string; role: string | null; hasStore: boolean } | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase.from('profiles').select('role, store_id').eq('id', user.id).single()
  return { userId: user.id, role: profile?.role ?? null, hasStore: !!profile?.store_id }
}
