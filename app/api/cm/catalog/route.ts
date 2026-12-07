import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { cmDevicePts } from '@/lib/cm/session'
import { loadCmCatalog } from '@/lib/cm/catalog'
import { ptBelowPar, ptTiles, ptZones } from '@/lib/cm/pt-view'
import type { PosDiscount } from '@/lib/pos/discounts'

export const dynamic = 'force-dynamic'

// GET — what a PT's screens need: tiles (photo, price, in stock yes/no), the SKUs on
// the list (count screens), the SKUs below par (which to top up, no quantities), and
// the active discounts. No DISPLAY or BACK quantities leave the server.
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const pts = await cmDevicePts(req, db)
  if (pts.length === 0) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })

  const [{ tiles, zones }, { data: discounts }] = await Promise.all([
    loadCmCatalog(db, { test: pts.some((p) => p.is_test) }),
    db.from('cm_discounts').select('id, label, type, params, sort').eq('active', true).order('sort').order('label'),
  ])
  const listed = zones.filter((z) => z.active)
  return Response.json({
    tiles: ptTiles(tiles),
    zones: ptZones(listed),
    below_par: ptBelowPar(listed),
    discounts: (discounts ?? []).map((d) => ({ id: d.id, label: d.label, type: d.type, params: d.params ?? {}, sort: d.sort })) as PosDiscount[],
  })
}
