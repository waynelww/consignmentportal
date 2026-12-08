import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { setEventSize, EventSizeError } from '@/lib/layout/event-size-server'

// Event size (Small / Medium / Big). Saves straight away; the change is logged
// in event_size_changes by event_set_size.
const Body = z.object({ size: z.enum(['small', 'medium', 'big']) })

export async function PUT(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Choose Small, Medium or Big.' }, { status: 400 })
  const svc = await createServiceClient()
  try {
    const result = await setEventSize(svc, { eventId, size: parsed.data.size, userId: auth.user.id })
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof EventSizeError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
