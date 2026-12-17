// Store restock request: which colours a store may ask for, and similar colours
// to offer instead. Pure (no Shopify, no database, no stock writes): the caller
// passes one live, read-only Office (HQ) read (lib/catalogue/read-office-stock.ts).
// Pinned by `npx tsx scripts/test-restock-office-check.ts`.
//
// - "Available" = isAvailableAtOffice (lib/catalogue/config.ts), the same cutoff
//   as the store catalogue.
// - Similar = CIEDE2000 between the yarn hex colours (lib/stock/yarn-colours.ts),
//   same cut only, available only, closest first, regular before flush. Never by name.
// - Nothing built here carries a quantity: what leaves for a store is booleans,
//   codes, names and photos only.
import { deltaE00, hexToLab } from '@/lib/stock/colour-suggestions'
import { colourOfCode, parsePlainCode } from '@/lib/stock/yarn-colours'
import { toItems, parseSku, type RawSection } from './build'
import { RESTOCK_MAX_SUGGESTIONS, SIMILAR_MAX_DELTA_E, isAvailableAtOffice, type CutKey } from './config'

/** One catalogue colour at Office (HQ), without its quantity. */
export interface OfficeColour {
  label: string // A09, K03, V27 …
  cut: CutKey
  name: string
  photo: string | null
  flush: boolean
  available: boolean
}

export type OfficeIndex = Map<string, OfficeColour>

/** Catalogue label of a product SKU ("A9" -> "A09"); other SKUs print as they are. */
export function labelForSku(sku: string | null | undefined): string {
  return parseSku((sku ?? '').trim().toUpperCase()).label
}

/** True when the SKU is a letter+number colour code that Office could hold (A/H/C/K/V). */
export function isColourCode(sku: string | null | undefined): boolean {
  return parseSku((sku ?? '').trim().toUpperCase()).number != null
}

/** Live read -> label -> colour (quantity dropped here, only the yes/no stays). */
export function buildOfficeIndex(sections: RawSection[]): OfficeIndex {
  const index: OfficeIndex = new Map()
  for (const s of sections) {
    for (const i of toItems(s)) {
      const prev = index.get(i.label)
      if (prev) {
        // Same code twice in Shopify: available if any copy is.
        prev.available = prev.available || isAvailableAtOffice(i.qty)
        prev.photo = prev.photo ?? i.shopifyImage
        continue
      }
      index.set(i.label, {
        label: i.label, cut: s.key, name: i.name, photo: i.shopifyImage, flush: i.flush,
        available: isAvailableAtOffice(i.qty),
      })
    }
  }
  return index
}

/** Yarn hex of a catalogue label, or null (no yarn mapping, e.g. K11, K12). */
export function hexOfLabel(label: string): string | null {
  const code = parsePlainCode(label)
  return code ? colourOfCode(code)?.hex ?? null : null
}

export interface SimilarOption extends OfficeColour {
  deltaE: number
}

export interface SimilarResult {
  /** 'similar' = within SIMILAR_MAX_DELTA_E; 'closest' = nothing that close, the closest anyway. */
  kind: 'similar' | 'closest'
  options: SimilarOption[]
}

/**
 * Up to 3 colours that LOOK like `label`, for when it is out at Office.
 * Same cut, available only, by CIEDE2000 on the yarn hex. Regular colours first,
 * then flush, each closest first. A colour with no hex gets none (null).
 * `canOffer` filters out colours the caller cannot add (e.g. no product in XCMS).
 */
export function similarAtOffice(
  label: string,
  index: OfficeIndex,
  canOffer: (label: string) => boolean = () => true,
): SimilarResult | null {
  const own = index.get(label)
  const ownHex = hexOfLabel(label)
  if (!own || !ownHex) return null
  const ownLab = hexToLab(ownHex)

  const candidates: SimilarOption[] = []
  for (const c of index.values()) {
    if (c.cut !== own.cut || c.label === own.label || !c.available || !canOffer(c.label)) continue
    const hex = hexOfLabel(c.label)
    if (!hex) continue
    candidates.push({ ...c, deltaE: deltaE00(ownLab, hexToLab(hex)) })
  }
  if (candidates.length === 0) return null

  const byDistance = (a: SimilarOption, b: SimilarOption) => a.deltaE - b.deltaE || a.label.localeCompare(b.label)
  const regularFirst = (a: SimilarOption, b: SimilarOption) => Number(a.flush) - Number(b.flush) || byDistance(a, b)

  const near = candidates.filter((c) => c.deltaE <= SIMILAR_MAX_DELTA_E)
  if (near.length > 0) {
    return { kind: 'similar', options: near.sort(regularFirst).slice(0, RESTOCK_MAX_SUGGESTIONS) }
  }
  const closest = candidates.sort(byDistance).slice(0, RESTOCK_MAX_SUGGESTIONS)
  return { kind: 'closest', options: closest.sort(regularFirst) }
}

// ── What the store page gets (no quantities) ──────────────────────────────────

export interface ProductRef { id: string; sku: string | null; name?: string | null }

export interface RestockOfficeView {
  read_at: string
  /** Products on the catalogue: true = can be requested, false = out at Office. Others are absent. */
  available: Record<string, boolean>
  /** For each out product with a yarn colour: the products to offer instead. */
  suggestions: Record<string, { kind: 'similar' | 'closest'; product_ids: string[] }>
  /** Tile data for every suggested product: code, name, photo, flush. */
  colours: Record<string, { sku: string; name: string; product_name: string; photo: string | null; flush: boolean }>
}

export function buildRestockOfficeView(products: ProductRef[], index: OfficeIndex, readAt: string): RestockOfficeView {
  // One product per label (the first one), for suggestions.
  const productByLabel = new Map<string, ProductRef>()
  for (const p of products) {
    if (!p.sku) continue
    const label = labelForSku(p.sku)
    if (index.has(label) && !productByLabel.has(label)) productByLabel.set(label, p)
  }

  const view: RestockOfficeView = { read_at: readAt, available: {}, suggestions: {}, colours: {} }
  for (const p of products) {
    if (!p.sku) continue
    const label = labelForSku(p.sku)
    const colour = index.get(label)
    if (!colour) continue // not on the catalogue: behaves as before
    view.available[p.id] = colour.available
    if (colour.available) continue
    const sim = similarAtOffice(label, index, (l) => productByLabel.has(l))
    if (!sim) continue
    const ids: string[] = []
    for (const o of sim.options) {
      const target = productByLabel.get(o.label)!
      ids.push(target.id)
      // Built field by field: no quantity can ride along.
      view.colours[target.id] = { sku: target.sku!, name: o.name, product_name: target.name || o.name, photo: o.photo, flush: o.flush }
    }
    view.suggestions[p.id] = { kind: sim.kind, product_ids: ids }
  }
  return view
}

/** Items a store may not request: on the catalogue and not available at Office. */
export function blockedItems<T extends { sku: string | null }>(items: T[], index: OfficeIndex): T[] {
  return items.filter((i) => {
    const colour = index.get(labelForSku(i.sku))
    return !!colour && !colour.available
  })
}
