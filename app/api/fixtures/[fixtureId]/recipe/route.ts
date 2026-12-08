import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { RecipeInputSchema } from '@/lib/layout/recipes'
import { setRecipe, PartsError } from '@/lib/layout/parts-server'

// Replaces a fixture's recipe. Checked against the library: one stand (2 per rack),
// at most one pegboard panel, no duplicates.
export async function PUT(request: NextRequest, { params }: { params: Promise<{ fixtureId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { fixtureId } = await params
  if (!z.string().uuid().safeParse(fixtureId).success) return NextResponse.json({ error: 'Bad fixture id' }, { status: 400 })
  const parsed = RecipeInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid recipe' }, { status: 400 })
  const svc = await createServiceClient()
  const { data: fixture, error: fErr } = await svc.from('layout_fixtures').select('id').eq('id', fixtureId).maybeSingle()
  if (fErr) return NextResponse.json({ error: fErr.message }, { status: 500 })
  if (!fixture) return NextResponse.json({ error: 'Fixture not found' }, { status: 404 })
  try {
    await setRecipe(svc, fixtureId, parsed.data.lines.map((l) => ({ part_id: l.part_id, qty: l.qty, role: l.role })))
    await svc.from('layout_fixtures').update({ updated_by: auth.user.id, updated_at: new Date().toISOString() }).eq('id', fixtureId)
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
