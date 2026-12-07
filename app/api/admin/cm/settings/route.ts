import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { dbError, json, readBody } from '@/lib/cm/admin-http'

export async function GET() {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const { data, error } = await db.from('cm_settings')
    .select('default_float, default_par, location_id, baseline_at')
    .eq('id', 1)
    .single()
  if (error) return dbError(error)
  return json({
    default_float: Number(data.default_float),
    default_par: data.default_par,
    location_id: data.location_id,
    baseline_at: data.baseline_at,
  })
}

const SettingsSchema = z.object({
  default_float: z.number().min(0).max(99_999.99),
  default_par: z.number().int().min(0).max(999),
})

/** Default float (opening cash for the day's first shift) and default par for new SKUs. */
export async function PUT(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, SettingsSchema)
  if ('error' in body) return body.error

  const { data, error } = await db.from('cm_settings')
    .update({
      default_float: body.data.default_float,
      default_par: body.data.default_par,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1)
    .select('default_float, default_par')
    .single()
  if (error) return dbError(error)
  return json({ ok: true, default_float: Number(data.default_float), default_par: data.default_par })
}
