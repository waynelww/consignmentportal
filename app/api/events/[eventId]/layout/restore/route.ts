import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { loadVersion, saveLayout, LayoutError } from '@/lib/layout/server'

// Restore an older version. It becomes a NEW version (history is never
// rewritten), logged as "Restored version N" plus the changes it brings back.
const Body = z.object({
  version_no: z.number().int().min(1),
  base_version: z.number().int().min(0),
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
    const version = await loadVersion(svc, eventId, body.data.version_no)
    if (!version) return NextResponse.json({ error: 'That version does not exist' }, { status: 404 })
    const result = await saveLayout(svc, {
      eventId,
      baseVersion: body.data.base_version,
      content: version.content,
      userId: auth.user.id,
      reason: body.data.reason ?? null,
      restoredFrom: body.data.version_no,
    })
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof LayoutError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
