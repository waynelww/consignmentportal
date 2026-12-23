/**
 * POST/GET /api/cron/cs-poll — reads info@xocks.co every 5 minutes (customer service).
 * Called by pg_cron (job xcms-cs-poll) with a single-use x-cron-token (job 'cs-poll'), or by hand
 * with Authorization: Bearer CRON_SECRET. The only Shopify/Flexship write that can happen in this
 * run is the address change for a new change_address email, and only once a person has switched
 * that topic to Auto (send mode Auto, not paused). In testing mode nothing is written.
 * See supabase/migrations/20261225_cs_email.sql and the handbook "Customer service (email)".
 */
import { cronAuthorised } from '@/lib/orders/admin'
import { createServiceClient } from '@/lib/supabase/server'
import { realDeps } from '@/lib/cs/deps'
import { pollInbox } from '@/lib/cs/poll'

export const preferredRegion = 'sin1'
export const maxDuration = 300

async function run(request: Request) {
  if (!(await cronAuthorised(request, 'cs-poll'))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const start = Date.now()
  const db = await createServiceClient()
  const deps = await realDeps(db)
  const s = await pollInbox(deps, { budgetMs: (maxDuration - 40) * 1000 })
  // Counts only: never names, addresses, phones or email text in logs.
  console.log(`[cron cs-poll] ${s.stopped ?? 'ok'} · ${s.mode ?? '-'} · fetched=${s.fetched} imported=${s.newConversations} skipped=${s.skipped.sender}/${s.skipped.already_replied}/${s.skipped.not_cs} replies=${s.replies} drafted=${s.processed} aiErrors=${s.aiErrors} backToReady=${s.backToReady} overdue=${s.overdue} left=${s.leftForNextRun} · ${Date.now() - start}ms`)
  return Response.json(s, { status: s.ok || s.stopped ? 200 : 500 })
}

export const GET = run
export const POST = run
