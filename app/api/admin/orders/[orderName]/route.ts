/**
 * GET /api/admin/orders/[orderName] — one order: status (lib/orders/status.ts), timeline, all
 * cases (open and closed) with their history, and the "Message Flexship" facts when the order is
 * stuck at Flexship (ship-to read live from Shopify, read-only). Admin + ops only.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { loadFlexshipCard } from '@/lib/orders/chase'
import { getOrderStatus, resolveOrderName } from '@/lib/orders/status'
import { sellerOrderLink } from '@/lib/orders/marketplace'
import { CASE_TYPE_LABELS } from '@/lib/orders/types'
import type { CaseEventRow, CaseRow } from '@/lib/orders/types'

export async function GET(_request: Request, { params }: { params: Promise<{ orderName: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const typed = await resolveOrderName(auth.db, decodeURIComponent((await params).orderName))
  if (!typed) return json({ error: 'Order not found' }, 404)
  const res = await getOrderStatus({ orderName: typed }, { db: auth.db })
  const status = res.orders[0]
  if (!status) return json({ error: 'Order not found' }, 404)
  const name = status.order_name

  const { data: o } = await auth.db.from('order_tracking').select('id, channel, shopify_order_id, marketplace_order_id, checked_in_at, delivered_at').eq('order_name', name).maybeSingle()
  const { data: cases } = await auth.db.from('cases').select('*').eq('order_tracking_id', o!.id).order('opened_at', { ascending: false })
  const caseIds = ((cases ?? []) as CaseRow[]).map((c) => c.id)
  const { data: events } = caseIds.length
    ? await auth.db.from('case_events').select('*').in('case_id', caseIds).order('at', { ascending: true })
    : { data: [] }
  const actorIds = [...new Set(((events ?? []) as CaseEventRow[]).map((e) => e.actor).filter((a) => a !== 'system'))]
  const { data: people } = actorIds.length ? await auth.db.from('profiles').select('id, full_name').in('id', actorIds) : { data: [] }
  const nameOf = new Map(((people ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? 'Staff']))

  const flexship = await loadFlexshipCard(auth.db, name, { stage: status.stage })
  const shopifyId = o!.shopify_order_id ? String(o!.shopify_order_id).split('/').pop() : null
  const domain = process.env.SHOPIFY_STORE_DOMAIN
  const seller = sellerOrderLink(o!.channel, o!.marketplace_order_id)
  return json({
    status,
    shopify_link: shopifyId && domain ? `https://${domain}/admin/orders/${shopifyId}` : null,
    /** "Open in TikTok Seller Center" / "Open in Shopee Seller Centre" (TikTok / Shopee orders). */
    seller_link: seller,
    checked_in_at: o!.checked_in_at,
    flexship,
    cases: ((cases ?? []) as CaseRow[]).map((c) => ({
      id: c.id, case_no: c.case_no, type: c.type, type_label: CASE_TYPE_LABELS[c.type] ?? c.type, status: c.status,
      summary: c.summary, opened_at: c.opened_at, acknowledged_at: c.acknowledged_at, resolved_at: c.resolved_at,
      promised_update_at: c.promised_update_at,
      history: ((events ?? []) as CaseEventRow[]).filter((e) => e.case_id === c.id).map((e) => ({
        at: e.at, kind: e.kind, body: e.body, actor: e.actor === 'system' ? 'System' : nameOf.get(e.actor) ?? 'Staff',
      })),
    })),
  })
}
