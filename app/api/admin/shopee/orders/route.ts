/**
 * GET /api/admin/shopee/orders?tab=&step=&anchor=&cursor=  — one page of Shopee orders, read live.
 * GET /api/admin/shopee/orders?sn=<order SN>               — that one order as a row (search box).
 * Admin + ops only. Nothing is stored.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { shopeeErrorMessage, shopeeHttpStatus } from '@/lib/shopee/errors'
import { findOrder, listOrders } from '@/lib/shopee/orders'
import { shopeeClientFor } from '@/lib/shopee/server'
import { shopeeConfig } from '@/lib/shopee/env'
import { clampStep, isTab, looksLikeOrderSn } from '@/lib/shopee/status'

export const maxDuration = 60

export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const sp = new URL(request.url).searchParams
  const cfg = shopeeConfig()
  try {
    const client = shopeeClientFor(auth.db, cfg)
    const sn = sp.get('sn')
    if (sn != null) {
      if (!looksLikeOrderSn(sn)) return json({ error: 'That is not a Shopee order number.', action: 'retry', kind: 'not_found' }, 400)
      const row = await findOrder(client, sn)
      return json({ rows: [row], nextCursor: null, window: null, env: cfg.env, sellerUrl: cfg.sellerUrl })
    }
    const tab = sp.get('tab')
    const nowS = Math.floor(Date.now() / 1000)
    const anchorRaw = Number(sp.get('anchor'))
    const anchor = Number.isFinite(anchorRaw) && anchorRaw > nowS - 86_400 && anchorRaw <= nowS + 60 ? Math.floor(anchorRaw) : nowS
    const res = await listOrders(client, { tab: isTab(tab) ? tab : 'all', step: clampStep(sp.get('step')), anchor, cursor: sp.get('cursor') })
    return json({ ...res, env: cfg.env, sellerUrl: cfg.sellerUrl })
  } catch (e) {
    const m = shopeeErrorMessage(e)
    return json({ error: m.text, action: m.action, kind: m.kind, env: cfg.env }, shopeeHttpStatus(e))
  }
}
