import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, dbError, json, readBody } from '@/lib/cm/admin-http'
import { CM_PIN_PATTERN, generateCmPin, setCmPin } from '@/lib/cm/session'

const PinSchema = z.object({
  staff_id: z.uuid(),
  pin: z.string().regex(CM_PIN_PATTERN, 'PIN must be 4 digits').optional(),
})

/**
 * Sets a PT's PIN. Omit pin to generate one. The PIN is returned ONCE, in this
 * response only; it is stored as a hash and cannot be shown again.
 */
export async function PUT(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, PinSchema)
  if ('error' in body) return body.error
  const { staff_id } = body.data

  const staff = await db.from('cm_staff').select('id').eq('id', staff_id).maybeSingle()
  if (staff.error) return dbError(staff.error)
  if (!staff.data) return apiError('PT not found', 404)

  const pin = body.data.pin ?? generateCmPin()
  try {
    await setCmPin(db, staff_id, pin)
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
  return json({ pin })
}
