import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { loadCurrentPartsList, loadEvent } from '@/lib/layout/server'
import { PACK_STAGES, type PackStage } from '@/lib/layout/pack'
import { recordCount, shareWritesRecent, SHARE_WRITES_PER_10_MIN } from '@/lib/layout/pack-server'
import { PartsError } from '@/lib/layout/parts-server'

// The setup team on the view-only link. No login: the token is the key (a new
// link stops old ticks). Each count is stamped with the name they typed and the time.
// They cannot confirm losses or change parts, recipes or the layout.
const Body = z.object({
  stage: z.enum(PACK_STAGES),
  part_id: z.string().min(1).max(64),
  qty: z.number().int().min(0).max(9999),
  name: z.string().trim().min(1, 'Type your name').max(40, 'Name is too long'),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!z.string().regex(/^[A-Za-z0-9_-]{20,64}$/).safeParse(token).success) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid count' }, { status: 400 })

  const svc = await createServiceClient()
  try {
    const { data: layout, error } = await svc.from('event_layouts').select('event_id, version').eq('share_token', token).maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!layout || layout.version < 1) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const eventId = String(layout.event_id)
    const event = await loadEvent(svc, eventId)
    if (!event) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    if (await shareWritesRecent(svc, eventId) >= SHARE_WRITES_PER_10_MIN) {
      return NextResponse.json({ error: 'Too many updates in a short time. Wait a minute and try again.' }, { status: 429 })
    }
    const current = await loadCurrentPartsList(svc, eventId)
    const line = current.partsList.lines.find((l) => l.part_id === parsed.data.part_id)
    if (!line) return NextResponse.json({ error: 'That part is not on this layout any more. Reload the page.' }, { status: 409 })
    await recordCount(svc, {
      eventId,
      stage: parsed.data.stage as PackStage,
      partId: parsed.data.part_id,
      qty: parsed.data.qty,
      needed: line.needed,
      version: current.version,
      via: 'share',
      actorUserId: null,
      actorName: parsed.data.name,
    })
    return NextResponse.json({ ok: true })
  } catch (e) {
    if (e instanceof PartsError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
