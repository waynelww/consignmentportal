import { type NextRequest } from 'next/server'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { csvResponse, toCsv } from '@/lib/crm/csv'
import { fetchAllCrm } from '@/lib/crm/paging'
import { voucherStatus, type VoucherStatus } from '@/lib/crm/rules'

export const dynamic = 'force-dynamic'

const STATUSES: VoucherStatus[] = ['active', 'redeemed_online', 'redeemed_cm', 'redeemed_other', 'expired', 'shopify_pending', 'shopify_failed']

interface VRow {
  id: string; code: string; percent: number; min_spend: number; valid_from: string; valid_until: string
  shopify_status: 'pending' | 'active' | 'failed'; redeemed_at: string | null; redeemed_channel: string | null
  redeemed_order_number: string | null; redeemed_subtotal: number | null; redeemed_discount: number | null
  cm_sale_id: string | null; cm_total: number | null; deactivate_status: string | null; expired_at: string | null
  crm_members: { first_name: string; whatsapp: string | null; email: string | null; anonymised_at: string | null } | { first_name: string; whatsapp: string | null; email: string | null; anonymised_at: string | null }[] | null
}

// GET /api/admin/crm/vouchers?status=&q=&format=csv — every voucher with its status.
export async function GET(request: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const sp = request.nextUrl.searchParams
  const status = sp.get('status') as VoucherStatus | null
  const q = (sp.get('q') ?? '').trim().toUpperCase().replace(/[%,()"]/g, '').slice(0, 40)
  if (status && !STATUSES.includes(status)) return json({ error: 'Unknown status' }, 400)

  try {
    let query = auth.db.from('crm_vouchers')
      .select('id, code, percent, min_spend, valid_from, valid_until, shopify_status, redeemed_at, redeemed_channel, redeemed_order_number, redeemed_subtotal, redeemed_discount, cm_sale_id, cm_total, deactivate_status, expired_at, crm_members(first_name, whatsapp, email, anonymised_at)')
      .order('created_at', { ascending: false })
    if (q) query = query.ilike('code', `%${q}%`)
    const rows = await fetchAllCrm<VRow>((from, to) => query.range(from, to))
    const now = new Date()
    const out = rows.map((v) => {
      const m = Array.isArray(v.crm_members) ? v.crm_members[0] : v.crm_members
      return { ...v, member: m?.first_name ?? '', whatsapp: m?.whatsapp ?? '', email: m?.email ?? '', anonymised: Boolean(m?.anonymised_at), status: voucherStatus(v, now) }
    }).filter((v) => !status || v.status === status)

    if (sp.get('format') === 'csv') {
      const headers = ['code', 'status', 'percent', 'min_spend', 'valid_from', 'valid_until', 'member', 'whatsapp', 'email', 'redeemed_at', 'channel', 'order_number', 'order_subtotal', 'discount', 'cm_sale_id', 'cm_total', 'shopify_status', 'shopify_switch_off']
      return csvResponse('xocks-card-vouchers.csv', toCsv(headers, out.map((v) => [
        v.code, v.status, v.percent, v.min_spend, v.valid_from, v.valid_until, v.member, v.whatsapp, v.email,
        v.redeemed_at ?? '', v.redeemed_channel ?? '', v.redeemed_order_number ?? '',
        v.redeemed_subtotal ?? '', v.redeemed_discount ?? '', v.cm_sale_id ?? '', v.cm_total ?? '', v.shopify_status, v.deactivate_status ?? '',
      ])))
    }
    return json({ vouchers: out.slice(0, 500).map(({ crm_members: _m, ...rest }) => rest), total: out.length })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not load' }, 500)
  }
}
