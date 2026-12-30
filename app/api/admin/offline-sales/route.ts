/**
 * GET /api/admin/offline-sales?from=&to=&place=
 * Offline sales (tills, events, Shopify POS counters, consignment stores), counted once.
 * Admins only. Read-only. Days are MYT. Rules: lib/offline-sales/facts.ts.
 */
import { type NextRequest } from 'next/server'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, json } from '@/lib/cm/admin-http'
import { parseRange } from '@/lib/cm/range'
import { loadEventTargets, loadFacts, loadFreshness } from '@/lib/offline-sales/load'
import { previousPeriod } from '@/lib/offline-sales/periods'
import { notLinked, summarise } from '@/lib/offline-sales/summary'

export const maxDuration = 60

export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const sp = request.nextUrl.searchParams
  const range = parseRange(sp)
  if ('error' in range) return apiError(range.error, 400)
  const { from, to } = range
  try {
    const now = new Date()
    const [{ facts, events, names }, fresh] = await Promise.all([
      loadFacts(db, previousPeriod(from, to).from, to), loadFreshness(db),
    ])
    const eventTargets = await loadEventTargets(db, events)
    return json({
      ...summarise({ facts, from, to, scope: sp.get('place') ?? '', now, eventTargets }),
      ...fresh,
      updated_at: now.toISOString(),
      not_linked: notLinked(names),
    })
  } catch (e) {
    console.error('[offline-sales]', e)
    return apiError(e instanceof Error ? e.message : 'Could not load offline sales', 500)
  }
}
