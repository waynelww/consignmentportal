// "Reset test data" for one test event. Super admin only. The database function
// event_reset_test_data refuses any event that is not a test event and deletes only
// that event's sales, sign-ins, write-offs, pack entries and its own stock location rows.
import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createClient, createServiceClient } from '@/lib/supabase/server'

const ResetSchema = z.object({ confirm: z.literal('RESET TEST DATA') })

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || profile.role !== 'super_admin') return Response.json({ error: 'Forbidden' }, { status: 403 })

  let body: unknown
  try { body = await request.json() } catch { return Response.json({ error: 'Invalid JSON body' }, { status: 400 }) }
  if (!ResetSchema.safeParse(body).success) return Response.json({ error: 'Type RESET TEST DATA to confirm' }, { status: 400 })

  const svc = await createServiceClient()
  const { data, error } = await svc.rpc('event_reset_test_data', { p_event_id: eventId })
  if (error) {
    if (error.message.includes('event_not_test')) return Response.json({ error: 'Only a test event can be reset' }, { status: 400 })
    if (error.message.includes('event_not_found')) return Response.json({ error: 'Event not found' }, { status: 404 })
    return Response.json({ error: error.message }, { status: 500 })
  }

  const { error: logErr } = await svc.from('event_test_changes').insert({
    event_id: eventId,
    action: 'reset',
    reason: null,
    summary: data,
    changed_by: user.id,
  })
  if (logErr) return Response.json({ error: `Reset done, but the change log could not be written (${logErr.message})`, summary: data }, { status: 500 })

  return Response.json({ success: true, summary: data })
}
