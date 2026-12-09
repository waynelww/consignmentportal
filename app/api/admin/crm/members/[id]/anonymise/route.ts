import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { anonymiseMember } from '@/lib/crm/anonymise'

export const dynamic = 'force-dynamic'

// POST /api/admin/crm/members/[id]/anonymise — irreversible. Personal fields are removed; counts and voucher state stay.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Bad id' }, 400)
  try {
    const done = await anonymiseMember(auth.db, id, auth.user.id)
    if (!done) return json({ error: 'Member not found or already anonymised.' }, 409)
    return json({ ok: true })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not anonymise' }, 500)
  }
}
