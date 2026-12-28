/**
 * GET /api/admin/orders/tracked?channel=tiktok|shopee&id=<order id / SN> — is this TikTok / Shopee
 * order in the order tracker, and at what status? For the small "Tracker: <status> · open in
 * Orders" link on /admin/tiktok and /admin/shopee order pages. Admin + ops only; read only;
 * returns the order name and status only (no customer details).
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { computeStage } from '@/lib/orders/stages'
import { loadTargets } from '@/lib/orders/targets'
import { STAGE_LABELS, type OrderRow } from '@/lib/orders/types'

export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const sp = new URL(request.url).searchParams
  const channel = sp.get('channel') ?? ''
  const id = (sp.get('id') ?? '').trim()
  if ((channel !== 'tiktok' && channel !== 'shopee') || !/^[A-Za-z0-9]{1,40}$/.test(id)) return json({ error: 'Bad request' }, 400)
  const { data } = await auth.db.from('order_tracking').select('*').eq('channel', channel)
    .in('marketplace_order_id', [...new Set([id, id.toUpperCase()])]).limit(1)
  const o = ((data ?? []) as OrderRow[])[0]
  if (!o) return json({ tracked: false })
  const stage = computeStage(o, new Date(), await loadTargets(auth.db))
  return json({ tracked: true, order_name: o.order_name, stage, stage_label: STAGE_LABELS[stage] })
}
