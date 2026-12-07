import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { loadCmZones } from '@/lib/cm/catalog'
import { isCmEligible } from '@/lib/cm/eligibility'
import { fetchAll } from '@/lib/cm/fetch-all'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'

export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  try {
    const [settings, allZones] = await Promise.all([
      db.from('cm_settings').select('location_id, baseline_at').eq('id', 1).single(),
      loadCmZones(db),
    ])
    // Collab, Special Patches and PATCHES never appear, even as inactive rows.
    const zones = allZones.filter((z) => isCmEligible(z.name, z.sku))
    if (settings.error) return dbError(settings.error)

    const levels = await fetchAll<{ product_id: string; quantity: number }>((a, b) =>
      db.from('location_stock')
        .select('product_id, quantity')
        .eq('location_id', settings.data.location_id)
        .order('product_id')
        .range(a, b))
    const total = new Map(levels.map((l) => [l.product_id, Number(l.quantity)]))

    const rows = zones.map((z) => {
      const locationTotal = total.get(z.product_id) ?? 0
      return {
        product_id: z.product_id,
        sku: z.sku,
        name: z.name,
        category: z.category,
        on_list: z.active,
        display: z.display,
        back: z.back,
        location_total: locationTotal,
        // Display + Back must equal the location total. False means the zones have drifted.
        reconciles: z.display + z.back === locationTotal,
        par: z.par,
        below_par_qty: z.active ? Math.max(0, z.par - z.display) : null,
      }
    })

    if (wantsCsv(request.nextUrl.searchParams)) {
      return csvDownload('cm-stock',
        ['sku', 'name', 'category', 'on_list', 'display', 'back', 'location_total', 'par', 'below_par_qty'],
        rows.map((r) => [r.sku, r.name, r.category, r.on_list, r.display, r.back, r.location_total, r.par, r.below_par_qty]))
    }

    return json({ live: settings.data.baseline_at != null, rows })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}

const parSchema = z.number().int().min(0).max(999)

const ParSchema = z.object({
  product_id: z.uuid().optional(),
  all: z.literal(true).optional(),
  par: parSchema,
})

/** Sets par (display target). One SKU, or every listed SKU with all: true. Never touches stock. */
export async function PATCH(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, ParSchema)
  if ('error' in body) return body.error
  const { product_id, all, par } = body.data
  if (Boolean(product_id) === Boolean(all)) return apiError('Send either product_id or all: true', 400)

  const now = new Date().toISOString()
  try {
    if (all) {
      const ids = (await loadCmZones(db)).filter((z) => z.active).map((z) => z.product_id)
      for (let i = 0; i < ids.length; i += 100) {
        const { error } = await db.from('cm_stock_zones')
          .update({ par_display: par, updated_at: now })
          .in('product_id', ids.slice(i, i + 100))
        if (error) return dbError(error)
      }
      return json({ ok: true, updated: ids.length, par })
    }

    const { data, error } = await db.from('cm_stock_zones')
      .update({ par_display: par, updated_at: now })
      .eq('product_id', product_id!)
      .select('product_id')
    if (error) return dbError(error)
    if (!data?.length) return apiError('That SKU is not on the Central Market stock list', 404)
    return json({ ok: true, updated: 1, par })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}

const AdjustSchema = z.object({
  product_id: z.uuid(),
  zone: z.enum(['display', 'back']),
  delta: z.number().int().min(-99_999).max(99_999).refine((n) => n !== 0, 'Quantity change must not be 0'),
  reason: z.string().trim().min(1, 'A reason is required').max(200),
})

/** Manual stock adjustment. The SQL function moves the zone and the location total together. */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth

  const body = await readBody(request, AdjustSchema)
  if ('error' in body) return body.error
  const { product_id, zone, delta, reason } = body.data

  const { data, error } = await db.rpc('cm_admin_adjust', {
    p_actor: user.id,
    p_product_id: product_id,
    p_zone: zone,
    p_delta: delta,
    p_reason: reason,
  })
  if (error) return dbError(error)
  return json(data ?? { ok: true })
}
