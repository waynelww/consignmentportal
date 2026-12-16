import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, dbError, json, readBody } from '@/lib/cm/admin-http'
import { CM_PHOTO_BUCKET } from '@/lib/cm/writeoffs'
import { removePhotos } from '@/lib/photos/server'

const ResetSchema = z.object({ confirm: z.literal('RESET TEST DATA') })

/**
 * Wipes all test activity (test shifts, sales, refills, counts, flags, write-offs, online exchanges,
 * restock counts and parked sync items, with their photos) and re-copies the real stock zones into the test sandbox. Real
 * rows are never touched. The body must repeat the confirm phrase exactly, so a stray POST
 * cannot reset anything.
 */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, ResetSchema)
  if ('error' in body) return apiError('Type RESET TEST DATA to confirm', 400)

  // Test photo paths, read before the rows go. A missing table (migration not applied) = none.
  const [w, x, inc, parked] = await Promise.all([
    db.from('cm_writeoffs').select('photo_path').eq('is_test', true),
    db.from('cm_exchanges').select('photo_path').eq('is_test', true),
    db.from('cm_incoming').select('photo_path').eq('mode', 'test').not('photo_path', 'is', null),
    db.from('cm_parked_items').select('photo_path:payload->>photo_path').eq('is_test', true),
  ])
  // Only test-scoped paths (test/…) are ever removed here.
  const paths = [...(w.data ?? []), ...(x.data ?? []), ...(inc.data ?? []), ...(parked.data ?? [])]
    .map((r) => (r as { photo_path: unknown }).photo_path)
    .filter((p): p is string => typeof p === 'string' && p.startsWith('test/'))

  const { data, error } = await db.rpc('cm_test_reset')
  if (error) return dbError(error)
  await removePhotos(db, CM_PHOTO_BUCKET, paths)
  return json({ ...(data as Record<string, unknown>), photos_removed: paths.length })
}
