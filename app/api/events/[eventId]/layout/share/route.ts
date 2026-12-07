import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { DEFAULT_LAYOUT_CONTENT } from '@/lib/layout/types'
import { newShareToken } from '@/lib/layout/server'

// View-only link. "create" makes one if none exists; "regenerate" replaces
// it, so the old link stops working at once.
const Body = z.object({ action: z.enum(['create', 'regenerate']) })

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })
  const body = Body.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Bad request' }, { status: 400 })

  const svc = await createServiceClient()
  const { data: row, error: readErr } = await svc.from('event_layouts').select('share_token').eq('event_id', eventId).maybeSingle()
  if (readErr) return NextResponse.json({ error: readErr.message }, { status: 500 })
  if (body.data.action === 'create' && row?.share_token) {
    return NextResponse.json({ token: row.share_token })
  }

  const token = newShareToken()
  const now = new Date().toISOString()
  // An existing layout only gets the new token: its content and version are never touched.
  if (row) {
    const { error: updErr } = await svc.from('event_layouts')
      .update({ share_token: token, share_token_at: now })
      .eq('event_id', eventId)
    if (updErr) return NextResponse.json({ error: `Could not make the link: ${updErr.message}` }, { status: 500 })
    return NextResponse.json({ token })
  }
  // No layout saved yet: a version-0 row carries the link until the first save.
  const { error } = await svc.from('event_layouts').insert({
    event_id: eventId,
    content: DEFAULT_LAYOUT_CONTENT,
    version: 0,
    share_token: token,
    share_token_at: now,
    updated_by: auth.user.id,
  })
  if (error) return NextResponse.json({ error: `Could not make the link: ${error.message}` }, { status: 500 })
  return NextResponse.json({ token })
}
