import { NextResponse, type NextRequest } from 'next/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { PartInputSchema } from '@/lib/layout/parts'
import { createPart, loadAdjustments, loadHookPairs, loadParts, PartsError } from '@/lib/layout/parts-server'

// Parts library (display equipment). Admins and ops managers.
export async function GET() {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const svc = await createServiceClient()
  try {
    const [parts, adjustments, hookPairs] = await Promise.all([loadParts(svc), loadAdjustments(svc), loadHookPairs(svc)])
    return NextResponse.json({ parts, adjustments, hook_pairs: hookPairs })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const parsed = PartInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid part' }, { status: 400 })
  const svc = await createServiceClient()
  try {
    const part = await createPart(svc, parsed.data, auth.user.id)
    return NextResponse.json({ part }, { status: 201 })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
