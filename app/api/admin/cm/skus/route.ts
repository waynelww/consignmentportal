import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { isCmEligible } from '@/lib/cm/eligibility'
import { loadCmZones } from '@/lib/cm/catalog'
import { fetchAll } from '@/lib/cm/fetch-all'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'

/** Every active product that may be kiosk stock, with whether it is on this kiosk's list now. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  try {
    const [products, zones] = await Promise.all([
      fetchAll<{ id: string; sku: string; name: string; category: string | null; selling_price: number | string }>((a, b) =>
        db.from('products')
          .select('id, sku, name, category, selling_price')
          .eq('is_active', true)
          .order('sku')
          .order('id')
          .range(a, b)),
      loadCmZones(db, { kiosk: kiosk.id }),
    ])
    const onList = new Map(zones.map((z) => [z.product_id, z.active]))

    const rows = products
      .filter((p) => isCmEligible(p.name, p.sku))
      .map((p) => ({
        product_id: p.id,
        sku: p.sku,
        name: p.name,
        category: p.category ?? '',
        selling_price: Number(p.selling_price) || 0,
        on_list: onList.get(p.id) ?? false,
      }))
      .sort((a, b) => a.sku.localeCompare(b.sku))

    if (wantsCsv(request.nextUrl.searchParams)) {
      return csvDownload(`${kiosk.code}-skus`,
        ['sku', 'name', 'category', 'selling_price', 'on_list'],
        rows.map((r) => [r.sku, r.name, r.category, r.selling_price, r.on_list]))
    }
    return json({ rows })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}

const SkuSchema = z.object({ product_id: z.uuid(), on: z.boolean() })

/** Puts a SKU on or off this kiosk's list (each kiosk toggles its own). Off keeps the zone row, so its stock still reconciles. */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const body = await readBody(request, SkuSchema)
  if ('error' in body) return body.error
  const { product_id, on } = body.data

  try {
    const [productRes, zoneRes] = await Promise.all([
      db.from('products').select('id, sku, name, is_active').eq('id', product_id).maybeSingle(),
      db.from('cm_stock_zones').select('product_id').eq('kiosk_id', kiosk.id).eq('product_id', product_id).maybeSingle(),
    ])
    if (productRes.error) return dbError(productRes.error)
    if (zoneRes.error) return dbError(zoneRes.error)
    const product = productRes.data
    if (!product) return apiError('Product not found', 404)

    if (!on) {
      // Off: deactivate only. The row stays so its stock is still counted and reconciles.
      if (zoneRes.data) {
        const { error } = await db.from('cm_stock_zones')
          .update({ active: false, updated_at: new Date().toISOString() })
          .eq('kiosk_id', kiosk.id).eq('product_id', product_id)
        if (error) return dbError(error, kiosk.name)
      }
      return json({ ok: true, on_list: false })
    }

    if (!product.is_active || !isCmEligible(product.name, product.sku)) {
      return apiError(`That product cannot be sold at ${kiosk.name}.`, 400)
    }

    if (zoneRes.data) {
      const { error } = await db.from('cm_stock_zones')
        .update({ active: true, updated_at: new Date().toISOString() })
        .eq('kiosk_id', kiosk.id).eq('product_id', product_id)
      if (error) return dbError(error, kiosk.name)
      return json({ ok: true, on_list: true })
    }

    // New zone row. Stock arrives at the CM location through the trigger, which always
    // creates the zone first, so a missing row with stock on the location cannot happen.
    // If it somehow does, refuse rather than write stock by hand.
    const level = await db.from('location_stock')
      .select('quantity')
      .eq('location_id', kiosk.location_id)
      .eq('product_id', product_id)
      .maybeSingle()
    if ((level.data?.quantity ?? 0) > 0) {
      return apiError(`This SKU has stock at ${kiosk.name} but no stock zone. Ask the database owner to check it before turning it on.`, 409)
    }

    const { error } = await db.from('cm_stock_zones').insert({
      kiosk_id: kiosk.id,
      product_id,
      display_qty: 0,
      back_qty: 0,
      par_display: kiosk.default_par,
      active: true,
    })
    if (error) {
      // A concurrent insert (unique kiosk + product) is fine: just switch it on.
      if (error.message.includes('duplicate key')) {
        const retry = await db.from('cm_stock_zones')
          .update({ active: true, updated_at: new Date().toISOString() })
          .eq('kiosk_id', kiosk.id).eq('product_id', product_id)
        if (retry.error) return dbError(retry.error, kiosk.name)
        return json({ ok: true, on_list: true })
      }
      return dbError(error, kiosk.name)
    }
    return json({ ok: true, on_list: true })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
