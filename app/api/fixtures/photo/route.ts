import { NextResponse, type NextRequest } from 'next/server'
import { randomBytes } from 'node:crypto'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'

// Fixture photo: JPG, PNG or WEBP up to 4 MB. Stored in the public bucket
// 'layout-fixture-photos' under a random name (the share page shows it).
// The browser sends the picture resized where it can; the limit keeps the
// request under Vercel's body limit.
const MAX_BYTES = 4 * 1024 * 1024
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export async function POST(request: NextRequest) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error

  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a photo first' }, { status: 400 })
  const ext = TYPES[file.type]
  if (!ext) return NextResponse.json({ error: 'Photo must be a JPG, PNG or WEBP' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Photo is over 4 MB. Use a smaller photo.' }, { status: 400 })

  const path = `${randomBytes(16).toString('hex')}.${ext}`
  const svc = await createServiceClient()
  const bytes = Buffer.from(await file.arrayBuffer())
  const { error } = await svc.storage.from('layout-fixture-photos').upload(path, bytes, { contentType: file.type, upsert: false })
  if (error) return NextResponse.json({ error: `Could not upload the photo: ${error.message}` }, { status: 500 })
  const { data } = svc.storage.from('layout-fixture-photos').getPublicUrl(path)
  return NextResponse.json({ url: data.publicUrl })
}
