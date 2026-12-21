/** POST /api/admin/orders/refresh — "Refresh now": one tracker run (same as the 30-minute job). */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { runOrderTracker } from '@/lib/orders/sync'

// Runs in sin1 (Singapore, next to Flexship in Malaysia) with up to 300 s (the Hobby maximum), while
// every other route stays in syd1 next to Supabase (vercel.json). Sign-in from syd1 took 20–39 s
// on 21 Dec 2026; Flexship answers in ~0.4 s from Malaysia. budgetMs = maxDuration, so Flexship
// stops reading new orders 30 s before the limit.
export const preferredRegion = 'sin1'
export const maxDuration = 300

export async function POST() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const s = await runOrderTracker('refresh', { db: auth.db, budgetMs: maxDuration * 1000 })
  if (s.skipped) return json({ ok: false, error: 'A refresh is already running. Try again in a minute.' }, 409)
  return json({ ok: !s.shopify.error && !s.recompute.error, summary: { region: s.region, shopify: s.shopify, flexship: s.flexship, recompute: s.recompute } })
}
