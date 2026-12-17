// GET /api/catalogue/pdf?view=admin|store — Colour Catalogue PDF. Every download
// runs its own fresh READ-ONLY Shopify read. Store logins always get the store PDF.
import { type NextRequest } from 'next/server'
import { currentViewer, resolveView } from '@/lib/catalogue/access'
import { loadCatalogue } from '@/lib/catalogue/load'
import { fetchPdfImages } from '@/lib/catalogue/pdf-images'
import { pdfFileName } from '@/lib/catalogue/build'
import { SHOPIFY_ERROR_MESSAGE } from '@/lib/catalogue/config'
import { generateColourCataloguePdf } from '@/lib/pdf/generate-colour-catalogue'
import { createServiceClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(request: NextRequest) {
  const viewer = await currentViewer()
  if (!viewer) return Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  const view = resolveView(viewer.role, viewer.hasStore, request.nextUrl.searchParams.get('view'))
  if (!view) return Response.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })

  let loaded
  try {
    loaded = await loadCatalogue(view, { signScreenUrls: false })
  } catch (e) {
    console.error(`[catalogue] PDF Shopify read failed: ${e instanceof Error ? e.message : e}`)
    return Response.json({ error: SHOPIFY_ERROR_MESSAGE }, { status: 502, headers: NO_STORE })
  }
  try {
    const skus = loaded.catalogue.sections.flatMap((s) => s.blocks.flatMap((b) => b.tiles.map((t) => t.sku)))
    const images = await fetchPdfImages(await createServiceClient(), skus, loaded.pdfImageFor)
    const { bytes } = await generateColourCataloguePdf(loaded.catalogue, images)
    const name = pdfFileName(view, loaded.catalogue.readAt)
    return new Response(Buffer.from(bytes), {
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'X-Filename': encodeURIComponent(name),
      },
    })
  } catch (e) {
    console.error(`[catalogue] PDF build failed: ${e instanceof Error ? e.message : e}`)
    return Response.json({ error: 'The PDF could not be made. Try again.' }, { status: 500, headers: NO_STORE })
  }
}
