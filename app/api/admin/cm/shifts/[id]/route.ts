import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { summariseShift, type ShiftRow, type CountRow } from '@/lib/cm/shift-report'
import { cmScope, cmScopeName } from '@/lib/cm/scope'
import { describeSaleItems } from '@/lib/cm/sale-items'
import { giftSetsFor } from '@/lib/cm/handover-db'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')
const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v)

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireCmAdminKiosk(request)
  if ('error' in auth) return auth.error
  const { db, kiosk } = auth
  const { id } = await params
  const test = cmScope(request.nextUrl.searchParams)

  const shiftRes = await db.from('cm_shifts').select('*, cm_staff!staff_id(name)').eq('id', id).eq('kiosk_id', kiosk.id).eq('is_test', test).maybeSingle()
  if (shiftRes.error) return dbError(shiftRes.error)
  const s = shiftRes.data
  // A shift of the other scope or another kiosk is not found here: real and test rows never mix on one page.
  if (!s) return json({ error: 'Shift not found' }, 404)

  // Every PT on this shift: the owner plus helpers (helpers have left_at once they logged out).
  const membersRes = await db.from('cm_shift_staff')
    .select('staff_id, role, joined_at, left_at, cm_staff(name)')
    .eq('shift_id', id).order('joined_at')
  if (membersRes.error) return dbError(membersRes.error)
  const members = (membersRes.data ?? []).map((m) => ({
    staff_id: m.staff_id as string,
    name: nameOf(m.cm_staff as Named),
    role: m.role as 'owner' | 'helper',
    joined_at: m.joined_at as string,
    left_at: (m.left_at as string | null) ?? null,
  }))

  const [checksRes, countsRes, salesRes, refillsRes, flagsRes] = await Promise.all([
    db.from('cm_start_checks')
      .select('product_id, previous_count, recount_by_a, recount_by_b, products(sku, name), second:cm_staff!second_staff_id(name)')
      .eq('shift_id', id),
    db.from('cm_shift_counts')
      .select('product_id, zone, expected, counted, variance, products(sku, name, category)')
      .eq('shift_id', id)
      .eq('is_test', test)
      .order('zone')
      .order('product_id'),
    db.from('cm_sales')
      .select('id, sale_no, created_at, payment_method, subtotal, discount_label, discount_amount, total, cash_received, change, offline, voided_at, void_reason, staff:cm_staff!staff_id(name), void_staff:cm_staff!void_staff_id(name), gift_sets, gift_set_total, gift_set_saving, cm_sale_items(sku, name, kind, qty, unit_price, is_pair, gift_set_no)')
      .eq('shift_id', id)
      .eq('is_test', test)
      .order('sale_no'),
    db.from('cm_refills')
      .select('id, qty, created_at, products(sku, name), staff:cm_staff!staff_id(name)')
      .eq('shift_id', id)
      .eq('is_test', test)
      .order('created_at'),
    db.from('cm_flags')
      .select('id, shortfall, created_at, resolved_at, products(sku, name), sale:cm_sales!inner(sale_no, shift_id)')
      .eq('sale.shift_id', id)
      .eq('is_test', test)
      .order('created_at'),
  ])
  for (const r of [checksRes, countsRes, salesRes, refillsRes, flagsRes]) {
    if (r.error) return dbError(r.error)
  }

  const shift: ShiftRow = {
    id: s.id,
    business_day: s.business_day,
    pt_name: nameOf(s.cm_staff as Named),
    status: s.status,
    started_at: s.started_at,
    ended_at: s.ended_at,
    closing_day: s.closing_day,
    first_of_day: s.first_of_day,
    opening_float: Number(s.opening_float),
    cash_expected: s.cash_expected == null ? null : Number(s.cash_expected),
    cash_counted: s.cash_counted == null ? null : Number(s.cash_counted),
    card_expected: s.card_expected == null ? null : Number(s.card_expected),
    card_terminal_total: s.card_terminal_total == null ? null : Number(s.card_terminal_total),
    qr_total: s.qr_total == null ? null : Number(s.qr_total),
    handover_flags: s.handover_flags ?? [],
  }

  const countData = (countsRes.data ?? []).map((c) => {
    const p = one(c.products as never) as { sku: string; name: string; category: string | null } | null
    return { raw: c, sku: p?.sku ?? '', name: p?.name ?? '', category: p?.category ?? '' }
  })
  const countRows: CountRow[] = countData.map(({ raw: c, sku, category }) => ({
    shift_id: id,
    product_id: c.product_id,
    sku,
    category,
    zone: c.zone,
    expected: Number(c.expected),
    counted: Number(c.counted),
    variance: Number(c.variance),
  }))

  const sales = salesRes.data ?? []
  const saleRows = sales.map((x) => ({
    shift_id: id,
    total: Number(x.total),
    voided: x.voided_at != null,
    pairs: ((x.cm_sale_items ?? []) as { qty: number; is_pair: boolean }[])
      .filter((i) => i.is_pair).reduce((n, i) => n + Number(i.qty), 0),
    discount_label: x.discount_label,
    discount_amount: Number(x.discount_amount ?? 0),
    gift_sets: Number(x.gift_sets ?? 0),
    gift_set_total: Number(x.gift_set_total ?? 0),
  }))
  const summary = summariseShift(shift, saleRows, countRows)

  const countName = (zone: 'display' | 'back') => countData
    .filter(({ raw }) => raw.zone === zone)
    .map(({ raw, sku, name }) => {
      const cls = zone === 'display' ? summary.display.find((d) => d.product_id === raw.product_id) : undefined
      return {
        product_id: raw.product_id,
        sku,
        name,
        expected: Number(raw.expected),
        counted: Number(raw.counted),
        variance: Number(raw.variance),
        classification: zone === 'display' ? (cls?.classification ?? 'ok') : null,
        paired_with: zone === 'display' ? (cls?.paired_with ?? null) : null,
      }
    })
    .sort((a, b) => a.sku.localeCompare(b.sku))

  const flags = (flagsRes.data ?? []).map((f) => ({
    id: f.id,
    sale_no: (one(f.sale as never) as { sale_no: number } | null)?.sale_no ?? null,
    sku: (one(f.products as never) as { sku: string } | null)?.sku ?? '',
    shortfall: f.shortfall,
    created_at: f.created_at,
    resolved_at: f.resolved_at,
  }))

  const salesOut = sales.map((x) => ({
    id: x.id,
    sale_no: x.sale_no,
    created_at: x.created_at,
    staff_name: nameOf(x.staff as Named),
    payment_method: x.payment_method,
    subtotal: Number(x.subtotal),
    discount_label: x.discount_label,
    discount_amount: Number(x.discount_amount),
    total: Number(x.total),
    cash_received: x.cash_received == null ? null : Number(x.cash_received),
    change: x.change == null ? null : Number(x.change),
    offline: x.offline,
    voided_at: x.voided_at,
    void_reason: x.void_reason,
    void_staff_name: nameOf(x.void_staff as Named) || null,
    gift_sets: Number(x.gift_sets ?? 0),
    gift_set_total: Number(x.gift_set_total ?? 0),
    gift_set_saving: Number(x.gift_set_saving ?? 0),
    items: (x.cm_sale_items ?? []).map((i) => ({ sku: i.sku, name: i.name, kind: i.kind, qty: i.qty, unit_price: Number(i.unit_price), is_pair: i.is_pair, gift_set_no: i.gift_set_no ?? null })),
  }))

  if (wantsCsv(request.nextUrl.searchParams)) {
    return csvDownload(`cm-shift-${id.slice(0, 8)}-sales`,
      ['sale_no', 'created_at', 'staff', 'payment_method', 'discount_label', 'discount_amount', 'total', 'cash_received', 'change', 'offline', 'voided_at', 'void_reason',
        'gift_sets', 'gift_set_total', 'gift_set_saving', 'items'],
      salesOut.map((x) => [x.sale_no, x.created_at, x.staff_name, x.payment_method, x.discount_label, x.discount_amount,
        x.total, x.cash_received, x.change, x.offline, x.voided_at, x.void_reason,
        x.gift_sets, x.gift_set_total, x.gift_set_saving,
        describeSaleItems(x.items, { sep: '; ', withKind: true })]))
  }

  return json({
    scope: cmScopeName(test),
    members,
    shift: {
      id: shift.id,
      business_day: shift.business_day,
      pt_name: shift.pt_name,
      status: shift.status,
      started_at: shift.started_at,
      ended_at: shift.ended_at,
      closing_day: shift.closing_day,
      first_of_day: shift.first_of_day,
      opening_float: shift.opening_float,
      handover: { agreed: shift.handover_flags.length === 0, flags: shift.handover_flags.length },
      // The cash count by denomination (null before the breakdown existed, or on an open shift).
      cash_breakdown: (s.cash_breakdown as Record<string, number> | null) ?? null,
      // Gift sets for the cash message (closing: the day; handover: the shift). Null at a kiosk
      // without gift sets, so its message is unchanged.
      cash_message_gift_sets: await giftSetsFor(db, {
        id: shift.id, kiosk_id: kiosk.id, is_test: test, closing_day: shift.closing_day, business_day: shift.business_day,
      }),
    },
    summary: {
      sales_count: summary.sales_count,
      pairs: summary.pairs,
      sales_total: summary.sales_total,
      card_voucher_count: summary.card_voucher_count,
      card_voucher_total: summary.card_voucher_total,
      gift_sets: summary.gift_sets,
      gift_set_total: summary.gift_set_total,
      cash_expected: summary.cash_expected,
      cash_counted: summary.cash_counted,
      cash_variance: summary.cash_variance,
      card_expected: summary.card_expected,
      card_terminal_total: summary.card_terminal_total,
      card_variance: summary.card_variance,
      qr_total: summary.qr_total,
      missing_pairs: summary.missing_pairs,
      missing_unpaired: summary.missing_unpaired,
      likely_rung_wrong: summary.likely_rung_wrong,
      over_count: summary.over_count,
    },
    start_checks: (checksRes.data ?? []).map((c) => ({
      product_id: c.product_id,
      sku: (one(c.products as never) as { sku: string } | null)?.sku ?? '',
      name: (one(c.products as never) as { name: string } | null)?.name ?? '',
      previous_count: c.previous_count,
      recount_by_a: c.recount_by_a,
      recount_by_b: c.recount_by_b,
      second_name: nameOf(c.second as Named),
    })).sort((a, b) => a.sku.localeCompare(b.sku)),
    counts: { display: countName('display'), back: countName('back') },
    sales: salesOut,
    refills: (refillsRes.data ?? []).map((r) => ({
      id: r.id,
      created_at: r.created_at,
      staff_name: nameOf(r.staff as Named),
      sku: (one(r.products as never) as { sku: string } | null)?.sku ?? '',
      name: (one(r.products as never) as { name: string } | null)?.name ?? '',
      qty: r.qty,
    })),
    flags,
  })
}
