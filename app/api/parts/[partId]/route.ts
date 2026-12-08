import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { PartInputSchema } from '@/lib/layout/parts'
import { PartsError, updatePart } from '@/lib/layout/parts-server'

// Edit a part's name, size, photo, notes or active flag. Owned quantity is not changed here (see adjust).
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ partId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { partId } = await params
  if (!z.string().uuid().safeParse(partId).success) return NextResponse.json({ error: 'Bad part id' }, { status: 400 })
  const body = await request.json().catch(() => null)
  if (body && typeof body === 'object' && 'qty_owned' in body) {
    return NextResponse.json({ error: 'Owned quantity changes only through an adjustment with a reason.' }, { status: 400 })
  }
  const parsed = PartInputSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid part' }, { status: 400 })
  const svc = await createServiceClient()
  try {
    await updatePart(svc, partId, parsed.data, auth.user.id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
