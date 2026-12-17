// Server-only. One fresh, read-only Office (HQ) read -> the catalogue view.
// Photos come only from Shopify (variant media, first image); none -> grey tile.
import { readOfficeStock, type OfficeStockRead } from './read-office-stock'
import { buildAdminCatalogue, buildStoreCatalogue, toItems, type Catalogue, type CatalogueItem } from './build'
import type { CatalogueView } from './access'

export interface LoadedCatalogue {
  catalogue: Catalogue
  read: OfficeStockRead
  /** The small Shopify image URL (about 400 px wide) used in the PDF, or null. */
  pdfImageUrlFor: (sku: string) => string | null
}

export async function loadCatalogue(view: CatalogueView): Promise<LoadedCatalogue> {
  const read = await readOfficeStock()
  const photoFor = (i: CatalogueItem) => i.shopifyImage ?? null
  const catalogue = view === 'admin'
    ? buildAdminCatalogue(read.sections, read.readAt, photoFor)
    : buildStoreCatalogue(read.sections, read.readAt, photoFor)
  const pdfUrls = new Map<string, string>()
  for (const s of read.sections) for (const i of toItems(s)) if (i.shopifyPdfImage) pdfUrls.set(i.sku, i.shopifyPdfImage)
  return { catalogue, read, pdfImageUrlFor: (sku) => pdfUrls.get(sku) ?? null }
}
