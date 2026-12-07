import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, dbError, json, readBody } from '@/lib/cm/admin-http'

export async function GET() {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const { data, error } = await db.from('cm_settings')
    .select('default_float, default_par, location_id, baseline_at, writeoff_flag_threshold, exchange_flag_threshold')
    .eq('id', 1)
    .single()
  if (error) return dbError(error)
  return json({
    default_float: Number(data.default_float),
    default_par: data.default_par,
    location_id: data.location_id,
    baseline_at: data.baseline_at,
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
 * Default float (opening cash for the day's first shift), default par for new SKUs, and the
 * write-off / exchange flag thresholds.
 */
export async function PUT(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, SettingsSchema)
  if ('error' in body) return body.error
  const update: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(body.data)) if (v !== undefined) update[k] = v
  if (Object.keys(update).length === 0) return apiError('Nothing to save', 400)
  update.updated_at = new Date().toISOString()

  const { data, error } = await db.from('cm_settings')
    .update(update)
    .eq('id', 1)
    .select('default_float, default_par, writeoff_flag_threshold, exchange_flag_threshold')
    .single()
  if (error) return dbError(error)
  return json({
    ok: true,
    default_float: Number(data.default_float),
    default_par: data.default_par,
    writeoff_flag_threshold: data.writeoff_flag_threshold,
    exchange_flag_threshold: data.exchange_flag_threshold,
  })
}
