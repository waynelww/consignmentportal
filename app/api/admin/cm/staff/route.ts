import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'

/** Central Market PTs (separate from event part-timers). has_pin = a PIN is set; the PIN itself is never returned here. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const [staffRes, pinRes] = await Promise.all([
    db.from('cm_staff').select('id, name, phone, active').order('name').order('id'),
    db.from('cm_staff_pins').select('staff_id'),
  ])
  if (staffRes.error) return dbError(staffRes.error)
  if (pinRes.error) return dbError(pinRes.error)

  const withPin = new Set((pinRes.data ?? []).map((p) => p.staff_id as string))
  const rows = (staffRes.data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    phone: s.phone,
    active: s.active,
    has_pin: withPin.has(s.id),
  }))

  if (wantsCsv(request.nextUrl.searchParams)) {
    return csvDownload('cm-staff',
      ['name', 'phone', 'active', 'has_pin'],
      rows.map((r) => [r.name, r.phone, r.active, r.has_pin]))
  }
  return json({ rows })
}

const CreateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(60),
  phone: z.string().trim().max(30).nullish(),
})

export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, CreateSchema)
  if ('error' in body) return body.error

  const { data, error } = await db.from('cm_staff')
    .insert({ name: body.data.name, phone: body.data.phone || null })
    .select('id, name, phone, active')
    .single()
  if (error) return dbError(error)
  return json({ ...data, has_pin: false }, 201)
}

const UpdateSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Name is required').max(60).optional(),
  active: z.boolean().optional(),
})

export async function PATCH(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, UpdateSchema)
  if ('error' in body) return body.error
  const { id, name, active } = body.data
  if (name === undefined && active === undefined) return apiError('Nothing to change', 400)

  const patch: { name?: string; active?: boolean } = {}
  if (name !== undefined) patch.name = name
  if (active !== undefined) patch.active = active

  const { data, error } = await db.from('cm_staff').update(patch).eq('id', id).select('id, name, phone, active').maybeSingle()
  if (error) return dbError(error)
  if (!data) return apiError('PT not found', 404)
  return json(data)
}
