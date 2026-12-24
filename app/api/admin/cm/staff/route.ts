import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'
import { maskAccount } from '@/lib/cm/pt-pay'

// Bank details are admin only and shown masked (last 4) here: full numbers only on the
// PT pay payout list and its CSV. Never logged.
const COLS = 'id, name, phone, active, is_test, bank_name, bank_account_no'
type Row = { id: string; name: string; phone: string | null; active: boolean; is_test: boolean | null; bank_name: string | null; bank_account_no: string | null }
const view = (s: Row) => ({
  id: s.id, name: s.name, phone: s.phone, active: s.active, is_test: Boolean(s.is_test),
  bank_name: s.bank_name ?? '', bank_account: maskAccount(s.bank_account_no), has_bank: Boolean(s.bank_name?.trim() && s.bank_account_no?.trim()),
})

/** Central Market PTs (separate from event part-timers). has_pin = a PIN is set; the PIN itself is never returned here. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const [staffRes, pinRes] = await Promise.all([
    db.from('cm_staff').select(COLS).order('name').order('id'),
    db.from('cm_staff_pins').select('staff_id'),
  ])
  if (staffRes.error) return dbError(staffRes.error)
  if (pinRes.error) return dbError(pinRes.error)

  const withPin = new Set((pinRes.data ?? []).map((p) => p.staff_id as string))
  const rows = ((staffRes.data ?? []) as Row[]).map((s) => ({ ...view(s), has_pin: withPin.has(s.id) }))

  if (wantsCsv(request.nextUrl.searchParams)) {
    return csvDownload('cm-staff',
      ['name', 'phone', 'active', 'is_test', 'has_pin', 'bank_name', 'bank_account'],
      rows.map((r) => [r.name, r.phone, r.active, r.is_test, r.has_pin, r.bank_name, r.bank_account]))
  }
  return json({ rows })
}

const CreateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(60),
  phone: z.string().trim().max(30).nullish(),
  bank_name: z.string().trim().max(60).nullish(),
  bank_account_no: z.string().trim().max(34).regex(/^[0-9 -]*$/, 'Digits only').nullish(),
})

export async function POST(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, CreateSchema)
  if ('error' in body) return body.error

  const { data, error } = await db.from('cm_staff')
    .insert({
      name: body.data.name, phone: body.data.phone || null,
      bank_name: body.data.bank_name || null, bank_account_no: body.data.bank_account_no?.replace(/[\s-]/g, '') || null,
    })
    .select(COLS)
    .single()
  if (error) return dbError(error)
  return json({ ...view(data as Row), has_pin: false }, 201)
}

const UpdateSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Name is required').max(60).optional(),
  active: z.boolean().optional(),
  // Test PT: practises in the sandbox; their activity is kept out of every real report.
  is_test: z.boolean().optional(),
  // Used for "Send on WhatsApp" on the PIN dialog. Empty clears it.
  phone: z.string().trim().max(30).nullish(),
  // PT pay. Empty clears; left out keeps. The full number is never sent back.
  bank_name: z.string().trim().max(60).nullish(),
  bank_account_no: z.string().trim().max(34).regex(/^[0-9 -]*$/, 'Digits only').nullish(),
})

export async function PATCH(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const body = await readBody(request, UpdateSchema)
  if ('error' in body) return body.error
  const { id, name, active, is_test, phone, bank_name, bank_account_no } = body.data
  if (name === undefined && active === undefined && is_test === undefined && phone === undefined && bank_name === undefined && bank_account_no === undefined) return apiError('Nothing to change', 400)

  const patch: { name?: string; active?: boolean; is_test?: boolean; phone?: string | null; bank_name?: string | null; bank_account_no?: string | null } = {}
  if (bank_name !== undefined) patch.bank_name = bank_name || null
  if (bank_account_no !== undefined) patch.bank_account_no = bank_account_no?.replace(/[\s-]/g, '') || null
  if (name !== undefined) patch.name = name
  if (active !== undefined) patch.active = active
  if (is_test !== undefined) patch.is_test = is_test
  if (phone !== undefined) patch.phone = phone || null

  const { data, error } = await db.from('cm_staff').update(patch).eq('id', id).select(COLS).maybeSingle()
  if (error) return dbError(error)
  if (!data) return apiError('PT not found', 404)
  return json(view(data as Row))
}
