import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { apiError, dbError, json, readBody } from '@/lib/cm/admin-http'
import { GIFT_PATCH_MAX, GIFT_SET_BUNDLE } from '@/lib/cm/pricing'
import { toSen } from '@/lib/cm/money'

export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  // Float, par, location and go-live are per kiosk (cm_kiosks). The two flag thresholds are
  // global and stay in cm_settings.
  const { data, error } = await db.from('cm_settings')
    .select('writeoff_flag_threshold, exchange_flag_threshold')
    .eq('id', 1)
    .single()
  if (error) return dbError(error, kiosk.name)
  return json({
    kiosk: { code: kiosk.code, name: kiosk.name },
    default_float: Number(kiosk.default_float),
    default_par: kiosk.default_par,
    location_id: kiosk.location_id,
    baseline_at: kiosk.baseline_at,
    till_start: kiosk.till_start,
    writeoff_flag_threshold: data.writeoff_flag_threshold,
    exchange_flag_threshold: data.exchange_flag_threshold,
    gift_set_enabled: kiosk.gift_set_enabled,
    gift_set_price: kiosk.gift_set_price,
    gift_set_bundle_price: kiosk.gift_set_bundle_price,
    gift_set_patches: kiosk.gift_set_patches,
  })
}

// Each field is optional so one screen can save its own settings without the others.
const SettingsSchema = z.object({
  default_float: z.number().min(0).max(99_999.99).optional(),
  default_par: z.number().int().min(0).max(999).optional(),
  // Flag a PT with MORE than this many write-offs / exchanges in one shift.
  writeoff_flag_threshold: z.number().int().min(0).max(99).optional(),
  exchange_flag_threshold: z.number().int().min(0).max(99).optional(),
  // Gift set (per kiosk): on/off, set price, 3-set price, the patch designs the till shows.
  gift_set_enabled: z.boolean().optional(),
  gift_set_price: z.number().positive().max(9_999.99).optional(),
  gift_set_bundle_price: z.number().positive().max(29_999.97).optional(),
  gift_set_patches: z.array(z.string().max(GIFT_PATCH_MAX)).max(60).optional(),
})

/**
 * This kiosk's default float (opening cash for the day's first shift) and default par for new
 * SKUs, and the global write-off / exchange flag thresholds (shared by every kiosk).
 */
export async function PUT(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const body = await readBody(request, SettingsSchema)
  if ('error' in body) return body.error
  const { default_float, default_par, writeoff_flag_threshold, exchange_flag_threshold } = body.data
  const kioskUpdate: Record<string, unknown> = {}
  if (default_float !== undefined) kioskUpdate.default_float = default_float
  if (default_par !== undefined) kioskUpdate.default_par = default_par
  const g = body.data
  if (g.gift_set_enabled !== undefined) kioskUpdate.gift_set_enabled = g.gift_set_enabled
  if (g.gift_set_price !== undefined) kioskUpdate.gift_set_price = g.gift_set_price
  if (g.gift_set_bundle_price !== undefined) kioskUpdate.gift_set_bundle_price = g.gift_set_bundle_price
  if (g.gift_set_patches !== undefined) {
    const seen = new Set<string>()
    kioskUpdate.gift_set_patches = g.gift_set_patches.map((p) => p.trim().replace(/\s+/g, ' '))
      .filter((p) => p && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()))
  }
  if (g.gift_set_price !== undefined || g.gift_set_bundle_price !== undefined) {
    const price = toSen(g.gift_set_price ?? kiosk.gift_set_price)
    const bundle = toSen(g.gift_set_bundle_price ?? kiosk.gift_set_bundle_price)
    if (bundle > GIFT_SET_BUNDLE * price) return apiError(`The ${GIFT_SET_BUNDLE}-set price cannot be more than ${GIFT_SET_BUNDLE} single sets.`, 400)
  }
  const globalUpdate: Record<string, unknown> = {}
  if (writeoff_flag_threshold !== undefined) globalUpdate.writeoff_flag_threshold = writeoff_flag_threshold
  if (exchange_flag_threshold !== undefined) globalUpdate.exchange_flag_threshold = exchange_flag_threshold
  if (Object.keys(kioskUpdate).length === 0 && Object.keys(globalUpdate).length === 0) return apiError('Nothing to save', 400)
  const now = new Date().toISOString()

  let k: Record<string, unknown> = {
    default_float: kiosk.default_float, default_par: kiosk.default_par, gift_set_enabled: kiosk.gift_set_enabled,
    gift_set_price: kiosk.gift_set_price, gift_set_bundle_price: kiosk.gift_set_bundle_price, gift_set_patches: kiosk.gift_set_patches,
  }
  if (Object.keys(kioskUpdate).length > 0) {
    const { data, error } = await db.from('cm_kiosks')
      .update({ ...kioskUpdate, updated_at: now })
      .eq('id', kiosk.id)
      .select('default_float, default_par, gift_set_enabled, gift_set_price, gift_set_bundle_price, gift_set_patches')
      .single()
    if (error) return dbError(error, kiosk.name)
    k = data
  }
  const gl = Object.keys(globalUpdate).length > 0
    ? await db.from('cm_settings').update({ ...globalUpdate, updated_at: now }).eq('id', 1)
      .select('writeoff_flag_threshold, exchange_flag_threshold').single()
    : await db.from('cm_settings').select('writeoff_flag_threshold, exchange_flag_threshold').eq('id', 1).single()
  if (gl.error) return dbError(gl.error, kiosk.name)
  return json({
    ok: true,
    default_float: Number(k.default_float),
    default_par: k.default_par,
    writeoff_flag_threshold: gl.data.writeoff_flag_threshold,
    exchange_flag_threshold: gl.data.exchange_flag_threshold,
    gift_set_enabled: k.gift_set_enabled === true,
    gift_set_price: Number(k.gift_set_price),
    gift_set_bundle_price: Number(k.gift_set_bundle_price),
    gift_set_patches: (k.gift_set_patches as string[] | null) ?? [],
  })
}
