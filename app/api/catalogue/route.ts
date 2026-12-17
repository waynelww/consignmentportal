// GET /api/catalogue?view=admin|store — Colour Catalogue, from a fresh READ-ONLY
// Shopify read of Office (HQ) on every call (no caching, no sync data).
// Store logins always get the store view: no quantities in the response.
import { type NextRequest } from 'next/server'
import { currentViewer, resolveView } from '@/lib/catalogue/access'
import { loadCatalogue } from '@/lib/catalogue/load'
import { SHOPIFY_ERROR_MESSAGE } from '@/lib/catalogue/config'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(request: NextRequest) {
  const viewer = await currentViewer()
  if (!viewer) return Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  const view = resolveView(viewer.role, viewer.hasStore, request.nextUrl.searchParams.get('view'))
  if (!view) return Response.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  try {
    const { catalogue, photosReady } = await loadCatalogue(view)
    return Response.json(view === 'admin' ? { ...catalogue, photosReady } : catalogue, { headers: NO_STORE })
  } catch (e) {
    console.error(`[catalogue] Shopify read failed: ${e instanceof Error ? e.message : e}`)
    return Response.json({ error: SHOPIFY_ERROR_MESSAGE }, { status: 502, headers: NO_STORE })
  }
}
