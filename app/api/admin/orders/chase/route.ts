/**
 * GET /api/admin/orders/chase — the "Chase Flexship" view: open Flexship cases grouped by where
 * they are stuck (oldest first) with each order's chase history and state, and the latest
 * chase messages (drafts in test mode) with a wa.me link. Read-only. Admin + ops only.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { loadChaseView } from '@/lib/orders/chase'

export async function GET() {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  return json(await loadChaseView(auth.db, new Date()))
}
