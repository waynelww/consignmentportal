import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { posDbError } from '@/lib/pos/server'

// POST { reason } — void a wrongly recorded write-off: the pairs go back into the event's
// stock location in the same transaction (ledger "Event write-off void: …"). Active events only.
export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string; writeoffId: string }> }) {
  const ctx = await requireEventsAccess()
  if (ctx.error) return ctx.error
  const { eventId, writeoffId } = await params
  const parsed = z.object({ reason: z.string().trim().min(3, 'Give a reason (3+ letters)').max(300) }).safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? 'Invalid' }, { status: 400 })
  const db = await createServiceClient()
  const { data: row } = await db.from('pos_writeoffs').select('id').eq('id', writeoffId).eq('event_id', eventId).maybeSingle()
  if (!row) return Response.json({ error: 'Write-off not found' }, { status: 404 })
  const { data, error } = await db.rpc('pos_void_writeoff', { p_actor: ctx.user.id, p_id: writeoffId, p_reason: parsed.data.reason })
  if (error) { const e = posDbError(error.message); return Response.json({ error: e.error }, { status: e.status }) }
  return Response.json(data)
}
