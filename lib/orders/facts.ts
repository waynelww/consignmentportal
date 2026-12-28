// Per-order facts the tracker keeps on the timeline events rather than in extra columns:
// the Flexship Delivery Order ID (on the 'imported' event), the Seller SKU lines (on the
// 'insufficient_stock' event), and the courier-page-read marker.
import type { SupabaseClient } from '@supabase/supabase-js'
import { orderSkusFromLabel } from './shopify'

/** The courier-page-read marker: a courier event written when the page was read with no scans. */
export const COURIER_READ_MARKER = 'Courier page read (no scans yet)'

/** Per-order facts kept on the timeline events (no extra columns on order_tracking). */
export interface OrderFacts {
  importedAt: string | null
  deliveryOrderId: string | null
  skus: string | null
  /** The order's own SKUs ("PKOLO MEE ×1, …", on the Shopify / TikTok / Shopee 'placed' event), or null. */
  shopifySkus: string | null
  /** The courier page was read with no scans yet (the marker event). */
  courierMarker: boolean
}

export async function loadOrderFacts(db: SupabaseClient, ids: string[]): Promise<Map<string, OrderFacts>> {
  const out = new Map<string, OrderFacts>()
  const get = (id: string) => {
    let f = out.get(id)
    if (!f) { f = { ...NO_FACTS }; out.set(id, f) }
    return f
  }
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200)
    const [fx, cr, sh] = await Promise.all([
      db.from('order_tracking_events').select('order_tracking_id, kind, at, raw_label')
        .in('order_tracking_id', batch).eq('source', 'flexship').in('kind', ['imported', 'insufficient_stock']).order('at'),
      db.from('order_tracking_events').select('order_tracking_id')
        .in('order_tracking_id', batch).eq('source', 'courier').eq('raw_label', COURIER_READ_MARKER),
      db.from('order_tracking_events').select('order_tracking_id, raw_label')
        .in('order_tracking_id', batch).in('source', ['shopify', 'tiktok', 'shopee']).eq('kind', 'placed').not('raw_label', 'is', null),
    ])
    for (const e of (fx.data ?? []) as { order_tracking_id: string; kind: string; at: string; raw_label: string | null }[]) {
      const f = get(e.order_tracking_id)
      if (e.kind === 'imported') {
        f.importedAt ??= e.at
        const m = e.raw_label?.match(/Delivery Order (\S+)/)
        if (m) f.deliveryOrderId = m[1]
      } else if (e.raw_label) f.skus = e.raw_label
    }
    for (const e of (cr.data ?? []) as { order_tracking_id: string }[]) get(e.order_tracking_id).courierMarker = true
    for (const e of (sh.data ?? []) as { order_tracking_id: string; raw_label: string | null }[]) {
      const skus = orderSkusFromLabel(e.raw_label)
      if (skus) get(e.order_tracking_id).shopifySkus = skus
    }
  }
  return out
}

export const NO_FACTS: OrderFacts = { importedAt: null, deliveryOrderId: null, skus: null, shopifySkus: null, courierMarker: false }

