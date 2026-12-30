import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { parseRange } from '@/lib/cm/range'
import { groupBy, summariseShift, type CountRow, type SaleRow, type ShiftRow } from '@/lib/cm/shift-report'
import { cmScope, cmScopeName } from '@/lib/cm/scope'

type StaffEmbed = { name: string } | { name: string }[] | null
// Everyone on the shift: the owner and every helper, with when they joined and left.
type Member = { name: string; role: 'owner' | 'helper'; joined_at: string; left_at: string | null }
const staffName = (s: StaffEmbed) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')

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
    const shifts = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_shifts')
        .select('id, business_day, status, started_at, ended_at, closing_day, first_of_day, opening_float, cash_expected, cash_counted, card_expected, card_terminal_total, qr_total, handover_flags, cm_staff!staff_id(name)')
        .eq('kiosk_id', kiosk.id)
        .eq('is_test', test)
        .gte('business_day', from)
        .lte('business_day', to)
        .order('started_at')
        .order('id')
        .range(a, b))

    const sales = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_sales')
        .select('id, shift_id, total, voided_at, discount_label, discount_amount, gift_sets, gift_set_total, cm_sale_items(qty, is_pair)')
        .eq('kiosk_id', kiosk.id)
        .eq('is_test', test)
        .gte('business_day', from)
        .lte('business_day', to)
        .order('business_day')
        .order('sale_no')
        .range(a, b))

    const counts = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_shift_counts')
        .select('shift_id, product_id, zone, expected, counted, variance, products(sku, category), cm_shifts!inner(business_day, is_test, kiosk_id)')
        .eq('is_test', test)
        .eq('cm_shifts.kiosk_id', kiosk.id)
        .eq('cm_shifts.is_test', test)
        .gte('cm_shifts.business_day', from)
        .lte('cm_shifts.business_day', to)
        .order('shift_id')
        .order('product_id')
        .order('zone')
        .range(a, b))

    const memberRows = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_shift_staff')
        .select('shift_id, staff_id, role, joined_at, left_at, cm_staff(name), cm_shifts!inner(business_day, is_test, kiosk_id)')
        .eq('cm_shifts.kiosk_id', kiosk.id)
        .eq('cm_shifts.is_test', test)
        .gte('cm_shifts.business_day', from)
        .lte('cm_shifts.business_day', to)
        .order('shift_id')
        .order('joined_at')
        .order('staff_id')
        .range(a, b))
    const membersOf = groupBy(
      memberRows.map((m) => ({
        shift_id: m.shift_id as string,
        name: staffName(m.cm_staff as StaffEmbed),
        role: m.role as 'owner' | 'helper',
        joined_at: m.joined_at as string,
        left_at: (m.left_at as string | null) ?? null,
      })),
      (m) => m.shift_id,
    )

    const shiftRows: (ShiftRow & { members: Member[] })[] = shifts.map((s) => ({
      members: (membersOf.get(s.id as string) ?? []).map(({ name, role, joined_at, left_at }) => ({ name, role, joined_at, left_at })),
      id: s.id as string,
      business_day: s.business_day as string,
      pt_name: staffName(s.cm_staff as StaffEmbed),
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

    const saleRows: SaleRow[] = sales.map((s) => {
      const items = (s.cm_sale_items as { qty: number; is_pair: boolean }[] | null) ?? []
      return {
        shift_id: s.shift_id as string,
        total: Number(s.total),
        voided: s.voided_at != null,
        pairs: items.filter((i) => i.is_pair).reduce((n, i) => n + Number(i.qty), 0),
        discount_label: (s.discount_label as string | null) ?? null,
        discount_amount: Number(s.discount_amount ?? 0),
        gift_sets: Number(s.gift_sets ?? 0),
        gift_set_total: Number(s.gift_set_total ?? 0),
      }
    })

    const countRows: CountRow[] = counts.map((c) => {
      const p = c.products as { sku: string; category: string | null } | null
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

    const salesBy = groupBy(saleRows, (s) => s.shift_id)
    const countsBy = groupBy(countRows, (c) => c.shift_id)

    const rows = shiftRows.map((shift) => {
      const sum = summariseShift(shift, salesBy.get(shift.id) ?? [], countsBy.get(shift.id) ?? [])
      return {
        id: shift.id,
        business_day: shift.business_day,
        pt_name: shift.pt_name,
        members: shift.members,
        started_at: shift.started_at,
        ended_at: shift.ended_at,
        status: shift.status,
        closing_day: shift.closing_day,
        first_of_day: shift.first_of_day,
        sales_count: sum.sales_count,
        pairs: sum.pairs,
        sales_total: sum.sales_total,
        gift_sets: sum.gift_sets,
        gift_set_total: sum.gift_set_total,
        cash_expected: sum.cash_expected,
        cash_counted: sum.cash_counted,
        cash_variance: sum.cash_variance,
        card_expected: sum.card_expected,
        card_terminal_total: sum.card_terminal_total,
        card_variance: sum.card_variance,
        qr_total: sum.qr_total,
        missing_pairs: sum.missing_pairs,
        likely_rung_wrong: sum.likely_rung_wrong,
        over_count: sum.over_count,
        handover_disputed: sum.handover_disputed,
      }
    })

    if (wantsCsv(sp)) {
      const n = (v: number | null) => v ?? ''
      return csvDownload(`cm-shifts-${from}-to-${to}`,
        ['id', 'business_day', 'pt_name', 'members', 'started_at', 'ended_at', 'status', 'closing_day', 'first_of_day',
          'sales_count', 'pairs', 'sales_total', 'gift_sets', 'gift_set_total', 'cash_expected', 'cash_counted', 'cash_variance',
          'card_expected', 'card_terminal_total', 'card_variance', 'qr_total', 'missing_pairs',
          'likely_rung_wrong', 'over_count', 'handover_disputed'],
        rows.map((r) => [r.id, r.business_day, r.pt_name,
          r.members.map((m) => `${m.name} (${m.role}, joined ${m.joined_at}${m.left_at ? `, left ${m.left_at}` : ''})`).join('; '),
          r.started_at, r.ended_at, r.status,
          r.closing_day, r.first_of_day, r.sales_count, r.pairs, r.sales_total, r.gift_sets, r.gift_set_total, n(r.cash_expected),
          n(r.cash_counted), n(r.cash_variance), n(r.card_expected), n(r.card_terminal_total),
          n(r.card_variance), n(r.qr_total), r.missing_pairs, r.likely_rung_wrong, r.over_count,
          r.handover_disputed]))
    }

    return json({ scope: cmScopeName(test), from, to, shifts: rows })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
