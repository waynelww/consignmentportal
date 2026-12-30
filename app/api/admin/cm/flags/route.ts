import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { apiError, csvDownload, dbError, json, readBody, wantsCsv } from '@/lib/cm/admin-http'
import { cmScope, cmScopeName } from '@/lib/cm/scope'

type One<T> = T | T[] | null
const pick = <T,>(v: One<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v)

/** Open flags: offline sales that ran past DISPLAY when they synced. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const test = cmScope(request.nextUrl.searchParams)
  const { data, error } = await db.from('cm_flags')
    .select('id, shortfall, created_at, products(sku, name), sale:cm_sales!inner(sale_no, business_day, shift_id)')
    .eq('kiosk_id', kiosk.id)
    .is('resolved_at', null)
    .eq('is_test', test)
    .order('created_at', { ascending: false })
    .order('id')
  if (error) return dbError(error, kiosk.name)

  const rows = (data ?? []).map((f) => {
    const sale = pick(f.sale as One<{ sale_no: number; business_day: string; shift_id: string }>)
    const product = pick(f.products as One<{ sku: string; name: string }>)
    return {
      id: f.id,
      sale_no: sale?.sale_no ?? null,
      business_day: sale?.business_day ?? null,
      shift_id: sale?.shift_id ?? null,
      sku: product?.sku ?? '',
      name: product?.name ?? '',
      shortfall: f.shortfall,
      created_at: f.created_at,
    }
  })

  if (wantsCsv(request.nextUrl.searchParams)) {
    return csvDownload('cm-open-flags',
      ['business_day', 'sale_no', 'sku', 'name', 'shortfall', 'created_at'],
      rows.map((r) => [r.business_day, r.sale_no, r.sku, r.name, r.shortfall, r.created_at]))
  }
  return json({ scope: cmScopeName(test), rows })
}

const ResolveSchema = z.object({ id: z.uuid() })

/** Marks a flag resolved (the admin has checked the shortfall). */
export async function POST(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const body = await readBody(request, ResolveSchema)
  if ('error' in body) return body.error

  const { data, error } = await db.from('cm_flags')
    .update({ resolved_at: new Date().toISOString() })
    .eq('id', body.data.id)
    .eq('kiosk_id', kiosk.id)
    .is('resolved_at', null)
    .select('id')
  if (error) return dbError(error, kiosk.name)
  if (!data?.length) return apiError('Flag not found or already resolved', 404)
  return json({ ok: true })
}
