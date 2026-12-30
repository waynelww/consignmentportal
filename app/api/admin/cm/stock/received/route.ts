import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { cmBusinessDay } from '@/lib/cm/day'
import { fetchAll } from '@/lib/cm/fetch-all'
import { CM_ADD_REASON, CM_REMOVE_PREFIX } from '@/lib/cm/stock-move'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { kioskShort } from '@/lib/cm/kiosks'
import { klDayEnd, klDayStart, parseRange } from '@/lib/cm/range'

type Kind = 'office' | 'added' | 'removed'

interface TransferRow {
  id: string; quantity: number; reason: string | null; created_at: string
  products: { sku: string; name: string } | { sku: string; name: string }[] | null
}

/**
 * "Stock added" report for one kiosk: Office -> kiosk transfers (history), plus the add and
 * remove rows made from <kiosk> → Stock. Office is only read for this
 * history list; nothing here writes to it.
 */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const sp = request.nextUrl.searchParams
  const range = parseRange(sp)
  if ('error' in range) return json({ error: range.error }, 400)
  const { from, to } = range

  try {
    const office = await db.from('stock_locations').select('id').eq('type', 'office').limit(1).maybeSingle()
    if (office.error) return dbError(office.error)
    if (!office.data) return json({ error: 'No Office location found' }, 404)

    const cmId = kiosk.location_id
    const officeId = office.data.id as string
    const since = klDayStart(from)
    const until = klDayEnd(to)
    const cols = 'id, quantity, reason, created_at, products(sku, name)'

    const [officeRows, addedRows, removedRows] = await Promise.all([
      fetchAll<TransferRow>((a, b) =>
        db.from('stock_transfers').select(cols)
          .eq('from_location_id', officeId).eq('to_location_id', cmId)
          .gte('created_at', since).lt('created_at', until)
          .order('created_at').order('id').range(a, b)),
      fetchAll<TransferRow>((a, b) =>
        db.from('stock_transfers').select(cols)
          .is('from_location_id', null).eq('to_location_id', cmId).eq('reason', CM_ADD_REASON)
          .gte('created_at', since).lt('created_at', until)
          .order('created_at').order('id').range(a, b)),
      fetchAll<TransferRow>((a, b) =>
        db.from('stock_transfers').select(cols)
          .eq('from_location_id', cmId).is('to_location_id', null).like('reason', `${CM_REMOVE_PREFIX}%`)
          .gte('created_at', since).lt('created_at', until)
          .order('created_at').order('id').range(a, b)),
    ])

    const tagged: { kind: Kind; t: TransferRow }[] = [
      ...officeRows.map((t) => ({ kind: 'office' as const, t })),
      ...addedRows.map((t) => ({ kind: 'added' as const, t })),
      ...removedRows.map((t) => ({ kind: 'removed' as const, t })),
    ].sort((a, b) => a.t.created_at.localeCompare(b.t.created_at) || a.t.id.localeCompare(b.t.id))

    const rows = tagged.map(({ kind, t }) => {
      const p = Array.isArray(t.products) ? t.products[0] : t.products
      return {
        id: t.id,
        date: cmBusinessDay(new Date(t.created_at)),
        type: kind,
        sku: p?.sku ?? '',
        name: p?.name ?? '',
        qty: Number(t.quantity),
        reason: t.reason ?? '',
      }
    })

    if (wantsCsv(sp)) {
      return csvDownload(`${kiosk.code}-stock-added-${from}-to-${to}`,
        ['date', 'type', 'sku', 'name', 'qty', 'reason'],
        rows.map((r) => [r.date, typeLabel(r.type, kioskShort(kiosk.code)), r.sku, r.name, r.qty, r.reason]))
    }
    return json({ from, to, rows, today: cmBusinessDay() })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}

const typeLabel = (kind: Kind, k: string): string =>
  kind === 'office' ? `Office to ${k}` : kind === 'added' ? `${k} added` : `${k} removed`
