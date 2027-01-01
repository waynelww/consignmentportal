import { isPatchSku } from '@/lib/pos/catalog'
import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor, giftSetConfigOf } from '@/lib/cm/kiosk-db'
import { cmDevicePts } from '@/lib/cm/session'
import { loadCmCatalog } from '@/lib/cm/catalog'
import { ptBelowPar, ptSellTiles, ptZones } from '@/lib/cm/pt-view'
import { pickReturnable } from '@/lib/cm/returnable'
import { fetchAll } from '@/lib/cm/fetch-all'
import type { PosDiscount } from '@/lib/pos/discounts'

export const dynamic = 'force-dynamic'

// GET — what a PT's screens need: tiles (photo, price, in stock yes/no), the SKUs on
// the list (count screens), the SKUs below par (which to top up, no quantities), and
// the active discounts. No DISPLAY or BACK quantities leave the server.
// `returnable`: single-pair socks only (no bundles, packs or sets), one per colour code, for the
// "Returned" side of an online exchange (the customer may bring back a SKU this kiosk does not carry).
// The exchange route's own checks still accept any eligible sock.
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const pts = await cmDevicePts(req, db)
  if (pts.length === 0) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })

  type Prod = { id: string; sku: string; name: string; image_url: string | null; category: string | null }
  const [{ tiles, zones }, { data: discounts }, products] = await Promise.all([
    loadCmCatalog(db, { test: pts.some((p) => p.is_test), kiosk: kiosk.id }),
    db.from('cm_discounts').select('id, label, type, params, sort').eq('active', true).order('sort').order('label'),
    fetchAll<Prod>((from, to) => db.from('products').select('id, sku, name, image_url, category')
      .eq('is_active', true).order('sku').order('id').range(from, to)).catch(() => [] as Prod[]),
  ])
  const listed = zones.filter((z) => z.active)
  return Response.json({
    // Only SKUs this kiosk holds (plus patches): empty colours stay off the sell screen.
    tiles: ptSellTiles(tiles, listed),
    zones: ptZones(listed),
    below_par: ptBelowPar(listed),
    returnable: pickReturnable(products, new Set(zones.filter((z) => z.active).map((z) => z.product_id)))
      .map((p) => ({ product_id: p.id, sku: p.sku, name: p.name, image_url: p.image_url, category: p.category ?? '' })),
    discounts: (discounts ?? []).map((d) => ({ id: d.id, label: d.label, type: d.type, params: d.params ?? {}, sort: d.sort })) as PosDiscount[],
    // Gift set: only kiosks with it switched on get the tile (Central Market gets null).
    // Gift sets need the PATCHES product (the set's patch line); without it the till shows no tile.
    gift_set: kiosk.gift_set_enabled && tiles.some((t) => t.unlimited && isPatchSku(t.sku)) ? giftSetConfigOf(kiosk) : null,
  })
}
