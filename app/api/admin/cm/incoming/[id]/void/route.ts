import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { dbError, json, readBody } from '@/lib/cm/admin-http'

const Body = z.object({ reason: z.string().trim().min(3).max(300) })

/**
 * Void a wrongly counted restock (admin only, reason required). Refused unless BACK still
 * holds every line; then each line comes off BACK and the CM total, logged CM -> NULL
 * 'CM restock count void: <reason>' (one transaction). Office and event stock are untouched.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, user, kiosk } = auth
  const { id } = await params
  const body = await readBody(request, Body)
  if ('error' in body) return body.error

  const { data, error } = await db.rpc('cm_void_incoming', { p_kiosk: kiosk.id, p_actor: user.id, p_id: id, p_reason: body.data.reason })
  if (error) return dbError(error, kiosk.name)
  return json(data)
}
