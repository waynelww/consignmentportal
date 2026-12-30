import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { loadCmZones } from '@/lib/cm/catalog'
import { cmBusinessDay } from '@/lib/cm/day'
import { fetchAll } from '@/lib/cm/fetch-all'
import { sumRm } from '@/lib/cm/money'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { cmScope, cmScopeName } from '@/lib/cm/scope'
import { loadOpeningDraft, loadOpeningList } from '@/lib/cm/opening-db'
import { countedOf } from '@/lib/cm/opening'

export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const test = cmScope(request.nextUrl.searchParams)
  const today = cmBusinessDay()
  try {
    const [shiftRes, zones, sales, flagsRes, parkedRes] = await Promise.all([
      db.from('cm_shifts')
        .select('id, opening_float, started_at, cm_staff!staff_id(name)')
        .eq('kiosk_id', kiosk.id)
        .eq('status', 'open')
        .eq('is_test', test)
        .maybeSingle(),
      loadCmZones(db, { kiosk: kiosk.id }),
      fetchAll<{ total: number; payment_method: string; voided_at: string | null; discount_label: string | null; discount_amount: number; gift_sets: number; gift_set_total: number }>((from, to) =>
        db.from('cm_sales')
          .select('total, payment_method, voided_at, discount_label, discount_amount, gift_sets, gift_set_total')
          .eq('kiosk_id', kiosk.id)
          .eq('business_day', today)
          .eq('is_test', test)
          .order('business_day')
          .order('sale_no')
          .range(from, to)),
      db.from('cm_flags').select('id', { count: 'exact', head: true }).eq('kiosk_id', kiosk.id).is('resolved_at', null).eq('is_test', test),
      // Parked sync items waiting for the admin. A missing table (migration not applied) reads as 0.
      db.from('cm_parked_items').select('id', { count: 'exact', head: true }).eq('kiosk_id', kiosk.id).eq('status', 'parked').eq('is_test', test),
    ])
    if (shiftRes.error) return dbError(shiftRes.error)
    if (flagsRes.error) return dbError(flagsRes.error)

    const live = kiosk.baseline_at != null
    // Not live: the PT opening count on the till, in progress (SKUs counted / on the list).
    let opening: { counted: number; total: number } | null = null
    if (!live) {
      const [list, draft] = await Promise.all([loadOpeningList(db, false, kiosk.id), loadOpeningDraft(db, false, kiosk.id)])
      const onList = new Set(list.map((p) => p.product_id))
      opening = { counted: countedOf(draft.filter((d) => onList.has(d.product_id))), total: list.length }
    }
    const shift = shiftRes.data
    const staff = shift?.cm_staff as unknown as { name: string } | { name: string }[] | null
    const staffName = Array.isArray(staff) ? staff[0]?.name ?? '' : staff?.name ?? ''

    const live_sales = sales.filter((s) => !s.voided_at)
    const byMethod = (m: string) => sumRm(live_sales.filter((s) => s.payment_method === m).map((s) => s.total))

    const belowPar = zones
      .filter((z) => z.active && z.display < z.par)
      .map((z) => ({
        product_id: z.product_id,
        sku: z.sku,
        name: z.name,
        display: z.display,
        par: z.par,
        need: z.par - z.display,
        back: z.back,
      }))
      .sort((a, b) => b.need - a.need || a.sku.localeCompare(b.sku))

    if (wantsCsv(request.nextUrl.searchParams)) {
      return csvDownload(`${kiosk.code}-below-par-${today}`,
        ['sku', 'name', 'display', 'par', 'need', 'back'],
        belowPar.map((r) => [r.sku, r.name, r.display, r.par, r.need, r.back]))
    }

    return json({
      scope: cmScopeName(test),
      live,
      baseline_at: kiosk.baseline_at,
      kiosk: { code: kiosk.code, name: kiosk.name },
      opening,
      business_day: today,
      on_shift: shift
        ? { id: shift.id, staff_name: staffName, opening_float: Number(shift.opening_float), started_at: shift.started_at }
        : null,
      today: {
        business_day: today,
        sales_count: live_sales.length,
        total: sumRm(live_sales.map((s) => s.total)),
        cash: byMethod('cash'),
        card: byMethod('card'),
        qr: byMethod('qr'),
        voided_count: sales.length - live_sales.length,
        // Xocks Card sales: their own discount line for the day.
        card_voucher_count: live_sales.filter((s) => (s.discount_label ?? '').startsWith('Xocks Card')).length,
        card_voucher_total: sumRm(live_sales.filter((s) => (s.discount_label ?? '').startsWith('Xocks Card')).map((s) => s.discount_amount)),
        // Gift sets sold today (not voided): how many, and what was paid for them (after 3-for).
        gift_sets: live_sales.reduce((n, s) => n + Number(s.gift_sets ?? 0), 0),
        gift_set_total: sumRm(live_sales.map((s) => s.gift_set_total ?? 0)),
      },
      gift_set_enabled: kiosk.gift_set_enabled,
      below_par: belowPar,
      flags_open: flagsRes.count ?? 0,
      parked_open: parkedRes.error ? 0 : parkedRes.count ?? 0,
    })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
