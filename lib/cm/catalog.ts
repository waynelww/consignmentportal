// Central Market catalogue + zones, loaded server-side (service role).
// Tiles are built with the event POS's pure catalogue rules (lib/pos/catalog.ts):
// patches never count as stock, the FREE 6 / 10 tiles are always there, and
// Special Patches Series never shows. Collab products are dropped here too.
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildPosProducts, isPatchSku, type PosProduct, type RawProduct } from '@/lib/pos/catalog'
import { isCmEligible } from './eligibility'

export interface CmZone {
  product_id: string
  sku: string
  name: string
  category: string
  price: number
  image_url: string | null
  barcode: string | null
  active: boolean       // on the CM list
  display: number
  back: number
  par: number
}

type ZoneJoinRow = {
  product_id: string
  display_qty: number
  back_qty: number
  par_display: number
  active: boolean
  products: { id: string; sku: string; name: string; selling_price: number | string; image_url: string | null; barcode: string | null; category: string | null; is_active: boolean } | null
}

/**
 * Every zone row (listed or not), with the product's basics. `test: true` reads the
 * sandbox (cm_test_stock_zones) that test PTs sell and count against. `kiosk` = cm_kiosks.id.
 */
export async function loadCmZones(db: SupabaseClient, opts: { test?: boolean; kiosk: string }): Promise<CmZone[]> {
  const table = opts.test ? 'cm_test_stock_zones' : 'cm_stock_zones'
  const { data, error } = await db.from(table)
    .select('product_id, display_qty, back_qty, par_display, active, products(id, sku, name, selling_price, image_url, barcode, category, is_active)')
    .eq('kiosk_id', opts.kiosk)
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as ZoneJoinRow[])
    .filter((z) => z.products)
    .map((z) => ({
      product_id: z.product_id,
      sku: z.products!.sku,
      name: z.products!.name,
      category: z.products!.category ?? '',
      price: Number(z.products!.selling_price) || 0,
      image_url: z.products!.image_url,
      barcode: z.products!.barcode,
      active: z.active && z.products!.is_active && isCmEligible(z.products!.name, z.products!.sku),
      display: z.display_qty,
      back: z.back_qty,
      par: z.par_display,
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku))
}

/** The POS tiles: active CM SKUs with their DISPLAY quantity, plus the patch tiles. */
export async function loadCmCatalog(db: SupabaseClient, opts: { test?: boolean; kiosk: string }): Promise<{ tiles: PosProduct[]; zones: CmZone[] }> {
  const [zones, patch] = await Promise.all([
    loadCmZones(db, opts),
    db.from('products')
      .select('id, sku, name, selling_price, image_url, barcode, category')
      .ilike('sku', 'PATCHES')
      .eq('is_active', true),
  ])
  const patchProduct = ((patch.data ?? []) as RawProduct[]).find((p) => isPatchSku(p.sku)) ?? null
  const rows = zones
    .filter((z) => z.active)
    .map((z) => ({
      product: { id: z.product_id, sku: z.sku, name: z.name, selling_price: z.price, image_url: z.image_url, barcode: z.barcode, category: z.category } as RawProduct,
      qty: z.display,
    }))
  return { tiles: buildPosProducts(rows, patchProduct), zones }
}
