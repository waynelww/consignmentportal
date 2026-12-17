// Server-only. Fetch the small picture of every PDF tile (uploaded copy first,
// then the Shopify variant image), in parallel with a per-image timeout so the
// PDF stays well under Vercel's 60 s limit. A picture that fails becomes a grey tile.
import type { SupabaseClient } from '@supabase/supabase-js'
import { CATALOGUE_PHOTO_BUCKET } from './photos'
import type { PdfImageSource } from './load'

const CONCURRENCY = 12
const PER_IMAGE_MS = 6000
const MAX_BYTES = 1_500_000

async function fetchUrl(url: string): Promise<Uint8Array | null> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), PER_IMAGE_MS)
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' })
    if (!res.ok) return null
    const buf = new Uint8Array(await res.arrayBuffer())
    return buf.length > 0 && buf.length <= MAX_BYTES ? buf : null
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

async function download(db: SupabaseClient, path: string): Promise<Uint8Array | null> {
  try {
    const { data, error } = await db.storage.from(CATALOGUE_PHOTO_BUCKET).download(path)
    if (error || !data) return null
    const buf = new Uint8Array(await data.arrayBuffer())
    return buf.length > 0 && buf.length <= MAX_BYTES ? buf : null
  } catch {
    return null
  }
}

export async function fetchPdfImages(
  db: SupabaseClient, skus: string[], sourceFor: (sku: string) => PdfImageSource,
): Promise<Map<string, Uint8Array | null>> {
  const out = new Map<string, Uint8Array | null>()
  const queue = [...new Set(skus)]
  async function worker() {
    for (let sku = queue.shift(); sku !== undefined; sku = queue.shift()) {
      const src = sourceFor(sku)
      let bytes: Uint8Array | null = null
      if (src.uploadPath) bytes = await download(db, src.uploadPath)
      if (!bytes && src.shopifyUrl) bytes = await fetchUrl(src.shopifyUrl)
      out.set(sku, bytes)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  return out
}
