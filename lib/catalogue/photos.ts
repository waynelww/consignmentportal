// Server-only. Catalogue photos: one uploaded photo per SKU (private bucket
// catalogue-photos, table catalogue_photos). Order used by the catalogue:
// uploaded photo -> Shopify variant image -> plain grey tile with the colour name.
// Never touches stock.
import type { SupabaseClient } from '@supabase/supabase-js'
import { signedPhotoUrls } from '@/lib/photos/server'

export const CATALOGUE_PHOTO_BUCKET = 'catalogue-photos'

export interface CataloguePhotoRow {
  sku: string
  path: string
  pdf_path: string
  updated_at: string
}

/** "a06" / "A6" / " A06.jpg" → "A6"; other SKUs are upper-cased. Null if not a safe SKU. */
export function normaliseSkuKey(raw: string): string | null {
  const s = raw.trim().replace(/\.(jpe?g|png|webp)$/i, '').toUpperCase()
  const m = /^([AHCKV])0*(\d{1,2})$/.exec(s)
  if (m) return `${m[1]}${Number(m[2])}`
  return /^[A-Z0-9-]{1,20}$/.test(s) ? s : null
}

/** Is the "table/bucket not there yet" error (migration not applied)? */
export function isMissingStore(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42P01' || err.code === 'PGRST205' || /does not exist|could not find the table/i.test(err.message ?? '')
}

/** All uploaded photos by SKU key. A missing table (migration not applied) reads as none. */
export async function loadCataloguePhotos(db: SupabaseClient): Promise<{ rows: Map<string, CataloguePhotoRow>; ready: boolean }> {
  const { data, error } = await db.from('catalogue_photos').select('sku, path, pdf_path, updated_at')
  if (error) {
    if (isMissingStore(error)) return { rows: new Map(), ready: false }
    console.error(`[catalogue] photos read failed: ${error.message}`)
    return { rows: new Map(), ready: true }
  }
  const rows = new Map<string, CataloguePhotoRow>()
  for (const r of (data ?? []) as CataloguePhotoRow[]) {
    const k = normaliseSkuKey(r.sku)
    if (k) rows.set(k, r)
  }
  return { rows, ready: true }
}

/** Signed screen URLs by SKU key (expire after 10 minutes). */
export async function signedScreenUrls(db: SupabaseClient, rows: Map<string, CataloguePhotoRow>): Promise<Map<string, string>> {
  const signed = await signedPhotoUrls(db, CATALOGUE_PHOTO_BUCKET, [...rows.values()].map((r) => r.path))
  const out = new Map<string, string>()
  for (const [k, r] of rows) {
    const url = signed.get(r.path)
    if (url) out.set(k, url)
  }
  return out
}
