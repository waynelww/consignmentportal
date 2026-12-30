import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { parseRange } from '@/lib/cm/range'
import { cmScope, cmScopeName } from '@/lib/cm/scope'
import { CM_PHOTO_BUCKET, flagByShift, totalsBy, writeoffReasonLabel } from '@/lib/cm/writeoffs'
import { signedPhotoUrls } from '@/lib/photos/server'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')

/**
 * Damaged-sock write-offs. ?from=&to= (business days) or ?shift_id= (one shift, any day).
 * Real rows only unless ?scope=test. Voided rows stay listed, marked, and are left out of
 * the totals and flags. Photos come back as short-lived signed URLs (private bucket).
 * Not sales: these never appear in any sales, cash/card/QR or discount figure.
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
    const { data: settings } = await db.from('cm_settings').select('writeoff_flag_threshold').eq('id', 1).maybeSingle()
    const threshold = Number(settings?.writeoff_flag_threshold ?? 2)

    const raw = await fetchAll<Record<string, unknown>>((a, b) => {
      let q = db.from('cm_writeoffs')
        .select('id, created_at, business_day, shift_id, staff_id, sku, name, qty, qty_taken, zone, reason, note, photo_path, offline, voided_at, void_reason, staff:cm_staff!staff_id(name), voider:profiles!voided_by(full_name)')
        .eq('kiosk_id', kiosk.id)
        .eq('is_test', test)
      if (shiftId) q = q.eq('shift_id', shiftId)
      else if (!('error' in range)) q = q.gte('business_day', range.from).lte('business_day', range.to)
      return q.order('created_at').order('id').range(a, b)
    })

    const rows = raw.map((r) => ({
      id: r.id as string,
      created_at: r.created_at as string,
      business_day: r.business_day as string,
      shift_id: r.shift_id as string,
      staff_id: r.staff_id as string,
      staff: nameOf(r.staff as Named),
      sku: r.sku as string,
      name: r.name as string,
      qty: Number(r.qty),
      qty_taken: Number(r.qty_taken),
      zone: r.zone as 'display' | 'back',
      reason: r.reason as string,
      reason_label: writeoffReasonLabel(r.reason as string),
      note: (r.note as string | null) ?? null,
      photo_path: r.photo_path as string,
      offline: Boolean(r.offline),
      voided_at: (r.voided_at as string | null) ?? null,
      void_reason: (r.void_reason as string | null) ?? null,
      voided_by: (() => { const v = r.voider as { full_name: string | null } | { full_name: string | null }[] | null; return (Array.isArray(v) ? v[0]?.full_name : v?.full_name) ?? null })(),
    }))

    const flags = flagByShift(rows, threshold).map((f) => ({
      ...f, staff: rows.find((r) => r.staff_id === f.staff_id)?.staff ?? '',
      business_day: rows.find((r) => r.shift_id === f.shift_id)?.business_day ?? '',
    }))
    const flagged = new Set(flags.map((f) => `${f.shift_id}|${f.staff_id}`))

    if (wantsCsv(sp)) {
      const name = shiftId ? `cm-writeoffs-shift-${shiftId.slice(0, 8)}` : `cm-writeoffs-${'error' in range ? '' : `${range.from}-to-${range.to}`}`
      return csvDownload(`${name}${test ? '-TEST' : ''}`,
        ['created_at', 'business_day', 'staff', 'shift_id', 'sku', 'name', 'qty', 'qty_taken', 'zone', 'reason', 'note',
          'offline', 'flagged', 'voided_at', 'void_reason', 'voided_by', 'photo_path'],
        rows.map((r) => [r.created_at, r.business_day, r.staff, r.shift_id, r.sku, r.name, r.qty, r.qty_taken, r.zone,
          r.reason_label, r.note, r.offline, flagged.has(`${r.shift_id}|${r.staff_id}`), r.voided_at, r.void_reason, r.voided_by, r.photo_path]))
    }

    const urls = await signedPhotoUrls(db, CM_PHOTO_BUCKET, rows.map((r) => r.photo_path))
    return json({
      scope: cmScopeName(test),
      from: 'error' in range ? null : range.from,
      to: 'error' in range ? null : range.to,
      threshold,
      rows: rows.map((r) => ({ ...r, photo_url: urls.get(r.photo_path) ?? null, flagged: flagged.has(`${r.shift_id}|${r.staff_id}`) })),
      totals: {
        pairs: rows.filter((r) => !r.voided_at).reduce((n, r) => n + r.qty, 0),
        records: rows.filter((r) => !r.voided_at).length,
        voided: rows.filter((r) => r.voided_at).length,
        by_pt: totalsBy(rows, (r) => r.staff, (r) => r.qty),
        by_reason: totalsBy(rows, (r) => r.reason_label, (r) => r.qty),
      },
      flags,
    })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
