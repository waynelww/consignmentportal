/**
 * GET /api/cron/event-history-import
 * Daily Vercel Cron at 04:30 MY time (20:30 UTC). Read-only Shopify import for event history:
 * as many un-synced mapped rows as fit in about 50 seconds. Same retry cap (3 tries) and same
 * rule that a seeded shopify_sales is never overwritten (lib/event-history/import.ts).
 * The same import also runs as a small fallback step in the inventory sync (lib/event-history/cron.ts).
 */
import { type NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { importShopifyRows } from '@/lib/event-history/db'

export const maxDuration = 60

// Leaves ~10 s for the last Shopify read to finish inside the 60 s function limit.
export const IMPORT_BUDGET_MS = 50000

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const started = Date.now()
  try {
    const result = await importShopifyRows(createAdminClient(), IMPORT_BUDGET_MS, 200)
    const duration_ms = Date.now() - started
    const synced = result.outcomes.filter((o) => o.status === 'synced').length
    console.log(`[cron event-history-import] pending=${result.pending} tried=${result.outcomes.length} synced=${synced} ${duration_ms}ms`)
    return Response.json({ ok: true, duration_ms, pending: result.pending, outcomes: result.outcomes })
  } catch (e) {
    console.error('[cron event-history-import]', (e as Error).message)
    return Response.json({ ok: false, error: (e as Error).message, duration_ms: Date.now() - started }, { status: 500 })
  }
}
