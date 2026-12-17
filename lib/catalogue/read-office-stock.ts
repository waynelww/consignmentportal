// Server-only. Live, READ-ONLY read of Office (HQ) stock for the Colour Catalogue.
//
// - Runs Shopify Admin GraphQL *queries* only (assertReadOnly refuses anything else).
// - Never writes to Shopify, location_stock, stock_transfers or products, never
//   caches, and never reuses the hourly/nightly sync data (products.hq_available_qty).
// - Every call is a fresh read; the caller shows an error rather than old numbers.
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'
import { CATALOGUE_SECTIONS, OFFICE_HQ_LOCATION_ID, type CutKey } from './config'
import type { RawSection, RawVariant } from './build'

export const READ_TIMEOUT_MS = 20_000
const PAGE_SIZE = 100 // Shopify's max per page

export class CatalogueReadError extends Error {}

/** Refuse anything but a query document: this feature must never mutate Shopify. */
export function assertReadOnly(doc: string): void {
  const body = doc.replace(/#[^\n]*/g, '').trim()
  if (/\bmutation\b/i.test(body) || /\bsubscription\b/i.test(body) || !/^query\b/.test(body)) {
    throw new CatalogueReadError('Colour Catalogue may only run read-only Shopify queries')
  }
}

async function q<T>(doc: string, variables: Record<string, unknown>, signal: AbortSignal): Promise<T> {
  assertReadOnly(doc)
  return shopifyGraphQL<T>(doc, variables, { signal })
}

const FIND_PRODUCTS = `query CatalogueProducts($q: String!) {
  products(first: 50, query: $q) { nodes { id title status } }
}`

const VARIANTS = `query CatalogueVariants($id: ID!, $loc: ID!, $after: String, $first: Int!) {
  product(id: $id) {
    id
    variants(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        sku
        title
        media(first: 1) {
          nodes {
            ... on MediaImage {
              image {
                screen: url(transform: { maxWidth: 600, preferredContentType: JPG })
                pdf: url(transform: { maxWidth: 400, preferredContentType: JPG })
              }
            }
          }
        }
        inventoryItem {
          inventoryLevel(locationId: $loc) {
            quantities(names: ["available"]) { name quantity }
          }
        }
      }
    }
  }
}`

type VariantNode = {
  sku: string | null
  title: string
  media: { nodes: { image?: { screen: string; pdf: string } | null }[] } | null
  inventoryItem: { inventoryLevel: { quantities: { name: string; quantity: number }[] } | null } | null
}

/** Look up the 5 catalogue products by exact title (read-only). */
export async function findCatalogueProducts(signal: AbortSignal): Promise<Map<CutKey, { id: string; title: string }>> {
  const search = CATALOGUE_SECTIONS.map((s) => `title:"${s.productTitle.replace(/"/g, '\\"')}"`).join(' OR ')
  const data = await q<{ products: { nodes: { id: string; title: string; status: string }[] } }>(FIND_PRODUCTS, { q: search }, signal)
  const out = new Map<CutKey, { id: string; title: string }>()
  const missing: string[] = []
  for (const s of CATALOGUE_SECTIONS) {
    const exact = data.products.nodes.filter((n) => n.title === s.productTitle)
    const pick = exact.find((n) => n.status === 'ACTIVE') ?? exact[0]
    if (!pick) missing.push(s.productTitle)
    else out.set(s.key, { id: pick.id, title: pick.title })
  }
  if (missing.length) throw new CatalogueReadError(`Shopify product not found: ${missing.join(', ')}`)
  return out
}

/** Every variant of one product, paged 100 at a time. */
export async function readProductVariants(productId: string, signal: AbortSignal, pageSize = PAGE_SIZE): Promise<{ variants: RawVariant[]; pages: number }> {
  const variants: RawVariant[] = []
  let after: string | null = null
  let pages = 0
  for (;;) {
    const data: { product: { variants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: VariantNode[] } } | null } =
      await q(VARIANTS, { id: productId, loc: OFFICE_HQ_LOCATION_ID, after, first: Math.min(pageSize, PAGE_SIZE) }, signal)
    if (!data.product) throw new CatalogueReadError(`Shopify product ${productId} not found`)
    pages++
    for (const n of data.product.variants.nodes) {
      const level = n.inventoryItem?.inventoryLevel
      const available = level?.quantities.find((x) => x.name === 'available')?.quantity
      // Photo = the variant's own media, first image (Shopify only). None -> grey tile.
      const photo = n.media?.nodes[0]?.image ?? null
      variants.push({ sku: n.sku, title: n.title, imageUrl: photo?.screen ?? null, pdfImageUrl: photo?.pdf ?? null, qty: level ? available ?? 0 : null })
    }
    const pi = data.product.variants.pageInfo
    if (!pi.hasNextPage || !pi.endCursor) break
    if (pages > 20) throw new CatalogueReadError('Too many variant pages')
    after = pi.endCursor
  }
  return { variants, pages }
}

export interface OfficeStockRead {
  readAt: string
  sections: RawSection[]
  products: { key: CutKey; id: string; title: string; variants: number; pages: number }[]
}

/** Fresh read of all 5 products at Office (HQ). Throws CatalogueReadError on any failure or timeout. */
export async function readOfficeStock(timeoutMs = READ_TIMEOUT_MS): Promise<OfficeStockRead> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const products = await findCatalogueProducts(ctrl.signal)
    const reads = await Promise.all(CATALOGUE_SECTIONS.map(async (s) => {
      const p = products.get(s.key)!
      const r = await readProductVariants(p.id, ctrl.signal)
      return { key: s.key, id: p.id, title: p.title, ...r }
    }))
    return {
      readAt: new Date().toISOString(),
      sections: reads.map((r) => ({ key: r.key, variants: r.variants })),
      products: reads.map((r) => ({ key: r.key, id: r.id, title: r.title, variants: r.variants.length, pages: r.pages })),
    }
  } catch (e) {
    if (ctrl.signal.aborted) throw new CatalogueReadError('Shopify read timed out')
    if (e instanceof CatalogueReadError) throw e
    throw new CatalogueReadError(e instanceof Error ? e.message : String(e))
  } finally {
    clearTimeout(timer)
  }
}
