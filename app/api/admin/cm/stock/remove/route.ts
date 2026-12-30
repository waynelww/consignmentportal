import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { readBody } from '@/lib/cm/admin-http'
import { CmRemoveSchema, moveCmStock } from '@/lib/cm/stock-move'

/** Removes pairs from BACK of the Central Market location, out of the system. Office is never touched. */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, user, kiosk } = auth

  const body = await readBody(request, CmRemoveSchema)
  if ('error' in body) return body.error
  return moveCmStock(db, kiosk, user.id, 'remove', body.data.items, body.data.reason)
}
