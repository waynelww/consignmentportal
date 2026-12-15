// Switch an event to or from "test event" (events.is_test). Admin and ops manager.
// Switching a real event that already has sales to test needs a typed reason. Every
// switch is written to event_test_changes. Nothing here touches stock or Shopify.
import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { switchReasonError } from '@/lib/events/test-events'

const SwitchSchema = z.object({
  is_test: z.boolean(),
  reason: z.string().trim().max(500).optional().nullable(),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'super_admin' && profile.role !== 'ops_manager')) {
    return Response.json({ error: 'Forbidden' }, { status: 403 })
  }

  let body: unknown
  try { body = await request.json() } catch { return Response.json({ error: 'Invalid JSON body' }, { status: 400 }) }
  const parsed = SwitchSchema.safeParse(body)
  if (!parsed.success) return Response.json({ error: 'Validation error', details: parsed.error.flatten() }, { status: 400 })

  const svc = await createServiceClient()
  const { data: ev } = await svc.from('events').select('id, is_test').eq('id', eventId).maybeSingle()
  if (!ev) return Response.json({ error: 'Event not found' }, { status: 404 })
  if (ev.is_test === parsed.data.is_test) {
    return Response.json({ error: parsed.data.is_test ? 'This event is already a test event' : 'This event is already a real event' }, { status: 400 })
  }

  let soldCount = 0
  if (parsed.data.is_test) {
    const { count, error: cErr } = await svc
      .from('pos_sales')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId)
      .is('voided_at', null)
    if (cErr) return Response.json({ error: cErr.message }, { status: 500 })
    soldCount = count ?? 0
  }

  const reasonErr = switchReasonError({ toTest: parsed.data.is_test, soldCount, reason: parsed.data.reason })
  if (reasonErr) return Response.json({ error: reasonErr, code: 'REASON_REQUIRED', sold_count: soldCount }, { status: 400 })

  const reason = parsed.data.reason?.trim() || null
  const { error: upErr } = await svc.from('events').update({ is_test: parsed.data.is_test }).eq('id', eventId)
  if (upErr) return Response.json({ error: upErr.message }, { status: 500 })

  const { error: logErr } = await svc.from('event_test_changes').insert({
    event_id: eventId,
    action: parsed.data.is_test ? 'to_test' : 'to_real',
    reason,
    summary: { sold_count: soldCount },
    changed_by: user.id,
  })
  if (logErr) {
    // The switch is applied; say so, so the operator knows the log is missing.
    await svc.from('events').update({ is_test: ev.is_test }).eq('id', eventId)
    return Response.json({ error: `Switch not saved: the change log could not be written (${logErr.message})` }, { status: 500 })
  }

  return Response.json({ success: true, is_test: parsed.data.is_test })
}
