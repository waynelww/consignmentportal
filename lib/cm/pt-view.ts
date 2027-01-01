// What a PT's phone may see. Expected stock, DISPLAY and BACK quantities never leave
// the server for a PT: the blind count and the sale check depend on it.
// Every PT-facing route builds its response through these functions; the test in
// scripts/test-cm.ts scans the output for quantity fields.
import type { PosProduct } from '@/lib/pos/catalog'
import type { CmZone } from './catalog'

/** A tile: `in_stock` replaces the quantity. Patches are always in stock. */
export interface PtTile extends Omit<PosProduct, 'left'> {
  in_stock: boolean
}

/**
 * A SKU on the list, for the count screens. No DISPLAY/BACK quantities. `par` is the
 * fixed hanger target (what the PT tops up to); the Display count pre-fills with it.
 */
export interface PtZone {
  product_id: string
  sku: string
  name: string
  category: string
  price: number
  image_url: string | null
  barcode: string | null
  active: boolean
  par: number
}

/** A SKU below par on DISPLAY. `par` is the top-up target, not the stock on hand. */
export interface PtBelowPar {
  product_id: string
  sku: string
  name: string
  image_url: string | null
  par: number
}

export function ptTiles(tiles: PosProduct[]): PtTile[] {
  return tiles.map(({ left, ...t }) => ({ ...t, in_stock: t.unlimited || left > 0 }))
}

/**
 * Sell-screen tiles for this kiosk: only SKUs the kiosk actually holds (Display + Back > 0) and
 * unlimited items (patches). A listed SKU with no stock at all is left off the sell screen and
 * comes back by itself once stock for it lands (restock count, add stock). Display 0 with Back
 * stock still shows (greyed, needs a refill). Zones (counts, refills, restock) are unchanged.
 */
export function ptSellTiles(tiles: PosProduct[], zones: CmZone[]): PtTile[] {
  const held = new Map(zones.map((z) => [z.product_id, z.display + z.back]))
  return ptTiles(tiles.filter((t) => t.unlimited || (held.get(t.product_id) ?? 0) > 0))
}

export function ptZones(zones: CmZone[]): PtZone[] {
  return zones.map(({ display: _d, back: _b, ...z }) => z)
}

export function ptBelowPar(zones: CmZone[]): PtBelowPar[] {
  return zones
    // Only SKUs with pairs in BACK to move (a 0/0 colour comes in through Restock count first).
    .filter((z) => z.active && z.par > 0 && z.display < z.par && z.back > 0)
    .map((z) => ({ product_id: z.product_id, sku: z.sku, name: z.name, image_url: z.image_url, par: z.par }))
    .sort((a, b) => a.sku.localeCompare(b.sku))
}

/** The last handover, for the state screen: when it closed, no counts. */
export function ptHandover(h: { shift_id: string; ended_at: string } | null): { shift_id: string; ended_at: string } | null {
  return h ? { shift_id: h.shift_id, ended_at: h.ended_at } : null
}
