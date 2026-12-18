// Access for the order tracker: admin + ops only (super_admin and ops_manager), checked server-side.
// Customer details in these tables are never sent to store owners or anyone signed out.
import { redirect } from 'next/navigation'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

export type OrdersRole = 'super_admin' | 'ops_manager'

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function requireOrdersAdmin(opts: { superAdminOnly?: boolean } = {}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: json({ error: 'Unauthorized' }, 401) }
  const { data: profile } = await supabase.from('profiles').select('role, full_name').eq('id', user.id).single()
  const role = profile?.role as string | undefined
  const allowed = opts.superAdminOnly ? role === 'super_admin' : role === 'super_admin' || role === 'ops_manager'
  if (!allowed) return { error: json({ error: 'Forbidden' }, 403) }
  const db = await createServiceClient()
  return { db, user, role: role as OrdersRole, name: (profile?.full_name as string | null) ?? user.email ?? 'Admin' }
}

/** Page guard: signed-out → /login, other roles → /admin. */
export async function requireOrdersPage(): Promise<OrdersRole> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'super_admin' && profile.role !== 'ops_manager')) redirect('/admin')
  return profile.role as OrdersRole
}

const CRON_TOKEN_TTL_MS = 10 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Cron auth: Bearer CRON_SECRET, or a fresh single-use x-cron-token for this job (pg_cron). */
export async function cronAuthorised(request: Request, job: string): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (secret && request.headers.get('authorization') === `Bearer ${secret}`) return true
  const token = request.headers.get('x-cron-token')
  if (!token || !UUID_RE.test(token)) return false
  const { data, error } = await createAdminClient()
    .from('cron_tokens')
    .delete()
    .eq('token', token)
    .eq('job', job)
    .gte('created_at', new Date(Date.now() - CRON_TOKEN_TTL_MS).toISOString())
    .select('token')
  if (error) {
    console.error(`[cron ${job}] token check failed:`, error.message)
    return false
  }
  return (data?.length ?? 0) > 0
}
