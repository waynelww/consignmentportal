// Extra steps for the daily inventory sync. Each has its own try/catch and budget, so
// a failure or slow run never breaks the inventory sync.
import { createAdminClient } from '@/lib/supabase/admin'
import { snapshotDueEvents, importShopifyRows } from './db'

export const SNAPSHOT_BUDGET_MS = 8000
export const IMPORT_BUDGET_MS = 12000

// The route's function limit is 60s. Skip the extras when the inventory sync already used most of it.
export const MIN_LEFT_MS = 30000

export async function runHistoryExtras(routeStartedAt: number) {
  if (Date.now() - routeStartedAt > 60000 - MIN_LEFT_MS) {
    return { snapshot: { skipped: 'no time left in this run' }, shopify_import: { skipped: 'no time left in this run' } }
  }
  const svc = createAdminClient()
  const out: { snapshot: unknown; shopify_import: unknown } = { snapshot: null, shopify_import: null }
  try {
    const s = await snapshotDueEvents(svc, SNAPSHOT_BUDGET_MS)
    out.snapshot = { due: s.due, done: s.done, errors: s.outcomes.filter((o) => o.status === 'error') }
  } catch (e) {
    console.error('[event-history] snapshot step failed:', (e as Error).message)
    out.snapshot = { error: (e as Error).message }
  }
  try {
    const i = await importShopifyRows(svc, IMPORT_BUDGET_MS)
    out.shopify_import = { pending: i.pending, outcomes: i.outcomes }
  } catch (e) {
    console.error('[event-history] shopify import step failed:', (e as Error).message)
    out.shopify_import = { error: (e as Error).message }
  }
  return out
}
