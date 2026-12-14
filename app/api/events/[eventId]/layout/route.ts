import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { buildAdminView, loadEvent, saveLayout, LayoutError } from '@/lib/layout/server'
import { parseLayoutContent } from '@/lib/layout/validate'

type Ctx = { params: Promise<{ eventId: string }> }

// Full layout page data for one event (admins and ops managers).
export async function GET(_request: NextRequest, { params }: Ctx) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })

  const svc = await createServiceClient()
  try {
    const event = await loadEvent(svc, eventId)
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    return NextResponse.json(await buildAdminView(svc, event))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

// Save the layout. base_version is the version the editor opened; a newer
// save by someone else is refused (409) so nothing is lost silently.
const SaveBody = z.object({
  base_version: z.number().int().min(0),
  content: z.unknown(),
  reason: z.string().max(300).nullable().optional(),
  // Racks the editor filled automatically in this draft (Auto colours). They may change without turning Manual.
  auto_rack_ids: z.array(z.string().min(1).max(64)).max(500).optional(),
})

export async function PUT(request: NextRequest, { params }: Ctx) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })

  const body = SaveBody.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const content = parseLayoutContent(body.data.content)
  if (!content.ok) return NextResponse.json({ error: content.error }, { status: 400 })

  const svc = await createServiceClient()
  try {
    const result = await saveLayout(svc, {
      eventId,
      baseVersion: body.data.base_version,
      content: content.content,
      userId: auth.user.id,
      reason: body.data.reason ?? null,
      autoRackIds: new Set(body.data.auto_rack_ids ?? []),
    })
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof LayoutError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
