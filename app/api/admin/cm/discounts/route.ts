import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'
import { DISCOUNT_PARAM_SCHEMAS, DISCOUNT_TYPES, type CmDiscountType } from '@/lib/cm/discount-rules'

export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const { data, error } = await db.from('cm_discounts')
    .select('id, label, type, params, active, sort, created_at')
    .order('sort')
    .order('created_at')
    .order('id')
  if (error) return dbError(error)
  const rows = data ?? []

  if (wantsCsv(request.nextUrl.searchParams)) {
    return csvDownload('cm-discounts',
      ['label', 'type', 'params', 'sort', 'active'],
      rows.map((r) => [r.label, r.type, JSON.stringify(r.params), r.sort, r.active]))
  }
  return json({ rows })
}

const CreateSchema = z.object({
  label: z.string().trim().min(1, 'Label is required').max(60),
  type: z.enum(DISCOUNT_TYPES),
  params: z.record(z.string(), z.unknown()),
  sort: z.number().int().min(0).max(9999).optional(),
  active: z.boolean().optional(),
})

/** Checks params for a type and returns only the keys that type uses. */
function cleanParams(type: CmDiscountType, params: unknown): { ok: true; params: Record<string, unknown> } | { ok: false; message: string } {
  const parsed = DISCOUNT_PARAM_SCHEMAS[type].safeParse(params)
  if (!parsed.success) return { ok: false, message: `Check the ${type.replace(/_/g, ' ')} settings: ${parsed.error.issues[0]?.message ?? 'invalid value'}` }
  return { ok: true, params: parsed.data as Record<string, unknown> }
}

export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, CreateSchema)
  if ('error' in body) return body.error
  const { label, type, sort, active } = body.data

  const checked = cleanParams(type, body.data.params)
  if (!checked.ok) return apiError(checked.message, 400)

  const { data, error } = await db.from('cm_discounts')
    .insert({ label, type, params: checked.params, sort: sort ?? 0, active: active ?? true })
    .select('id, label, type, params, active, sort, created_at')
    .single()
  if (error) return dbError(error)
  return json(data, 201)
}

const UpdateSchema = z.object({
  id: z.uuid(),
  label: z.string().trim().min(1, 'Label is required').max(60).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  sort: z.number().int().min(0).max(9999).optional(),
  active: z.boolean().optional(),
})

/** Edits a discount. Discounts are never deleted: switch them off with active: false. */
export async function PATCH(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, UpdateSchema)
  if ('error' in body) return body.error
  const { id, label, params, sort, active } = body.data
  if ([label, params, sort, active].every((v) => v === undefined)) return apiError('Nothing to change', 400)

  const patch: Record<string, unknown> = {}
  if (label !== undefined) patch.label = label
  if (sort !== undefined) patch.sort = sort
  if (active !== undefined) patch.active = active
  if (params !== undefined) {
    const current = await db.from('cm_discounts').select('type').eq('id', id).maybeSingle()
    if (current.error) return dbError(current.error)
    if (!current.data) return apiError('Discount not found', 404)
    const checked = cleanParams(current.data.type as CmDiscountType, params)
    if (!checked.ok) return apiError(checked.message, 400)
    patch.params = checked.params
  }

  const { data, error } = await db.from('cm_discounts')
    .update(patch)
    .eq('id', id)
    .select('id, label, type, params, active, sort, created_at')
    .maybeSingle()
  if (error) return dbError(error)
  if (!data) return apiError('Discount not found', 404)
  return json(data)
}
