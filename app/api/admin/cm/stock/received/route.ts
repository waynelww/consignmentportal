import { type NextRequest } from 'next/server'
import { requireCmAdmin } from '@/lib/cm/auth'
import { cmBusinessDay } from '@/lib/cm/day'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { klDayEnd, klDayStart, parseRange } from '@/lib/cm/range'

/** Stock moved from the Office location into the Central Market location. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth

  const sp = request.nextUrl.searchParams
  const range = parseRange(sp)
  if ('error' in range) return json({ error: range.error }, 400)
  const { from, to } = range

  try {
    const [settings, office] = await Promise.all([
      db.from('cm_settings').select('location_id').eq('id', 1).single(),
      db.from('stock_locations').select('id').eq('type', 'office').limit(1).maybeSingle(),
    ])
    if (settings.error) return dbError(settings.error)
    if (office.error) return dbError(office.error)
    if (!office.data) return json({ error: 'No Office location found' }, 404)

    const transfers = await fetchAll<{
      id: string; quantity: number; reason: string | null; created_at: string
      products: { sku: string; name: string } | { sku: string; name: string }[] | null
    }>((a, b) =>
      db.from('stock_transfers')
        .select('id, quantity, reason, created_at, products(sku, name)')
        .eq('from_location_id', office.data!.id)
        .eq('to_location_id', settings.data.location_id)
        .gte('created_at', klDayStart(from))
        .lt('created_at', klDayEnd(to))
        .order('created_at')
        .order('id')
        .range(a, b))

    const rows = transfers.map((t) => {
      const p = Array.isArray(t.products) ? t.products[0] : t.products
      return {
        id: t.id,
        date: cmBusinessDay(new Date(t.created_at)),
        sku: p?.sku ?? '',
        name: p?.name ?? '',
        qty: Number(t.quantity),
        reason: t.reason ?? '',
      }
    })

    if (wantsCsv(sp)) {
      return csvDownload(`cm-received-from-office-${from}-to-${to}`,
        ['date', 'sku', 'name', 'qty', 'reason'],
        rows.map((r) => [r.date, r.sku, r.name, r.qty, r.reason]))
    }
    return json({ from, to, rows, today: cmBusinessDay() })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
