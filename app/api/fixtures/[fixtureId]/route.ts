import { NextResponse, type NextRequest } from 'next/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { FixtureInputSchema, fixtureRow } from '@/lib/layout/fixture-input'
import { z } from 'zod'

// Edit a fixture. Fixtures are switched off (active = false), not deleted,
// so layouts that use them keep working.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ fixtureId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { fixtureId } = await params
  if (!z.string().uuid().safeParse(fixtureId).success) return NextResponse.json({ error: 'Bad fixture id' }, { status: 400 })

  const body = await request.json().catch(() => null)
  const parsed = FixtureInputSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid fixture' }, { status: 400 })

  const photo = body && typeof body.photo_url === 'string' && /^https:\/\//.test(body.photo_url) ? body.photo_url : undefined
  const svc = await createServiceClient()
  const { error } = await svc.from('layout_fixtures')
    .update({ ...fixtureRow(parsed.data), ...(photo ? { photo_url: photo } : {}), updated_by: auth.user.id, updated_at: new Date().toISOString() })
    .eq('id', fixtureId)
  if (error) return NextResponse.json({ error: `Could not save the fixture: ${error.message}` }, { status: 500 })
  return NextResponse.json({ ok: true })
}
