// Offline sales: the database reads. READ-ONLY: only selects, on the service client, after the
// route has checked the caller is an admin. Customer names, phones and card details are never read.
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '@/lib/cm/fetch-all'
import { loadTestStoreIds } from '@/lib/stores/test-accounts'
import { buildFacts, type CmSaleRow, type EventRow, type ExchangeRow, type Facts, type HistoryRow, type PosSaleRow, type ProductRow, type ShopifyRow, type StoreSaleRow } from './facts'

const ITEM = 'product_id, sku, name, qty, unit_price, is_pair'

/** Every offline sale from `from` to `to` (MYT days, inclusive), counted once. */
export async function loadFacts(db: SupabaseClient, from: string, to: string): Promise<{ facts: Facts; events: EventRow[]; names: string[] }> {
  const [products, events, history, cm, pos, shopify, stores, exchanges, testStoreIds, storeNames] = await Promise.all([
    fetchAll<ProductRow>((a, b) => db.from('products').select('id, sku, name, category, image_url').order('id').range(a, b)),
    fetchAll<EventRow>((a, b) => db.from('events').select('id, name, start_date, end_date, shopify_location_id').eq('is_test', false).order('id').range(a, b)),
    fetchAll<HistoryRow>((a, b) => db.from('event_history').select('id, event_id, name, shopify_location_id, shopify_from, shopify_to').not('shopify_location_id', 'is', null).order('id').range(a, b)),
    fetchAll<CmSaleRow>((a, b) => db.from('cm_sales')
      .select(`id, sale_no, business_day, created_at, payment_method, total, voided_at, void_reason, staff:cm_staff!staff_id(id, name), cm_sale_items(${ITEM})`)
      .eq('is_test', false).gte('business_day', from).lte('business_day', to).order('id').range(a, b)),
    fetchAll<PosSaleRow>((a, b) => db.from('pos_sales')
      .select(`id, event_id, sale_no, event_day, created_at, payment_method, total, voided_at, void_reason, staff:pos_staff!staff_id(id, name), pos_sale_items(${ITEM})`)
      .gte('event_day', from).lte('event_day', to).order('id').range(a, b)),
    fetchAll<ShopifyRow>((a, b) => db.from('shopify_orders')
      .select('id, name, processed_at, processed_date_myt, location_id, location_name, gross_sales, discounts, shipping, total_refunded, current_total, shopify_order_items(sku, title, quantity, current_quantity, line_revenue)')
      .eq('source_name', 'pos').eq('is_test', false).is('cancelled_at', null).gte('processed_date_myt', from).lte('processed_date_myt', to).order('id').range(a, b)),
    fetchAll<StoreSaleRow>((a, b) => db.from('sales')
      .select('id, store_id, product_id, quantity, total_amount, payment_method, sale_date, sale_group_id, store:stores(store_code, store_name)')
      .gte('sale_date', from).lte('sale_date', to).order('id').range(a, b)),
    fetchAll<ExchangeRow>((a, b) => db.from('cm_exchanges').select('business_day, voided_at, cm_exchange_items(direction, qty)')
      .eq('is_test', false).gte('business_day', from).lte('business_day', to).order('id').range(a, b)),
    loadTestStoreIds(db),
    fetchAll<{ store_name: string }>((a, b) => db.from('stores').select('store_name').eq('is_test', false).order('id').range(a, b)),
  ])
  const facts = buildFacts({ products, events, history, cm, pos, shopify, stores, exchanges, testStoreIds })
  return { facts, events, names: [...events.map((e) => e.name), ...storeNames.map((s) => s.store_name), ...facts.sales.map((s) => s.label)] }
}

/** The event's saved target (tier 2 total), only when the target is linked to the event. */
export async function loadEventTargets(db: SupabaseClient, events: EventRow[]): Promise<Record<string, { rm: number; from: string; to: string }>> {
  const { data, error } = await db.from('event_targets').select('event_id, tier2_total').not('event_id', 'is', null)
  if (error) throw new Error(error.message)
  const byId = new Map(events.map((e) => [e.id, e]))
  const out: Record<string, { rm: number; from: string; to: string }> = {}
  for (const t of data ?? []) {
    const e = byId.get(t.event_id as string)
    if (e && Number(t.tier2_total) > 0) out[e.id] = { rm: Number(t.tier2_total), from: e.start_date, to: e.end_date ?? '9999-12-31' }
  }
  return out
}

/** When the Shopify copy last ran, and the first POS day it holds. */
export async function loadFreshness(db: SupabaseClient): Promise<{ shopify_synced_at: string | null; shopify_from: string | null; till_live: boolean }> {
  const [sync, first, cm] = await Promise.all([
    db.from('settings').select('value').eq('key', 'shopify_orders_sync').maybeSingle(),
    db.from('shopify_orders').select('processed_date_myt').eq('source_name', 'pos').order('processed_date_myt').limit(1),
    db.from('cm_settings').select('baseline_at').eq('id', 1).maybeSingle(),
  ])
  let synced: string | null = null
  try { synced = (JSON.parse((sync.data?.value as string | undefined) ?? '{}') as { last_run_at?: string }).last_run_at ?? null } catch { /* shows as never */ }
  return { shopify_synced_at: synced, shopify_from: (first.data?.[0]?.processed_date_myt as string | undefined) ?? null, till_live: cm.data?.baseline_at != null }
}
