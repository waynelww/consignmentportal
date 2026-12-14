import { type NextRequest } from 'next/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { resyncHistoryRow } from '@/lib/event-history/db'
import { createServiceClient } from '@/lib/supabase/server'

export const maxDuration = 60

// Admin per-row re-sync of the read-only Shopify import. Never writes to Shopify.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireEventsAccess()
  if ('error' in access) return access.error
  const { id } = await params
  const result = await resyncHistoryRow(await createServiceClient(), id, 45000)
  return Response.json(result, { status: result.status === 'error' ? 422 : 200 })
}
