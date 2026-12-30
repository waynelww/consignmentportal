import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { cmScope } from '@/lib/cm/scope'
import { CM_PHOTO_BUCKET } from '@/lib/cm/writeoffs'
import { PARKED_KIND_LABEL, PARKED_REFUSAL_LABEL, canApplyParked, parkedProductIds, type ParkedKind } from '@/lib/cm/parked'
import { signedPhotoUrls } from '@/lib/photos/server'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')
type Profile = { full_name: string | null } | { full_name: string | null }[] | null
const profileName = (p: Profile) => (Array.isArray(p) ? p[0]?.full_name : p?.full_name) ?? null

/**
 * Parked sync items: queued till actions the server could never accept (their shift closed or
 * was wiped, or the PT / mode no longer fit). Real rows only unless ?scope=test. Every row is
 * kept for the record: parked, applied (with the shift it went to) and discarded (with the note).
 * Also returns the shift open now in this mode, which is where Apply would put an item.
 */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth
  const sp = request.nextUrl.searchParams
  const test = cmScope(sp)

  try {
    const raw = await fetchAll<Record<string, unknown>>((a, b) => db.from('cm_parked_items')
      .select('id, client_id, kind, payload, summary, staff_id, original_shift_id, refusal_code, refusal_message, device_label, is_test, made_at, parked_at, status, resolved_at, resolve_note, applied_shift_id, staff:cm_staff!staff_id(name), resolver:profiles!resolved_by(full_name)')
      .eq('kiosk_id', kiosk.id)
      .eq('is_test', test)
      .order('parked_at', { ascending: false }).order('id').range(a, b))

    const productIds = [...new Set(raw.flatMap((r) => parkedProductIds(r.payload as Record<string, unknown>)))]
    const shiftIds = [...new Set(raw.flatMap((r) => [r.original_shift_id, r.applied_shift_id]).filter((x): x is string => typeof x === 'string'))]
    const [products, shifts, open] = await Promise.all([
      productIds.length ? db.from('products').select('id, sku, name').in('id', productIds) : Promise.resolve({ data: [] as { id: string; sku: string; name: string }[] }),
      shiftIds.length ? db.from('cm_shifts').select('id, business_day, status, started_at, ended_at, staff:cm_staff!staff_id(name)').in('id', shiftIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      db.from('cm_shifts').select('id, business_day, started_at, staff:cm_staff!staff_id(name)').eq('kiosk_id', kiosk.id).eq('status', 'open').eq('is_test', test)
        .order('started_at', { ascending: false }).limit(1).maybeSingle(),
    ])

    const productMap = Object.fromEntries((products.data ?? []).map((p) => [p.id, { sku: p.sku, name: p.name }]))
    const shiftMap = Object.fromEntries((shifts.data ?? []).map((s) => [s.id as string, {
      business_day: s.business_day as string, status: s.status as string, started_at: s.started_at as string,
      ended_at: (s.ended_at as string | null) ?? null, owner: nameOf(s.staff as Named),
    }]))

    const rows = raw.map((r) => {
      const payload = (r.payload ?? {}) as Record<string, unknown>
      const kind = r.kind as ParkedKind
      return {
        id: r.id as string,
        client_id: r.client_id as string,
        kind,
        kind_label: PARKED_KIND_LABEL[kind] ?? kind,
        can_apply: canApplyParked(kind),
        payload,
        summary: r.summary as string,
        staff: nameOf(r.staff as Named) || null,
        original_shift_id: (r.original_shift_id as string | null) ?? null,
        original_shift: r.original_shift_id ? shiftMap[r.original_shift_id as string] ?? null : null,
        refusal_code: r.refusal_code as string,
        refusal_label: PARKED_REFUSAL_LABEL[r.refusal_code as string] ?? (r.refusal_code as string),
        refusal_message: r.refusal_message as string,
        device_label: (r.device_label as string | null) ?? null,
        made_at: r.made_at as string,
        parked_at: r.parked_at as string,
        status: r.status as 'parked' | 'applied' | 'discarded',
        resolved_at: (r.resolved_at as string | null) ?? null,
        resolved_by: profileName(r.resolver as Profile),
        resolve_note: (r.resolve_note as string | null) ?? null,
        applied_shift_id: (r.applied_shift_id as string | null) ?? null,
        applied_shift: r.applied_shift_id ? shiftMap[r.applied_shift_id as string] ?? null : null,
        photo_path: typeof payload.photo_path === 'string' ? payload.photo_path : null,
      }
    })

    if (wantsCsv(sp)) {
      return csvDownload(`cm-parked-sync${test ? '-TEST' : ''}`,
        ['parked_at', 'made_at', 'kind', 'summary', 'pt', 'original_shift_id', 'refusal', 'device', 'status',
          'resolved_at', 'resolved_by', 'resolve_note', 'applied_shift_id', 'client_id', 'payload'],
        rows.map((r) => [r.parked_at, r.made_at, r.kind_label, r.summary, r.staff, r.original_shift_id, r.refusal_code,
          r.device_label, r.status, r.resolved_at, r.resolved_by, r.resolve_note, r.applied_shift_id, r.client_id, JSON.stringify(r.payload)]))
    }

    const urls = await signedPhotoUrls(db, CM_PHOTO_BUCKET, rows.map((r) => r.photo_path).filter((p): p is string => Boolean(p)))
    const o = open.data as Record<string, unknown> | null
    return json({
      items: rows.map((r) => ({ ...r, photo_url: r.photo_path ? urls.get(r.photo_path) ?? null : null })),
      products: productMap,
      open_shift: o ? { id: o.id as string, business_day: o.business_day as string, started_at: o.started_at as string, owner: nameOf(o.staff as Named) } : null,
      counts: { parked: rows.filter((r) => r.status === 'parked').length },
    })
  } catch (e) {
    return dbError(e as { message: string })
  }
}
