import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { parseRange } from '@/lib/cm/range'
import { fromSen, toSen } from '@/lib/cm/money'
import { groupBy, summariseShift, type CountRow, type ShiftRow } from '@/lib/cm/shift-report'
import { cmScope, cmScopeName } from '@/lib/cm/scope'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')
const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v)

export async function GET(request: NextRequest) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth

  const sp = request.nextUrl.searchParams
  const range = parseRange(sp)
  if ('error' in range) return json({ error: range.error }, 400)
  const { from, to } = range
  const by = sp.get('by') === 'sku' ? 'sku' : 'pt'
  const test = cmScope(sp)

  try {
    const shifts = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_shifts')
        .select('id, business_day, staff_id, status, started_at, ended_at, closing_day, first_of_day, opening_float, cash_expected, cash_counted, card_expected, card_terminal_total, qr_total, handover_flags, cm_staff!staff_id(name)')
        .eq('kiosk_id', kiosk.id)
        .eq('is_test', test)
        .gte('business_day', from)
        .lte('business_day', to)
        .order('started_at')
        .order('id')
        .range(a, b))

    const counts = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_shift_counts')
        .select('shift_id, product_id, zone, expected, counted, variance, products(sku, name, category), cm_shifts!inner(business_day, kiosk_id)')
        .eq('is_test', test)
        .eq('cm_shifts.kiosk_id', kiosk.id)
        .eq('cm_shifts.is_test', test)
        .gte('cm_shifts.business_day', from)
        .lte('cm_shifts.business_day', to)
        .order('shift_id')
        .order('product_id')
        .order('zone')
        .range(a, b))

    const shiftRows = shifts.map((s): ShiftRow & { staff_id: string } => ({
      id: s.id as string,
      staff_id: s.staff_id as string,
      business_day: s.business_day as string,
      pt_name: nameOf(s.cm_staff as Named),
      status: s.status as 'open' | 'closed',
      started_at: s.started_at as string,
      ended_at: (s.ended_at as string | null) ?? null,
      closing_day: Boolean(s.closing_day),
      first_of_day: Boolean(s.first_of_day),
      opening_float: Number(s.opening_float),
      cash_expected: s.cash_expected == null ? null : Number(s.cash_expected),
      cash_counted: s.cash_counted == null ? null : Number(s.cash_counted),
      card_expected: s.card_expected == null ? null : Number(s.card_expected),
      card_terminal_total: s.card_terminal_total == null ? null : Number(s.card_terminal_total),
      qr_total: s.qr_total == null ? null : Number(s.qr_total),
      handover_flags: (s.handover_flags as string[] | null) ?? [],
    }))

    const countRows: CountRow[] = counts.map((c) => {
      const p = one(c.products as never) as { sku: string; category: string | null } | null
      return {
        shift_id: c.shift_id as string,
        product_id: c.product_id as string,
        sku: p?.sku ?? '',
        category: p?.category ?? '',
        zone: c.zone as 'display' | 'back',
        expected: Number(c.expected),
        counted: Number(c.counted),
        variance: Number(c.variance),
      }
    })

    if (by === 'pt') {
      const countsBy = groupBy(countRows, (c) => c.shift_id)
      // Every PT on the shift (owner + helpers) carries the shift's variance.
      const memberRows = await fetchAll<Record<string, unknown>>((a, b) =>
        db.from('cm_shift_staff')
          .select('shift_id, staff_id, cm_staff(name), cm_shifts!inner(business_day, kiosk_id)')
          .eq('cm_shifts.kiosk_id', kiosk.id)
          .eq('cm_shifts.is_test', test)
          .gte('cm_shifts.business_day', from)
          .lte('cm_shifts.business_day', to)
          .order('shift_id')
          .order('staff_id')
          .range(a, b))
      const membersBy = groupBy(
        memberRows.map((m) => ({ shift_id: m.shift_id as string, staff_id: m.staff_id as string, pt_name: nameOf(m.cm_staff as Named) })),
        (m) => m.shift_id,
      )
      const perShift = shiftRows.flatMap((s) => {
        const sum = summariseShift(s, [], countsBy.get(s.id) ?? [])
        const members = membersBy.get(s.id) ?? [{ shift_id: s.id, staff_id: s.staff_id, pt_name: s.pt_name }]
        return members.map((m) => ({ staff_id: m.staff_id, pt_name: m.pt_name, shift: s, sum }))
      })
      const pts = groupBy(perShift, (x) => x.staff_id)
      const rows = [...pts.values()].map((list) => {
        const cashCents = list.reduce((n, x) => n + (x.sum.cash_variance == null ? 0 : toSen(x.sum.cash_variance)), 0)
        const cardCents = list.reduce((n, x) => n + (x.sum.card_variance == null ? 0 : toSen(x.sum.card_variance)), 0)
        return {
          staff_id: list[0].staff_id,
          pt_name: list[0].pt_name,
          shifts: list.length,
          shifts_cash_off: list.filter((x) => x.sum.cash_variance != null && x.sum.cash_variance !== 0).length,
          missing_pairs: list.reduce((n, x) => n + x.sum.missing_pairs, 0),
          likely_rung_wrong: list.reduce((n, x) => n + x.sum.likely_rung_wrong, 0),
          over_count: list.reduce((n, x) => n + x.sum.over_count, 0),
          cash_variance: fromSen(cashCents),
          card_variance: fromSen(cardCents),
          handovers_disputed: list.filter((x) => x.sum.handover_disputed).length,
        }
      }).sort((a, b) => a.pt_name.localeCompare(b.pt_name))

      if (wantsCsv(sp)) {
        return csvDownload(`cm-variance-pt-${from}-to-${to}`,
          ['pt_name', 'shifts', 'shifts_cash_off', 'missing_pairs', 'likely_rung_wrong', 'over_count', 'cash_variance', 'card_variance', 'handovers_disputed'],
          rows.map((r) => [r.pt_name, r.shifts, r.shifts_cash_off, r.missing_pairs, r.likely_rung_wrong, r.over_count, r.cash_variance, r.card_variance, r.handovers_disputed]))
      }
      return json({ scope: cmScopeName(test), from, to, by, rows })
    }

    // by SKU: display and back totals, missing/over units across both zones, shifts where it was off.
    const bySku = groupBy(countRows, (c) => c.product_id)
    const rows = [...bySku.values()].map((list) => {
      const offShifts = new Set(list.filter((c) => c.variance !== 0).map((c) => c.shift_id))
      return {
        product_id: list[0].product_id,
        sku: list[0].sku,
        display_variance: list.filter((c) => c.zone === 'display').reduce((n, c) => n + c.variance, 0),
        back_variance: list.filter((c) => c.zone === 'back').reduce((n, c) => n + c.variance, 0),
        missing_units: list.filter((c) => c.variance < 0).reduce((n, c) => n + c.variance, 0),
        over_units: list.filter((c) => c.variance > 0).reduce((n, c) => n + c.variance, 0),
        shifts_off: offShifts.size,
      }
    }).sort((a, b) => a.sku.localeCompare(b.sku))

    if (wantsCsv(sp)) {
      return csvDownload(`cm-variance-sku-${from}-to-${to}`,
        ['sku', 'display_variance', 'back_variance', 'missing_units', 'over_units', 'shifts_off'],
        rows.map((r) => [r.sku, r.display_variance, r.back_variance, r.missing_units, r.over_units, r.shifts_off]))
    }
    return json({ scope: cmScopeName(test), from, to, by, rows })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
