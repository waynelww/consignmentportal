/**
 * GET /api/admin/tiktok/orders?tab=&step=&anchor=&cursor=  — one page of TikTok Shop orders, read live.
 * GET /api/admin/tiktok/orders?id=<order id>               — that one order as a row (search box).
 * Admin + ops only. Nothing is stored.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { tiktokConfig } from '@/lib/tiktok/env'
import { tiktokErrorMessage, tiktokHttpStatus } from '@/lib/tiktok/errors'
import { findOrder, listOrders } from '@/lib/tiktok/orders'
import { tiktokClientFor } from '@/lib/tiktok/server'
import { clampStep, isTab, looksLikeOrderId } from '@/lib/tiktok/status'

export const maxDuration = 60

export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const sp = new URL(request.url).searchParams
  const cfg = tiktokConfig()
  try {
    const client = tiktokClientFor(auth.db, cfg)
    const id = sp.get('id')
    if (id != null) {
      if (!looksLikeOrderId(id)) return json({ error: 'That is not a TikTok order id.', action: 'retry', kind: 'not_found' }, 400)
      const row = await findOrder(client, id)
      return json({ rows: [row], nextCursor: null, window: null, sellerUrl: cfg.sellerUrl })
    }
    const tab = sp.get('tab')
    const nowS = Math.floor(Date.now() / 1000)
    const anchorRaw = Number(sp.get('anchor'))
    const anchor = Number.isFinite(anchorRaw) && anchorRaw > nowS - 86_400 && anchorRaw <= nowS + 60 ? Math.floor(anchorRaw) : nowS
    const res = await listOrders(client, { tab: isTab(tab) ? tab : 'all', step: clampStep(sp.get('step')), anchor, cursor: sp.get('cursor') })
    return json({ ...res, sellerUrl: cfg.sellerUrl })
  } catch (e) {
    const m = tiktokErrorMessage(e)
    return json({ error: m.text, action: m.action, kind: m.kind }, tiktokHttpStatus(e))
  }
}
