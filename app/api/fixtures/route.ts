import { NextResponse, type NextRequest } from 'next/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { FixtureInputSchema, fixtureRow } from '@/lib/layout/fixture-input'
import { loadFixtures } from '@/lib/layout/server'

// Fixture library: any admin or ops manager can read, add and edit.
export async function GET() {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const svc = await createServiceClient()
  try {
    return NextResponse.json({ fixtures: await loadFixtures(svc) })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const parsed = FixtureInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid fixture' }, { status: 400 })

  const svc = await createServiceClient()
  const { data, error } = await svc.from('layout_fixtures')
    .insert({ ...fixtureRow(parsed.data), created_by: auth.user.id, updated_by: auth.user.id })
    .select('id')
    .single()
  if (error) return NextResponse.json({ error: `Could not save the fixture: ${error.message}` }, { status: 500 })
  return NextResponse.json({ id: data.id }, { status: 201 })
}
