import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { dbError, json, readBody } from '@/lib/cm/admin-http'

const Body = z.object({ reason: z.string().trim().min(3).max(300) })

/** Void a wrongly recorded write-off: the pairs go back into the zone they came from (one transaction, logged). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth
  const { id } = await params
  const body = await readBody(request, Body)
  if ('error' in body) return body.error

  const { data, error } = await db.rpc('cm_void_writeoff', { p_actor: user.id, p_id: id, p_reason: body.data.reason })
  if (error) return dbError(error)
  return json(data)
}
