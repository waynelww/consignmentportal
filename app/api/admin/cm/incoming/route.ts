import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { parseRange } from '@/lib/cm/range'
import { cmScope, cmScopeName } from '@/lib/cm/scope'
import { CM_PHOTO_BUCKET } from '@/lib/cm/writeoffs'
import { buildRestockMessage, sourceLabel, type IncomingSource } from '@/lib/cm/incoming'
import { signedPhotoUrls } from '@/lib/photos/server'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')
type Voider = { full_name: string | null } | { full_name: string | null }[] | null
const voiderOf = (v: Voider) => (Array.isArray(v) ? v[0]?.full_name : v?.full_name) ?? null

/**
 * Restock counts (deliveries the PT counted into CM BACK). ?from=&to= (business days) or
 * ?shift_id= (one shift). Real rows only unless ?scope=test. Voided rows stay listed, marked,
 * and are left out of the totals. Photos (optional) are short-lived signed URLs.
 * "From Office / an event" is a label only: no Office or event stock was moved.
 */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const sp = request.nextUrl.searchParams
  const test = cmScope(sp)
  const shiftId = sp.get('shift_id')
  const range = parseRange(sp)
  if (!shiftId && 'error' in range) return json({ error: range.error }, 400)

  try {
    const raw = await fetchAll<Record<string, unknown>>((a, b) => {
      let q = db.from('cm_incoming')
        .select('id, created_at, business_day, shift_id, staff_id, source, event_id, event_name, note, photo_path, total_pairs, voided_at, void_reason, staff:cm_staff!staff_id(name), voider:profiles!voided_by(full_name), items:cm_incoming_items(product_id, sku, name, qty)')
        .eq('kiosk_id', kiosk.id)
        .eq('mode', test ? 'test' : 'real')
      if (shiftId) q = q.eq('shift_id', shiftId)
      else if (!('error' in range)) q = q.gte('business_day', range.from).lte('business_day', range.to)
      return q.order('created_at').order('id').range(a, b)
    })

    const rows = raw.map((r) => {
      const source = r.source as IncomingSource
      const items = ((r.items as { product_id: string; sku: string; name: string; qty: number }[] | null) ?? [])
        .map((i) => ({ product_id: i.product_id, sku: i.sku, name: i.name, qty: Number(i.qty) }))
        .sort((x, y) => x.sku.localeCompare(y.sku))
      const staff = nameOf(r.staff as Named)
      const note = (r.note as string | null) ?? null
      const eventName = (r.event_name as string | null) ?? null
      return {
        id: r.id as string,
        created_at: r.created_at as string,
        business_day: r.business_day as string,
        shift_id: r.shift_id as string,
        staff_id: r.staff_id as string,
        staff,
        source,
        event_id: (r.event_id as string | null) ?? null,
        event_name: eventName,
        note,
        from_label: sourceLabel(source, eventName, note),
        photo_path: (r.photo_path as string | null) ?? null,
        total_pairs: Number(r.total_pairs),
        items,
        voided_at: (r.voided_at as string | null) ?? null,
        void_reason: (r.void_reason as string | null) ?? null,
        voided_by: voiderOf(r.voider as Voider),
        message: buildRestockMessage({ businessDay: r.business_day as string, source, eventName, note, lines: items, ptName: staff, kioskName: kiosk.name, test }),
      }
    })

    if (wantsCsv(sp)) {
      const name = shiftId ? `cm-restock-shift-${shiftId.slice(0, 8)}` : `cm-restock-${'error' in range ? '' : `${range.from}-to-${range.to}`}`
      // One line per SKU, so the file sums cleanly.
      return csvDownload(`${name}${test ? '-TEST' : ''}`,
        ['created_at', 'business_day', 'staff', 'shift_id', 'from', 'record_id', 'sku', 'name', 'qty', 'record_total_pairs', 'voided_at', 'void_reason', 'voided_by'],
        rows.flatMap((r) => r.items.map((i) => [r.created_at, r.business_day, r.staff, r.shift_id, r.from_label, r.id, i.sku, i.name, i.qty,
          r.total_pairs, r.voided_at, r.void_reason, r.voided_by])))
    }

    const urls = await signedPhotoUrls(db, CM_PHOTO_BUCKET, rows.map((r) => r.photo_path).filter((p): p is string => Boolean(p)))
    const live = rows.filter((r) => !r.voided_at)
    const bySource = new Map<string, { key: string; records: number; pairs: number }>()
    for (const r of live) {
      const k = r.source === 'event' ? 'Past event' : r.source === 'office' ? 'Office' : 'Other'
      const t = bySource.get(k) ?? { key: k, records: 0, pairs: 0 }
      t.records += 1
      t.pairs += r.total_pairs
      bySource.set(k, t)
    }
    return json({
      scope: cmScopeName(test),
      from: 'error' in range ? null : range.from,
      to: 'error' in range ? null : range.to,
      rows: rows.map(({ photo_path, ...r }) => ({ ...r, photo_url: photo_path ? urls.get(photo_path) ?? null : null })),
      totals: {
        pairs: live.reduce((n, r) => n + r.total_pairs, 0),
        records: live.length,
        voided: rows.length - live.length,
        by_source: [...bySource.values()].sort((a, b) => b.pairs - a.pairs),
      },
    })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
