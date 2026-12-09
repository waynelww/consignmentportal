import { requireCrmAdmin, json } from '@/lib/crm/admin'

export const dynamic = 'force-dynamic'

// PATCH /api/admin/crm/flags/[id] — mark a flag resolved (it stays in the database for the record).
export async function PATCH(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Bad id' }, 400)
  const { error } = await auth.db.from('crm_flags').update({ resolved_at: new Date().toISOString() }).eq('id', id).is('resolved_at', null)
  if (error) return json({ error: error.message }, 400)
  return json({ ok: true })
}
