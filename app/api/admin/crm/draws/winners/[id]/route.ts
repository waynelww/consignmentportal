import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { updateWinner } from '@/lib/crm/draw'

export const dynamic = 'force-dynamic'

const Body = z.object({
  contacted: z.boolean().optional(),
  contacted_note: z.string().trim().max(300).nullable().optional(),
  gift_handed: z.boolean().optional(),
  gift_note: z.string().trim().max(300).nullable().optional(),
})

// PATCH /api/admin/crm/draws/winners/[id] — "contacted" and "gift handed over" ticks with date and note.
// Gift socks are recorded here only. Nothing in products or stock is read or written.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Bad id' }, 400)
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return json({ error: 'Check the details' }, 400)
  try {
    await updateWinner(auth.db, id, auth.user.id, parsed.data)
    return json({ ok: true })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not save' }, 500)
  }
}
