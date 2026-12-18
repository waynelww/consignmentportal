/**
 * POST /api/admin/orders/[orderName]/check-in  — marks the after-delivery check-in as done
 * (stage → done). No message is sent to the customer from here.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { normaliseOrderName } from '@/lib/orders/status'
import { recomputeOrders } from '@/lib/orders/sync'
import { loadTargets } from '@/lib/orders/targets'

export async function POST(_request: Request, { params }: { params: Promise<{ orderName: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const name = normaliseOrderName(decodeURIComponent((await params).orderName))
  if (!name) return json({ error: 'Order not found' }, 404)
  const { data: o } = await auth.db.from('order_tracking').select('id, delivered_at, checked_in_at').eq('order_name', name).maybeSingle()
  if (!o) return json({ error: 'Order not found' }, 404)
  if (!o.delivered_at) return json({ error: 'Not delivered yet' }, 409)
  if (o.checked_in_at) return json({ ok: true, already: true })
  const now = new Date()
  await auth.db.from('order_tracking').update({ checked_in_at: now.toISOString(), updated_at: now.toISOString() }).eq('id', o.id)
  const t = await loadTargets(auth.db)
  await recomputeOrders(auth.db, now, t, { orders: 0, stageChanges: 0, casesOpened: 0, casesAutoResolved: 0, alerts: 0 }, [o.id])
  return json({ ok: true })
}
