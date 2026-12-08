import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { loadCurrentPartsList, loadEvent } from '@/lib/layout/server'
import { PACK_STAGES, type PackStage } from '@/lib/layout/pack'
import { recordCount } from '@/lib/layout/pack-server'
import { profileName, PartsError } from '@/lib/layout/parts-server'

type Ctx = { params: Promise<{ eventId: string }> }

// Admin / ops: record a count for one line of one stage (tick = needed, untick = 0, or a partial count).
const Body = z.object({
  stage: z.enum(PACK_STAGES),
  part_id: z.string().min(1).max(64),
  qty: z.number().int().min(0).max(9999),
})

export async function POST(request: NextRequest, { params }: Ctx) {
  const auth = await requireEventsAccess()
  if ('error' in auth) return auth.error
  const { eventId } = await params
  if (!z.string().uuid().safeParse(eventId).success) return NextResponse.json({ error: 'Bad event id' }, { status: 400 })
  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid count' }, { status: 400 })

  const svc = await createServiceClient()
  try {
    const event = await loadEvent(svc, eventId)
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    const current = await loadCurrentPartsList(svc, eventId)
    const line = current.partsList.lines.find((l) => l.part_id === parsed.data.part_id)
    if (!line) return NextResponse.json({ error: 'That part is not on this layout' }, { status: 400 })
    const name = (await profileName(svc, auth.user.id)) ?? auth.user.email ?? 'Team member'
    await recordCount(svc, {
      eventId,
      stage: parsed.data.stage as PackStage,
      partId: parsed.data.part_id,
      qty: parsed.data.qty,
      needed: line.needed,
      version: current.version,
      via: 'xcms',
      actorUserId: auth.user.id,
      actorName: name,
    })
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
