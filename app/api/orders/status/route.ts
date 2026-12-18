/**
 * GET /api/orders/status?order=27804 | ?phone=0123456789 | ?email=a@b.c
 * The shared order status (lib/orders/status.ts) for admin and ops. Holds customer details:
 * never open this route to store owners or the public. The customer service AI will call
 * getOrderStatus() server-side, not this route.
 */
import { getOrderStatus } from '@/lib/orders/status'
import { json, requireOrdersAdmin } from '@/lib/orders/admin'

export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const sp = new URL(request.url).searchParams
  const order = sp.get('order')
  const phone = sp.get('phone')
  const email = sp.get('email')
  const query = order ? { orderName: order } : phone ? { phone } : email ? { email } : null
  if (!query) return json({ error: 'Give order, phone or email' }, 400)
  const res = await getOrderStatus(query, { db: auth.db })
  if (res.error) return json({ orders: [], error: res.error }, 400)
  return json({ orders: res.orders })
}
