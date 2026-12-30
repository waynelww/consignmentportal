import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { dbError, json, readBody } from '@/lib/cm/admin-http'

const Body = z.object({
  action: z.enum(['apply', 'discard']),
  note: z.string().trim().max(500).nullable().optional(),
})

/**
 * Resolve one parked sync item (cm_resolve_parked, one transaction, all or nothing).
 * apply: re-run it on the shift open now in the same mode (never for a sale or an
 * end-of-shift count). discard: a note of at least 3 letters is required.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, user, kiosk } = auth
  const { id } = await params
  const body = await readBody(request, Body)
  if ('error' in body) return body.error

  const { data, error } = await db.rpc('cm_resolve_parked', { p_kiosk: kiosk.id,
    p_actor: user.id, p_id: id, p_action: body.data.action, p_note: body.data.note ?? null,
  })
  if (error) return dbError(error, kiosk.name)
  return json(data)
}
