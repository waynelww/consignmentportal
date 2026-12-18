/**
 * POST /api/admin/orders/cases/[caseId]  { action: 'acknowledge' | 'resolve' | 'note', note? }
 * A person acknowledges or resolves a case (with a short note), or adds a note.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { OPEN_CASE_STATUSES } from '@/lib/orders/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: Request, { params }: { params: Promise<{ caseId: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { caseId } = await params
  if (!UUID_RE.test(caseId)) return json({ error: 'Case not found' }, 404)
  const body = (await request.json().catch(() => ({}))) as { action?: string; note?: string }
  const note = String(body.note ?? '').trim().slice(0, 500)
  const action = body.action
  if (!['acknowledge', 'resolve', 'note'].includes(action ?? '')) return json({ error: 'Unknown action' }, 400)
  if ((action === 'resolve' || action === 'note') && !note) return json({ error: 'Add a short note' }, 400)

  const { data: c } = await auth.db.from('cases').select('id, status, case_no').eq('id', caseId).maybeSingle()
  if (!c) return json({ error: 'Case not found' }, 404)
  const now = new Date().toISOString()
  const who = auth.name

  if (action === 'note') {
    await auth.db.from('case_events').insert({ case_id: caseId, at: now, actor: auth.user.id, kind: 'note', body: `${who}: ${note}` })
    await auth.db.from('cases').update({ updated_at: now }).eq('id', caseId)
    return json({ ok: true })
  }
  if (!(OPEN_CASE_STATUSES as string[]).includes(c.status)) return json({ error: `Case is already ${c.status.replace('_', ' ')}` }, 409)
  if (action === 'acknowledge') {
    if (c.status === 'acknowledged') return json({ error: 'Case is already acknowledged' }, 409)
    const { error } = await auth.db.from('cases').update({ status: 'acknowledged', acknowledged_at: now, updated_at: now }).eq('id', caseId).eq('status', 'open')
    if (error) return json({ error: error.message }, 500)
    await auth.db.from('case_events').insert({ case_id: caseId, at: now, actor: auth.user.id, kind: 'status_change', body: `${who} acknowledged${note ? `: ${note}` : ''}` })
    return json({ ok: true, status: 'acknowledged' })
  }
  const { error } = await auth.db.from('cases').update({ status: 'resolved', resolved_at: now, resolved_by: auth.user.id, updated_at: now }).eq('id', caseId).in('status', OPEN_CASE_STATUSES)
  if (error) return json({ error: error.message }, 500)
  await auth.db.from('case_events').insert({ case_id: caseId, at: now, actor: auth.user.id, kind: 'status_change', body: `${who} resolved: ${note}` })
  return json({ ok: true, status: 'resolved' })
}
