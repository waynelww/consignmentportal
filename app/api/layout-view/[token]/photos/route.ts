import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { isPhotoStage, PHOTO_MAX_BYTES } from '@/lib/layout/pack-photos'
import { addPackPhoto, listPackPhotos } from '@/lib/layout/pack-photos-server'

// The setup team on the view-only link: the token is the key, no login.
// They can see and add photos (up to 10 per stage). They cannot delete.
const TOKEN = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/)

async function eventForToken(token: string) {
  const svc = await createServiceClient()
  const { data: layout, error } = await svc.from('event_layouts').select('event_id, version').eq('share_token', token).maybeSingle()
  if (error) throw new Error(error.message)
  if (!layout || layout.version < 1) return null
  return { svc, eventId: String(layout.event_id) }
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!TOKEN.safeParse(token).success) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const found = await eventForToken(token)
    if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { photos, counts, available } = await listPackPhotos(found.svc, found.eventId)
    // The share view never shows who uploaded (only the stage, time and photo).
    return NextResponse.json({ photos: photos.map(({ id, stage, created_at, url }) => ({ id, stage, created_at, url })), counts, available })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!TOKEN.safeParse(token).success) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const form = await request.formData().catch(() => null)
  const stage = form?.get('stage')
  const file = form?.get('file')
  if (!isPhotoStage(stage)) return NextResponse.json({ error: 'Stage must be out or back' }, { status: 400 })
  if (!(file instanceof File)) return NextResponse.json({ error: 'No photo received' }, { status: 400 })
  if (file.size > PHOTO_MAX_BYTES) return NextResponse.json({ error: 'Photo is over 5 MB. It should be compressed first.' }, { status: 413 })
  try {
    const found = await eventForToken(token)
    if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const bytes = new Uint8Array(await file.arrayBuffer())
    const r = await addPackPhoto(found.svc, { eventId: found.eventId, stage, bytes, uploadedBy: null, via: 'share' })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
