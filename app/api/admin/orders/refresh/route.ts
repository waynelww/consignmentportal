/** POST /api/admin/orders/refresh — "Refresh now": one tracker run (same as the 30-minute job). */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { runOrderTracker } from '@/lib/orders/sync'

export const maxDuration = 60

export async function POST() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const s = await runOrderTracker('refresh', { db: auth.db })
  if (s.skipped) return json({ ok: false, error: 'A refresh is already running. Try again in a minute.' }, 409)
  return json({ ok: !s.shopify.error && !s.recompute.error, summary: { shopify: s.shopify, flexship: s.flexship, recompute: s.recompute } })
}
