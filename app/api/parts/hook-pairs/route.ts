import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { saveHookPairs, PartsError } from '@/lib/layout/parts-server'

// Pairs per hook (medium crew/half, medium ankle, short). Stored in public.settings.
const Body = z.object({
  medium_crew_half: z.number().int().min(1).max(50),
  medium_ankle: z.number().int().min(1).max(50),
  short: z.number().int().min(1).max(50),
})

export async function PUT(request: NextRequest) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Each number must be a whole number from 1 to 50' }, { status: 400 })
  const svc = await createServiceClient()
  try {
    await saveHookPairs(svc, parsed.data)
    return NextResponse.json({ ok: true, hook_pairs: parsed.data })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
