// Admin access for the Central Market pages and /api/admin/cm/*.
// super_admin + ops_manager only, checked server-side (same roles as the rest of
// the admin app). Copied rather than imported from lib/events so CM stays its own module.
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { kioskFor, type KioskRow } from './kiosk-db'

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

/**
 * Admin check + the kiosk the request is for (?kiosk=cm|sunway, default cm). Every
 * per-kiosk admin API uses this; staff/PINs, discounts and PT pay are shared and do not.
 */
type AdminOk = Exclude<Awaited<ReturnType<typeof requireCmAdmin>>, { error: Response }>
export async function requireCmAdminKiosk(req: Request): Promise<{ error: Response } | (AdminOk & { kiosk: KioskRow })> {
  const auth = await requireCmAdmin()
  if ('error' in auth && auth.error) return { error: auth.error }
  const ok = auth as AdminOk
  const kiosk = await kioskFor(req, ok.db)
  if (kiosk instanceof Response) return { error: kiosk }
  return { ...ok, kiosk }
}
