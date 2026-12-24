// Daily stock snapshot for the weekly KPI report. Called by the 09:00 MYT
// low-stock job (and /api/cron/stock-kpi?action=snapshot). Idempotent per
// day: re-running overwrites that day's rows.
//
// Consignment stores: every code in store_inventory, judged by the same
// low-stock rule as the daily summary (lib/restock/low-stock.ts).
// Kiosks (Central Market, IOI): live Shopify inventory at that location.
// Shopify lists ~900 SKUs there, most never carried, so only SKUs the kiosk
// actually carries count: in stock now, sold there in the last 60 days, or
// in stock there on any recorded day in the last 60 days.

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '@/lib/restock/wayne-api'
import { loadLowStockSettings } from '@/lib/restock/low-stock-settings'
import { describeCode, embedded, type StockStoreFields } from '@/lib/restock/low-stock'
import { malaysiaToday } from '@/lib/restock/wayne-calc'
import { isTestStore, loadTestStoreIds } from '@/lib/stores/test-accounts'
import { normalizeSku } from '@/lib/stock/hq-availability'
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'
import { addDays, type KpiSettings, type KpiStatus, type SnapshotRow } from './evaluate'

export const KIOSK_LOCATIONS = [
  { id: 'gid://shopify/Location/97650147636', name: 'Central Market (kiosk)' },
  { id: 'gid://shopify/Location/97761591604', name: 'IOI City Mall (kiosk)' },
] as const

export const CARRIED_WINDOW_DAYS = 60

export const kioskKey = (gid: string) => `shopify:${gid.split('/').pop()}`

type DbRow = SnapshotRow & { product_id: string | null }

async function storeRows(db: SupabaseClient, date: string): Promise<DbRow[]> {
  const settings = await loadLowStockSettings(db)
  const testIds = await loadTestStoreIds(db)
  const { data: stores, error } = await db
    .from('stores')
    .select('id, store_name, store_code, pairs_per_code, on_stock_plan')
    .eq('status', 'active')
  if (error) throw new Error(error.message)
  const byId = new Map((stores ?? [])
    .filter((s) => !isTestStore(testIds, s.id as string))
    .map((s) => [s.id as string, s as { id: string; store_name: string; store_code: string } & StockStoreFields]))

  const inv = await fetchAll<{
    store_id: string; product_id: string; quantity_on_hand: number; stocked_level: number | null; plan_level: number | null
    products: { sku: string | null; name: string | null } | { sku: string | null; name: string | null }[] | null
  }>((from, to) => db.from('store_inventory')
    .select('id, store_id, product_id, quantity_on_hand, stocked_level, plan_level, products:product_id(sku, name)')
    .order('id').range(from, to))

  const out: DbRow[] = []
  for (const r of inv) {
    const store = byId.get(r.store_id)
    if (!store) continue
    const { stocked, threshold, status } = describeCode(r, store, settings.pct)
    if (stocked <= 0 && r.quantity_on_hand <= 0) continue // code not carried
    const p = embedded(r.products)
    out.push({
      snapshot_date: date,
      location_key: `store:${store.id}`,
      location_kind: 'store',
      location_name: `${store.store_name} (${store.store_code})`,
      item_key: r.product_id,
      sku: normalizeSku(p?.sku) || null,
      product_id: r.product_id,
      product_name: p?.name ?? null,
      on_hand: r.quantity_on_hand,
      benchmark: stocked,
      threshold: Math.round(threshold * 100) / 100,
      status,
    })
  }
  return out
}

/** SKU → most recent Malaysia date it sold at this Shopify location, since `fromDate`. */
export async function kioskLastSales(db: SupabaseClient, locationGid: string, fromDate: string): Promise<Map<string, string>> {
  const orders = await fetchAll<{ id: string; processed_date_myt: string }>((from, to) => db.from('shopify_orders')
    .select('id, processed_date_myt')
    .eq('location_id', locationGid)
    .eq('is_test', false)
    .is('cancelled_at', null)
    .gte('processed_date_myt', fromDate)
    .order('id').range(from, to))
  const dateById = new Map(orders.map((o) => [o.id, o.processed_date_myt]))
  const last = new Map<string, string>()
  const ids = [...dateById.keys()]
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('shopify_order_items')
      .select('order_id, sku, current_quantity')
      .in('order_id', ids.slice(i, i + 100))
    if (error) throw new Error(error.message)
    for (const it of data ?? []) {
      const sku = normalizeSku(it.sku as string | null)
      if (!sku || (it.current_quantity as number) <= 0) continue
      const d = dateById.get(it.order_id as string)!
      if (!last.has(sku) || d > last.get(sku)!) last.set(sku, d)
    }
  }
  return last
}

interface InvLevelsPage {
  location: {
    inventoryLevels: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null }
      nodes: {
        quantities: { quantity: number }[]
        item: { sku: string | null; variant: { displayName: string; product: { status: string } } | null }
      }[]
    }
  } | null
}

const LEVELS_QUERY = `query($id: ID!, $after: String) { location(id: $id) {
  inventoryLevels(first: 250, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { quantities(names: ["available"]) { quantity }
      item { sku variant { displayName product { status } } } } } } }`

async function kioskRows(db: SupabaseClient, date: string, settings: KpiSettings): Promise<DbRow[]> {
  const out: DbRow[] = []
  const windowStart = addDays(date, -CARRIED_WINDOW_DAYS)
  for (const loc of KIOSK_LOCATIONS) {
    const qty = new Map<string, { qty: number; name: string }>()
    let after: string | null = null
    for (let page = 0; page < 40; page++) {
      const data: InvLevelsPage = await shopifyGraphQL<InvLevelsPage>(LEVELS_QUERY, { id: loc.id, after })
      if (!data.location) throw new Error(`Shopify location ${loc.name} not found`)
      const lv = data.location.inventoryLevels
      for (const n of lv.nodes) {
        const sku = normalizeSku(n.item.sku)
        if (!sku || n.item.variant?.product.status !== 'ACTIVE') continue
        const prev = qty.get(sku)
        qty.set(sku, { qty: (prev?.qty ?? 0) + (n.quantities[0]?.quantity ?? 0), name: prev?.name ?? n.item.variant.displayName })
      }
      if (!lv.pageInfo.hasNextPage) break
      after = lv.pageInfo.endCursor
    }

    const key = kioskKey(loc.id)
    const sold = await kioskLastSales(db, loc.id, windowStart)
    const { data: seen, error } = await db.from('stock_daily_snapshots')
      .select('item_key')
      .eq('location_key', key)
      .gte('snapshot_date', windowStart)
      .gt('on_hand', 0)
    if (error) throw new Error(error.message)
    const carried = new Set<string>([...sold.keys(), ...(seen ?? []).map((s) => s.item_key as string)])
    for (const [sku, v] of qty) if (v.qty > 0) carried.add(sku)

    for (const sku of carried) {
      const v = qty.get(sku)
      if (!v) continue // no longer at this location in Shopify (or product archived)
      const status: KpiStatus = v.qty <= 0 ? 'out_of_stock' : v.qty < settings.retailMinPairs ? 'low_stock' : 'in_stock'
      out.push({
        snapshot_date: date,
        location_key: key,
        location_kind: 'retail',
        location_name: loc.name,
        item_key: sku,
        sku,
        product_id: null,
        product_name: v.name,
        on_hand: v.qty,
        benchmark: settings.retailMinPairs,
        threshold: settings.retailMinPairs,
        status,
      })
    }
  }
  return out
}

export interface SnapshotResult {
  date: string
  store_rows: number
  kiosk_rows: number
  kiosk_error: string | null
}

export async function recordDailySnapshot(db: SupabaseClient, settings: KpiSettings, date = malaysiaToday()): Promise<SnapshotResult> {
  const stores = await storeRows(db, date)
  let kiosks: DbRow[] = []
  let kioskError: string | null = null
  try {
    kiosks = await kioskRows(db, date, settings)
  } catch (err) {
    // Still record the stores; the report notes the kiosks are missing that day.
    kioskError = err instanceof Error ? err.message : String(err)
    console.error('[stock-kpi snapshot] kiosk stock failed:', err)
  }

  const rows = [...stores, ...kiosks]
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('stock_daily_snapshots')
      .upsert(rows.slice(i, i + 500), { onConflict: 'snapshot_date,location_key,item_key' })
    if (error) throw new Error(`snapshot write failed: ${error.message}`)
  }
  return { date, store_rows: stores.length, kiosk_rows: kiosks.length, kiosk_error: kioskError }
}
