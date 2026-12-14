import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess } from '@/lib/events/target-api'
import { parseEdit } from '@/lib/event-history/edit'
import { createServiceClient } from '@/lib/supabase/server'

const Body = z.object({
  field: z.string().min(1).max(40),
  value: z.unknown(),
  reason: z.string().trim().min(3, 'Give a short reason for the change').max(300),
})

// Edits one history row. Every change is logged with its reason. Figure edits are for sheet rows only.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireEventsAccess()
  if ('error' in access) return access.error
  const { user } = access
  const { id } = await params
  const body = Body.safeParse(await request.json().catch(() => null))
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? 'Invalid request' }, { status: 400 })

  const svc = await createServiceClient()
  const { data: row, error: rErr } = await svc.from('event_history').select('*').eq('id', id).maybeSingle()
  if (rErr) return Response.json({ error: rErr.message }, { status: 500 })
  if (!row) return Response.json({ error: 'Not found' }, { status: 404 })

  const parsed = parseEdit(row.source, body.data.field, body.data.value)
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })

  const changes: Record<string, unknown> = { [parsed.column]: parsed.value, ...(parsed.extra ?? {}) }
  const { error: uErr } = await svc.from('event_history').update(changes).eq('id', id)
  if (uErr) return Response.json({ error: uErr.message }, { status: 500 })

  const logs = Object.keys(changes).map((field) => ({
    history_id: id,
    field,
    old_value: row[field] == null ? null : String(row[field]),
    new_value: changes[field] == null ? null : String(changes[field]),
    reason: body.data.reason,
    changed_by: user.email ?? user.id,
  }))
  await svc.from('event_history_log').insert(logs)

  if (parsed.column === 'category' && row.event_id) {
    await svc.from('events').update({ category: parsed.value }).eq('id', row.event_id)
  }
  return Response.json({ ok: true })
}
