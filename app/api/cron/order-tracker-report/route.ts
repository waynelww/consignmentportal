/**
 * POST/GET /api/cron/order-tracker-report?kind=daily|weekly — team emails (9am MYT).
 * daily: open cases grouped by type (job xcms-order-tracker-daily, token job 'order-tracker-daily').
 * weekly (Mondays): last week's numbers (job xcms-order-tracker-weekly, token job 'order-tracker-weekly').
 * Sent only to the order_tracker_emails list. Never to customers.
 */
import { cronAuthorised } from '@/lib/orders/admin'
import { runReport } from '@/lib/orders/reports'

export const maxDuration = 60

async function run(request: Request) {
  const kind = new URL(request.url).searchParams.get('kind')
  if (kind !== 'daily' && kind !== 'weekly') return Response.json({ error: 'kind must be daily or weekly' }, { status: 400 })
  if (!(await cronAuthorised(request, `order-tracker-${kind}`))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const r = await runReport(kind)
  console.log(`[cron order-tracker-report] ${kind} · ok=${r.ok} · sent to ${r.sentTo}${r.error ? ` · ${r.error}` : ''}`)
  return Response.json(r)
}

export const GET = run
export const POST = run
