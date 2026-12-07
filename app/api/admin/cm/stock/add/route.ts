import { type NextRequest } from 'next/server'
import { requireCmAdmin } from '@/lib/cm/auth'
import { readBody } from '@/lib/cm/admin-http'
import { CmItemsSchema, moveCmStock } from '@/lib/cm/stock-move'

/** Adds pairs to the Central Market location (lands in BACK). Office is never touched. */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth

  const body = await readBody(request, CmItemsSchema)
  if ('error' in body) return body.error
  return moveCmStock(db, user.id, 'add', body.data.items)
}
