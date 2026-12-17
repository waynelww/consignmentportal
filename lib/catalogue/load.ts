// Server-only. One fresh, read-only Office (HQ) read + photos -> the catalogue view.
import { createServiceClient } from '@/lib/supabase/server'
import { readOfficeStock, type OfficeStockRead } from './read-office-stock'
import { buildAdminCatalogue, buildStoreCatalogue, toItems, type Catalogue, type CatalogueItem } from './build'
import { loadCataloguePhotos, normaliseSkuKey, signedScreenUrls, type CataloguePhotoRow } from './photos'
import type { CatalogueView } from './access'

/** Where the PDF takes a tile's picture from, in order (uploaded copy, then Shopify). */
export interface PdfImageSource { uploadPath: string | null; shopifyUrl: string | null }

export interface LoadedCatalogue {
  catalogue: Catalogue
  read: OfficeStockRead
  photosReady: boolean
  pdfImageFor: (sku: string) => PdfImageSource
}

export async function loadCatalogue(view: CatalogueView, opts: { signScreenUrls?: boolean } = {}): Promise<LoadedCatalogue> {
  const db = await createServiceClient()
  // The Shopify read and the photo list run side by side; only the read can fail the page.
  const [read, photos] = await Promise.all([
    readOfficeStock(),
    loadCataloguePhotos(db).catch((e) => {
      console.error(`[catalogue] photos unavailable: ${e instanceof Error ? e.message : e}`)
      return { rows: new Map<string, CataloguePhotoRow>(), ready: false }
    }),
  ])
  const screen = opts.signScreenUrls === false ? new Map<string, string>() : await signedScreenUrls(db, photos.rows).catch(() => new Map<string, string>())
  const photoFor = (i: CatalogueItem) => screen.get(normaliseSkuKey(i.sku) ?? '') ?? i.shopifyImage ?? null
  const catalogue = view === 'admin'
    ? buildAdminCatalogue(read.sections, read.readAt, photoFor)
    : buildStoreCatalogue(read.sections, read.readAt, photoFor)

  const shopifyPdf = new Map<string, string>()
  for (const s of read.sections) for (const i of toItems(s)) if (i.shopifyPdfImage) shopifyPdf.set(i.sku, i.shopifyPdfImage)
  const pdfImageFor = (sku: string): PdfImageSource => {
    const up = photos.rows.get(normaliseSkuKey(sku) ?? '')
    return { uploadPath: up?.pdf_path ?? null, shopifyUrl: shopifyPdf.get(sku) ?? null }
  }
  return { catalogue, read, photosReady: photos.ready, pdfImageFor }
}
