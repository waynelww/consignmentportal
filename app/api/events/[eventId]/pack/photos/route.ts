import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { isPhotoStage, PHOTO_MAX_BYTES } from '@/lib/layout/pack-photos'
import { addPackPhoto, listPackPhotos } from '@/lib/layout/pack-photos-server'

type Ctx = { params: Promise<{ eventId: string }> }

// Admin / ops: the event's packing photos (signed URLs) and an upload.
export async function GET(_request: NextRequest, { params }: Ctx) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })
  try {
    return NextResponse.json(await listPackPhotos(await createServiceClient(), eventId))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })
  const form = await request.formData().catch(() => null)
  const stage = form?.get('stage')
  const file = form?.get('file')
  if (!isPhotoStage(stage)) return NextResponse.json({ error: 'Stage must be out or back' }, { status: 400 })
  if (!(file instanceof File)) return NextResponse.json({ error: 'No photo received' }, { status: 400 })
  if (file.size > PHOTO_MAX_BYTES) return NextResponse.json({ error: 'Photo is over 5 MB. It should be compressed first.' }, { status: 413 })
  const bytes = new Uint8Array(await file.arrayBuffer())
  try {
    const r = await addPackPhoto(await createServiceClient(), { eventId, stage, bytes, uploadedBy: auth.user.id, via: 'admin' })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    return NextResponse.json({ ok: true, id: r.id })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
