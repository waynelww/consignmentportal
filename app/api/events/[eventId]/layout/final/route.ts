import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { loadEvent, setLayoutFinal, LayoutError } from '@/lib/layout/server'

// Mark the layout final (final: true) or unmark it (final: false, reason
// required). Admins and ops managers only. base_version is the version the
// page showed, so nobody marks a version they have not seen. Each mark and
// unmark is one line in the layout's change log (who, when, reason).
const Body = z.object({
  final: z.boolean(),
  base_version: z.number().int().min(1),
  reason: z.string().max(300).nullable().optional(),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })
  const body = Body.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Bad request' }, { status: 400 })

  const svc = await createServiceClient()
  try {
    const event = await loadEvent(svc, eventId)
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    const result = await setLayoutFinal(svc, {
      eventId,
      baseVersion: body.data.base_version,
      final: body.data.final,
      userId: auth.user.id,
      reason: body.data.reason ?? null,
    })
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof LayoutError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
