import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { apiError, dbError, json, readBody } from '@/lib/cm/admin-http'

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
  })
}

// Each field is optional so one screen can save its own settings without the others.
const SettingsSchema = z.object({
  default_float: z.number().min(0).max(99_999.99).optional(),
  default_par: z.number().int().min(0).max(999).optional(),
  // Flag a PT with MORE than this many write-offs / exchanges in one shift.
  writeoff_flag_threshold: z.number().int().min(0).max(99).optional(),
  exchange_flag_threshold: z.number().int().min(0).max(99).optional(),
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
  const globalUpdate: Record<string, unknown> = {}
  if (writeoff_flag_threshold !== undefined) globalUpdate.writeoff_flag_threshold = writeoff_flag_threshold
  if (exchange_flag_threshold !== undefined) globalUpdate.exchange_flag_threshold = exchange_flag_threshold
  if (Object.keys(kioskUpdate).length === 0 && Object.keys(globalUpdate).length === 0) return apiError('Nothing to save', 400)
  const now = new Date().toISOString()

  let k = { default_float: kiosk.default_float, default_par: kiosk.default_par }
  if (Object.keys(kioskUpdate).length > 0) {
    const { data, error } = await db.from('cm_kiosks')
      .update({ ...kioskUpdate, updated_at: now })
      .eq('id', kiosk.id)
      .select('default_float, default_par')
      .single()
    if (error) return dbError(error, kiosk.name)
    k = data
  }
  const g = Object.keys(globalUpdate).length > 0
    ? await db.from('cm_settings').update({ ...globalUpdate, updated_at: now }).eq('id', 1)
      .select('writeoff_flag_threshold, exchange_flag_threshold').single()
    : await db.from('cm_settings').select('writeoff_flag_threshold, exchange_flag_threshold').eq('id', 1).single()
  if (g.error) return dbError(g.error, kiosk.name)
  return json({
    ok: true,
    default_float: Number(k.default_float),
    default_par: k.default_par,
    writeoff_flag_threshold: g.data.writeoff_flag_threshold,
    exchange_flag_threshold: g.data.exchange_flag_threshold,
  })
}
