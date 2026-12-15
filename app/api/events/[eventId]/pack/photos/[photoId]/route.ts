import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { deletePackPhoto } from '@/lib/layout/pack-photos-server'

// Admin / ops only. The share link has no delete. Every delete is logged (event_pack_photo_log).
const Body = z.object({ reason: z.string().trim().max(200).optional().nullable() })

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ eventId: string; photoId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId, photoId } = await params
  if (!z.string().uuid().safeParse(eventId).success || !z.string().uuid().safeParse(photoId).success) {
    return NextResponse.json({ error: 'Bad id' }, { status: 400 })
  }
  const body = Body.safeParse(await request.json().catch(() => ({})))
  const reason = body.success && body.data.reason ? body.data.reason : null
  try {
    const r = await deletePackPhoto(await createServiceClient(), { eventId, photoId, actorId: auth.user.id, reason })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
