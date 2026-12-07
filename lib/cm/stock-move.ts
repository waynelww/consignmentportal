// Admin "Add stock" / "Remove stock" for the Central Market location.
//
// Office (HQ) is never read or written here. Adding is from = NULL (stock entering
// the system) to the CM location, so the existing trigger cm_location_sync puts it
// into BACK. Removing is from the CM location to = NULL and is refused when BACK
// cannot cover it. Both go through transferStock, the shared stock write path, so
// every change is logged in stock_transfers.
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { transferStock } from '@/lib/inventory/transfer-stock'
import { apiError, dbError, json } from './admin-http'
import { loadCmZones } from './catalog'
import { isCmEligible } from './eligibility'

/** Reason written on every CM add row. The stock report filters on this exact text. */
export const CM_ADD_REASON = 'CM stock added'
/** Prefix on every CM remove row. The stock report filters on it. */
export const CM_REMOVE_PREFIX = 'CM stock removed: '

export const CmItemsSchema = z.object({
  items: z.array(z.object({
    product_id: z.uuid(),
    quantity: z.number().int().min(1).max(99_999),
  })).min(1).max(500),
})

export const CmRemoveSchema = CmItemsSchema.extend({
  reason: z.string().trim().min(1, 'A reason is required').max(200),
})

/**
 * Applies the lines one by one. Returns `done` (product ids applied) so the page can
 * drop those lines and a retry never applies them twice. 207 = partly done.
 */
export async function moveCmStock(
  db: SupabaseClient,
  actorId: string,
  mode: 'add' | 'remove',
  items: { product_id: string; quantity: number }[],
  reason?: string,
): Promise<Response> {
  const settings = await db.from('cm_settings').select('location_id, baseline_at').eq('id', 1).single()
  if (settings.error) return dbError(settings.error)
  if (settings.data.baseline_at == null) {
    return apiError('Central Market is not live yet: the go-live opening count has not been confirmed.', 409)
  }
  const locationId = settings.data.location_id as string

  // Only SKUs on the CM list (active zone rows) can be moved.
  const listed = new Set(
    (await loadCmZones(db))
      .filter((z) => z.active && isCmEligible(z.name, z.sku))
      .map((z) => z.product_id),
  )

  // Merge repeated SKUs so a pasted list with duplicates is one ledger row each.
  const qtyByProduct = new Map<string, number>()
  for (const i of items) qtyByProduct.set(i.product_id, (qtyByProduct.get(i.product_id) ?? 0) + i.quantity)

  const { data: products, error: pErr } = await db.from('products').select('id, sku').in('id', [...qtyByProduct.keys()])
  if (pErr) return dbError(pErr)
  const skuOf = new Map((products ?? []).map((p) => [p.id as string, p.sku as string]))

  const done: string[] = []
  const failures: string[] = []

  for (const [productId, quantity] of qtyByProduct) {
    const label = skuOf.get(productId) ?? productId
    if (!listed.has(productId)) {
      failures.push(`${label}: not on the Central Market stock list`)
      continue
    }
    const result = await transferStock({
      productId,
      quantity,
      fromLocationId: mode === 'add' ? null : locationId,
      toLocationId: mode === 'add' ? locationId : null,
      reason: mode === 'add' ? CM_ADD_REASON : `${CM_REMOVE_PREFIX}${reason ?? ''}`,
      createdBy: actorId,
    })
    if ('error' in result) failures.push(`${label}: ${result.error}`)
    else done.push(productId)
  }

  if (failures.length > 0) {
    return json({
      error: mode === 'add' ? 'Some items could not be added' : 'Some items could not be removed',
      details: failures,
      done,
    }, done.length > 0 ? 207 : 400)
  }
  return json({ success: true, done })
}
