/** GET /api/admin/tiktok/orders/[orderId] — one TikTok Shop order with tracking, read live. Admin + ops only. */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { tiktokConfig } from '@/lib/tiktok/env'
import { tiktokErrorMessage, tiktokHttpStatus } from '@/lib/tiktok/errors'
import { orderPage } from '@/lib/tiktok/orders'
import { tiktokClientFor } from '@/lib/tiktok/server'
import { looksLikeOrderId } from '@/lib/tiktok/status'

export const maxDuration = 60

export async function GET(_request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const id = decodeURIComponent((await params).orderId).trim()
  const cfg = tiktokConfig()
  if (!looksLikeOrderId(id)) return json({ error: `No TikTok order ${id}`, action: 'retry', kind: 'not_found' }, 404)
  try {
    const order = await orderPage(tiktokClientFor(auth.db, cfg), id)
    return json({ order, sellerUrl: cfg.sellerUrl })
  } catch (e) {
    const m = tiktokErrorMessage(e)
    return json({ error: m.text, action: m.action, kind: m.kind }, tiktokHttpStatus(e))
  }
}
