// Server-only. Fetch the small Shopify picture of every PDF tile (the variant
// image at about 400 px wide), re-compress it as a small JPEG, in parallel with a
// per-image timeout so the PDF stays well under Vercel's 60 s limit and 4.5 MB
// response cap. A picture that fails becomes a grey tile with the colour name.
import sharp from 'sharp'

const CONCURRENCY = 12
const PER_IMAGE_MS = 6000
const MAX_BYTES = 3_000_000
export const PDF_IMAGE_WIDTH = 400
const JPEG_QUALITY = 62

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

/** Resize to at most 400 px wide and save as a small JPEG. Keeps the original if that fails. */
export async function compressForPdf(bytes: Uint8Array): Promise<Uint8Array> {
  try {
    const out = await sharp(bytes)
      .rotate()
      .resize({ width: PDF_IMAGE_WIDTH, height: PDF_IMAGE_WIDTH, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
      .toBuffer()
    return out.length < bytes.length ? new Uint8Array(out) : bytes
  } catch {
    return bytes
  }
}

export async function fetchPdfImages(skus: string[], urlFor: (sku: string) => string | null): Promise<Map<string, Uint8Array | null>> {
  const out = new Map<string, Uint8Array | null>()
  const queue = [...new Set(skus)]
  async function worker() {
    for (let sku = queue.shift(); sku !== undefined; sku = queue.shift()) {
      const url = urlFor(sku)
      const raw = url ? await fetchUrl(url) : null
      out.set(sku, raw ? await compressForPdf(raw) : null)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  return out
}
