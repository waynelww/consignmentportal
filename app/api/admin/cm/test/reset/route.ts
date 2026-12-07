import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, dbError, json, readBody } from '@/lib/cm/admin-http'

const ResetSchema = z.object({ confirm: z.literal('RESET TEST DATA') })

/**
 * Wipes all test activity (test shifts, sales, refills, counts, flags) and re-copies the real
 * stock zones into the test sandbox. Real rows are never touched. The body must repeat the
 * confirm phrase exactly, so a stray POST cannot reset anything.
 */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, ResetSchema)
  if ('error' in body) return apiError('Type RESET TEST DATA to confirm', 400)

  const { data, error } = await db.rpc('cm_test_reset')
  if (error) return dbError(error)
  return json(data)
}
