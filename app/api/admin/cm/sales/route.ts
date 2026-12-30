import { type NextRequest } from 'next/server'
import { requireCmAdminKiosk } from '@/lib/cm/auth'
import { fetchAll } from '@/lib/cm/fetch-all'
import { csvDownload, dbError, json, wantsCsv } from '@/lib/cm/admin-http'
import { describeSaleItems } from '@/lib/cm/sale-items'
import { parseRange } from '@/lib/cm/range'
import { cmScope, cmScopeName } from '@/lib/cm/scope'
import { sumRm } from '@/lib/cm/money'

type Named = { name: string } | { name: string }[] | null
const nameOf = (s: Named) => (Array.isArray(s) ? s[0]?.name ?? '' : s?.name ?? '')

/** Sales in a business-day range, with items and void info. Voided sales stay listed, marked. */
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
    const sales = await fetchAll<Record<string, unknown>>((a, b) =>
      db.from('cm_sales')
        .select('id, sale_no, business_day, created_at, shift_id, payment_method, subtotal, discount_label, discount_amount, total, cash_received, change, offline, voided_at, void_reason, gift_sets, gift_set_total, gift_set_saving, staff:cm_staff!staff_id(name), cm_sale_items(sku, name, kind, qty, unit_price, is_pair, gift_set_no)')
        .eq('kiosk_id', kiosk.id)
        .eq('is_test', test)
        .gte('business_day', from)
        .lte('business_day', to)
        .order('business_day')
        .order('sale_no')
        .range(a, b))

    const rows = sales.map((s) => {
      const items = (s.cm_sale_items as { sku: string; name: string; kind: string; qty: number; unit_price: number | string; is_pair: boolean; gift_set_no: number | null }[] | null) ?? []
      return {
        id: s.id as string,
        sale_no: s.sale_no as number,
        business_day: s.business_day as string,
        created_at: s.created_at as string,
        staff: nameOf(s.staff as Named),
        shift_id: s.shift_id as string,
        payment_method: s.payment_method as string,
        discount_label: (s.discount_label as string | null) ?? '',
        discount_amount: Number(s.discount_amount),
        total: Number(s.total),
        cash_received: s.cash_received == null ? null : Number(s.cash_received),
        change: s.change == null ? null : Number(s.change),
        offline: Boolean(s.offline),
        voided_at: (s.voided_at as string | null) ?? null,
        void_reason: (s.void_reason as string | null) ?? null,
        gift_sets: Number(s.gift_sets ?? 0),
        gift_set_total: Number(s.gift_set_total ?? 0),
        gift_set_saving: Number(s.gift_set_saving ?? 0),
        items: items.map((i) => ({ sku: i.sku, name: i.name, kind: i.kind, qty: Number(i.qty), unit_price: Number(i.unit_price), is_pair: i.is_pair, gift_set_no: i.gift_set_no ?? null })),
      }
    })

    if (wantsCsv(sp)) {
      return csvDownload(`cm-sales-${from}-to-${to}`,
        ['sale_no', 'business_day', 'created_at', 'staff', 'shift_id', 'payment_method', 'discount_label', 'discount_amount',
          'total', 'cash_received', 'change', 'offline', 'voided_at', 'void_reason', 'gift_sets', 'gift_set_total', 'gift_set_saving', 'items'],
        rows.map((r) => [r.sale_no, r.business_day, r.created_at, r.staff, r.shift_id, r.payment_method, r.discount_label,
          r.discount_amount, r.total, r.cash_received, r.change, r.offline, r.voided_at, r.void_reason,
          r.gift_sets, r.gift_set_total, r.gift_set_saving,
          describeSaleItems(r.items, { sep: '; ', withKind: true })]))
    }

    const live = rows.filter((r) => !r.voided_at)
    return json({
      scope: cmScopeName(test),
      from,
      to,
      rows,
      totals: { sales_count: live.length, voided_count: rows.length - live.length, total: sumRm(live.map((r) => r.total)) },
    })
  } catch (e) {
    return dbError({ message: e instanceof Error ? e.message : String(e) })
  }
}
