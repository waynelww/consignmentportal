import { json, requireOrdersAdmin } from '@/lib/orders/admin'

/** GET /api/cs/skipped — emails the gate did not import (no body is kept), newest first. */
export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { data, error, count } = await auth.db.from('cs_skipped')
    .select('id, gmail_thread_id, from_email, from_name, subject, received_at, reason, ai_note, created_at', { count: 'exact' })
    .order('created_at', { ascending: false }).limit(200)
  if (error) return json({ error: error.message }, 500)
  return json({ rows: data ?? [], total: count ?? 0 })
}
