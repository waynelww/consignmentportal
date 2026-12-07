import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { cmSession } from '@/lib/cm/session'
import { loadCmCatalog } from '@/lib/cm/catalog'
import type { PosDiscount } from '@/lib/pos/discounts'

export const dynamic = 'force-dynamic'

// GET — the tiles (DISPLAY quantities, photo + price), every zone row for the
// refill / count screens (par, back, display), and the active CM discounts.
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  if (!(await cmSession(req, db))) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })

  const [{ tiles, zones }, { data: discounts }] = await Promise.all([
    loadCmCatalog(db),
    db.from('cm_discounts').select('id, label, type, params, sort').eq('active', true).order('sort').order('label'),
  ])
  return Response.json({
    tiles,
    zones: zones.filter((z) => z.active),
    discounts: (discounts ?? []).map((d) => ({ id: d.id, label: d.label, type: d.type, params: d.params ?? {}, sort: d.sort })) as PosDiscount[],
  })
}
