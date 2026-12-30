import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { cmBusinessDay } from '@/lib/cm/day'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { klDayEnd, klDayStart, parseRange } from '@/lib/cm/range'
import { cmScope, cmScopeName } from '@/lib/cm/scope'

type Named<T> = T | T[] | null
const first = <T,>(v: Named<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v)

/** Refill history: BACK -> DISPLAY moves, one row per SKU per refill batch. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const sp = request.nextUrl.searchParams
  const range = parseRange(sp)
  if ('error' in range) return json({ error: range.error }, 400)
  const { from, to } = range
  const test = cmScope(sp)

  try {
    const refills = await fetchAll<{
      id: string; client_id: string; shift_id: string; qty: number; created_at: string
      products: Named<{ sku: string; name: string }>
      staff: Named<{ name: string }>
    }>((a, b) =>
      db.from('cm_refills')
        .select('id, client_id, shift_id, qty, created_at, products(sku, name), staff:cm_staff!staff_id(name)')
        .eq('kiosk_id', kiosk.id)
        .eq('is_test', test)
        .gte('created_at', klDayStart(from))
        .lt('created_at', klDayEnd(to))
        .order('created_at')
        .order('id')
        .range(a, b))

    const rows = refills.map((r) => ({
      id: r.id,
      date: cmBusinessDay(new Date(r.created_at)),
      created_at: r.created_at,
      staff: first(r.staff)?.name ?? '',
      sku: first(r.products)?.sku ?? '',
      name: first(r.products)?.name ?? '',
      qty: Number(r.qty),
      client_id: r.client_id,
      shift_id: r.shift_id,
    }))

    if (wantsCsv(sp)) {
      return csvDownload(`cm-refills-${from}-to-${to}`,
        ['date', 'staff', 'sku', 'qty', 'client_id', 'shift_id'],
        rows.map((r) => [r.date, r.staff, r.sku, r.qty, r.client_id, r.shift_id]))
    }
    return json({ scope: cmScopeName(test), from, to, rows })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
