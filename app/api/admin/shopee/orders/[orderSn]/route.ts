/** GET /api/admin/shopee/orders/[orderSn] — one Shopee order with tracking, read live. Admin + ops only. */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { shopeeConfig } from '@/lib/shopee/env'
import { shopeeErrorMessage, shopeeHttpStatus } from '@/lib/shopee/errors'
import { orderPage } from '@/lib/shopee/orders'
import { shopeeClientFor } from '@/lib/shopee/server'
import { looksLikeOrderSn } from '@/lib/shopee/status'

export const maxDuration = 60

export async function GET(_request: Request, { params }: { params: Promise<{ orderSn: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const sn = decodeURIComponent((await params).orderSn).trim().toUpperCase()
  const cfg = shopeeConfig()
  if (!looksLikeOrderSn(sn)) return json({ error: `No Shopee order ${sn}`, action: 'retry', kind: 'not_found', env: cfg.env }, 404)
  try {
    const order = await orderPage(shopeeClientFor(auth.db, cfg), sn)
    return json({ order, env: cfg.env, sellerUrl: cfg.sellerUrl })
  } catch (e) {
    const m = shopeeErrorMessage(e)
    return json({ error: m.text, action: m.action, kind: m.kind, env: cfg.env }, shopeeHttpStatus(e))
  }
}
