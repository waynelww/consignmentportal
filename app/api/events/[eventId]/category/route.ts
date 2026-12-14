import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { CATEGORIES } from '@/lib/event-history/rules'
import { createServiceClient } from '@/lib/supabase/server'

const Body = z.object({ category: z.enum(CATEGORIES) })

// Sets the event category and mirrors it to its history row (if one exists).
export async function PUT(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const access = await requireEventsAccess()
  if ('error' in access) return access.error
  const { eventId } = await params
  const body = Body.safeParse(await request.json().catch(() => null))
  if (!body.success) return Response.json({ error: 'Pick a category: bazaar, mall, festival, sport or other' }, { status: 400 })
  const svc = await createServiceClient()
  const { error } = await svc.from('events').update({ category: body.data.category }).eq('id', eventId)
  if (error) return Response.json({ error: error.message }, { status: 500 })
  await svc.from('event_history').update({ category: body.data.category }).eq('event_id', eventId)
  return Response.json({ ok: true, category: body.data.category })
}
