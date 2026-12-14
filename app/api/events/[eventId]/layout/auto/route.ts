import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { LayoutError } from '@/lib/layout/server'
import { parseLayoutContent } from '@/lib/layout/validate'
import { previewAuto, refreshAutoSaved } from '@/lib/layout/auto-server'

export const maxDuration = 60

type Ctx = { params: Promise<{ eventId: string }> }

// Auto colours (admins and ops managers only; part-timers never reach layouts).
//  mode "save":    refresh the saved layout; a new version only if a rack changed.
//  mode "draft":   the result for unsaved edits (content + rack_ids); nothing is saved.
const Body = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('save'), base_version: z.number().int().min(0) }),
  z.object({
    mode: z.literal('draft'),
    content: z.unknown(),
    rack_ids: z.array(z.string().min(1).max(64)).max(500).optional(),
  }),
])

export async function POST(request: NextRequest, { params }: Ctx) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })

  const body = Body.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Bad request' }, { status: 400 })

  const svc = await createServiceClient()
  try {
    if (body.data.mode === 'save') {
      return NextResponse.json(await refreshAutoSaved(svc, { eventId, userId: auth.user.id, baseVersion: body.data.base_version }))
    }
    const content = parseLayoutContent(body.data.content)
    if (!content.ok) return NextResponse.json({ error: content.error }, { status: 400 })
    return NextResponse.json(await previewAuto(svc, {
      eventId,
      content: content.content,
      only: body.data.rack_ids ? new Set(body.data.rack_ids) : null,
    }))
  } catch (e) {
    if (e instanceof LayoutError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
