import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import type { CsSop } from '@/lib/cs/types'

/** GET /api/cs/sops — every SOP (the AI drafts only from these). */
export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { data, error } = await auth.db.from('cs_sops').select('*').order('sort')
  if (error) return json({ error: error.message }, 500)
  return json({ sops: data ?? [] })
}

/** POST /api/cs/sops — save one SOP (logged: which fields changed, by whom). */
export async function POST(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const b = (await request.json().catch(() => null)) as Partial<CsSop> | null
  if (!b?.key) return json({ error: 'Bad request' }, 400)
  const { data: before } = await auth.db.from('cs_sops').select('*').eq('key', b.key).maybeSingle()
  if (!before) return json({ error: 'Unknown SOP' }, 404)
  const title = String(b.title ?? '').trim()
  const steps = String(b.steps ?? '').trim()
  if (!title || !steps) return json({ error: 'Title and steps are required' }, 400)
  const patch = {
    title: title.slice(0, 120),
    when_to_use: String(b.when_to_use ?? '').trim().slice(0, 1000),
    steps: steps.slice(0, 6000),
    allowed_promises: (Array.isArray(b.allowed_promises) ? b.allowed_promises : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 20),
    needs_person: !!b.needs_person,
  }
  const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify((before as CsSop)[k]))
  if (!changed.length) return json({ ok: true, message: 'No changes' })
  const { data, error } = await auth.db.from('cs_sops').update({ ...patch, updated_by: auth.user.id, updated_at: new Date().toISOString() }).eq('key', b.key).select('*')
  if (error || !data?.length) return json({ error: error?.message ?? 'Not saved' }, 500)
  await auth.db.from('cs_events').insert({ conversation_id: null, kind: 'sop_saved', actor: auth.name, body: `${b.key}: ${changed.join(', ')} changed` })
  return json({ ok: true, sop: data[0] })
}
