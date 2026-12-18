/**
 * POST/GET /api/cron/order-tracker-sync — the order tracker run, every 30 minutes.
 * Called by pg_cron (job xcms-order-tracker-sync) with a single-use x-cron-token from
 * cron_tokens (job 'order-tracker-sync'), or by hand with Authorization: Bearer CRON_SECRET.
 * See supabase/migrations/20261218_order_tracker.sql and the handbook "Order tracker".
 */
import { cronAuthorised } from '@/lib/orders/admin'
import { runOrderTracker } from '@/lib/orders/sync'

export const maxDuration = 60

async function run(request: Request) {
  if (!(await cronAuthorised(request, 'order-tracker-sync'))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const start = Date.now()
  const s = await runOrderTracker('sync')
  const duration_ms = Date.now() - start
  console.log(`[cron order-tracker-sync] ${s.skipped ?? 'ok'} · shopify tracked=${s.shopify.tracked} · flexship read=${s.flexship.ordersRead}${s.flexship.outOfTime ? `/${s.flexship.due ?? '?'} (out of time)` : ''}${s.flexship.retries ? ` retries=${s.flexship.retries}` : ''}${s.flexship.trackingFailed ? ` trackingFailed=${s.flexship.trackingFailed}` : ''}${s.flexship.signInMs !== undefined ? ` signIn=${s.flexship.signInMs}ms` : ''}${s.flexship.slowest ? ` slowest=${s.flexship.slowest.route}:${s.flexship.slowest.ms}ms` : ''}${s.flexship.timeouts ? ` timeouts=${s.flexship.timeouts}` : ''}${s.flexship.error ? ` (error: ${s.flexship.error})` : ''} · cases +${s.recompute.casesOpened}/-${s.recompute.casesAutoResolved} · ${duration_ms}ms`)
  return Response.json({ ok: !s.shopify.error, duration_ms, skipped: s.skipped ?? null, shopify: s.shopify, flexship: s.flexship, recompute: s.recompute })
}

export const GET = run
export const POST = run
