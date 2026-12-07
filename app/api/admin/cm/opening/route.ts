import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { loadCmZones } from '@/lib/cm/catalog'
import { isCmEligible } from '@/lib/cm/eligibility'
import { fetchAll } from '@/lib/cm/fetch-all'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'

/** Go-live opening count: every eligible zone row (listed or not), and the confirm that runs once. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  try {
    const [settings, allZones] = await Promise.all([
      db.from('cm_settings').select('location_id, baseline_at').eq('id', 1).single(),
      loadCmZones(db),
    ])
    const zones = allZones.filter((z) => isCmEligible(z.name, z.sku))
    if (settings.error) return dbError(settings.error)

    const levels = await fetchAll<{ product_id: string; quantity: number }>((a, b) =>
      db.from('location_stock')
        .select('product_id, quantity')
        .eq('location_id', settings.data.location_id)
        .order('product_id')
        .range(a, b))
    const total = new Map(levels.map((l) => [l.product_id, Number(l.quantity)]))

    const rows = zones.map((z) => ({
      product_id: z.product_id,
      sku: z.sku,
      name: z.name,
      category: z.category,
      on_list: z.active,
      xcms_qty: total.get(z.product_id) ?? 0,
      display: z.display,
      back: z.back,
    }))

    if (wantsCsv(request.nextUrl.searchParams)) {
      return csvDownload('cm-opening-count',
        ['sku', 'name', 'category', 'on_list', 'xcms_qty', 'display', 'back'],
        rows.map((r) => [r.sku, r.name, r.category, r.on_list, r.xcms_qty, r.display, r.back]))
    }
    return json({ live: settings.data.baseline_at != null, baseline_at: settings.data.baseline_at, rows })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}

const OpeningSchema = z.object({
  rows: z.array(z.object({
    product_id: z.uuid(),
    display: z.number().int().min(0).max(999_999),
    back: z.number().int().min(0).max(999_999),
  })).min(1, 'Count every SKU on the list'),
})

/** Confirms the go-live opening count. The SQL refuses it once baseline_at is set. */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth

  const body = await readBody(request, OpeningSchema)
  if ('error' in body) return body.error
  const rows = body.data.rows

  if (new Set(rows.map((r) => r.product_id)).size !== rows.length) {
    return apiError('Each SKU can appear only once in the count', 400)
  }

  try {
    // Already confirmed: say so before the coverage check, so the message is the real reason.
    const settings = await db.from('cm_settings').select('baseline_at').eq('id', 1).single()
    if (settings.error) return dbError(settings.error)
    if (settings.data.baseline_at) return apiError('The go-live opening count is already confirmed.', 409)

    const onList = (await loadCmZones(db)).filter((z) => z.active).map((z) => z.product_id)
    const counted = new Set(rows.map((r) => r.product_id))
    const missing = onList.filter((id) => !counted.has(id)).length
    if (missing > 0) return apiError(`${missing} SKU${missing === 1 ? '' : 's'} on the list ${missing === 1 ? 'has' : 'have'} no count yet`, 400)

    const { data, error } = await db.rpc('cm_confirm_opening', { p_actor: user.id, p_rows: rows })
    if (error) return dbError(error)
    return json(data ?? { ok: true })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
