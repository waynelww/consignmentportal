// GET /api/restock/office-availability — for the store Restock Request page.
// One fresh, READ-ONLY Shopify read of Office (HQ) per call (the Colour
// Catalogue's read: lib/catalogue/read-office-stock.ts). No cache, no sync data,
// never writes to Shopify, location_stock or stock_transfers.
// The response carries NO quantities: only which products can be requested
// (4+ pairs at Office, OFFICE_AVAILABLE_MIN_PAIRS) and similar colours to offer.
import { createClient } from '@/lib/supabase/server'
import { readOfficeStock } from '@/lib/catalogue/read-office-stock'
import { buildOfficeIndex, buildRestockOfficeView, type ProductRef } from '@/lib/catalogue/restock-check'
import { SHOPIFY_ERROR_MESSAGE } from '@/lib/catalogue/config'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  const { data: profile } = await supabase.from('profiles').select('role, store_id').eq('id', user.id).single()
  const role = profile?.role ?? null
  const allowed = (role === 'store_owner' && !!profile?.store_id) || role === 'super_admin' || role === 'ops_manager'
  if (!allowed) return Response.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })

  const { data: products, error } = await supabase.from('products').select('id, sku, name')
  if (error) return Response.json({ error: 'Could not load products' }, { status: 500, headers: NO_STORE })

  try {
    const read = await readOfficeStock()
    const view = buildRestockOfficeView((products ?? []) as ProductRef[], buildOfficeIndex(read.sections), read.readAt)
    return Response.json(view, { headers: NO_STORE })
  } catch (e) {
    console.error(`[restock office-availability] Shopify read failed: ${e instanceof Error ? e.message : e}`)
    return Response.json({ error: SHOPIFY_ERROR_MESSAGE }, { status: 502, headers: NO_STORE })
  }
}
