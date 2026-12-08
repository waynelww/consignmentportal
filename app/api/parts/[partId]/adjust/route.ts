import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { PartAdjustSchema } from '@/lib/layout/parts'
import { adjustPart, PartsError } from '@/lib/layout/parts-server'

// Adds or takes away owned quantity, with a reason. Logged (who, when, +/−, reason).
export async function POST(request: NextRequest, { params }: { params: Promise<{ partId: string }> }) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { partId } = await params
  if (!z.string().uuid().safeParse(partId).success) return NextResponse.json({ error: 'Bad part id' }, { status: 400 })
  const parsed = PartAdjustSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid change' }, { status: 400 })
  const svc = await createServiceClient()
  try {
    const owned = await adjustPart(svc, { partId, delta: parsed.data.delta, reason: parsed.data.reason, userId: auth.user.id })
    return NextResponse.json({ owned })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
