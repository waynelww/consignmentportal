import { type NextRequest } from 'next/server'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { csvResponse, toCsv } from '@/lib/crm/csv'
import { fetchAllCrm } from '@/lib/crm/paging'
import { maskCardCode } from '@/lib/crm/codes'
import { voucherStatus } from '@/lib/crm/rules'

export const dynamic = 'force-dynamic'

interface Row {
  id: string; first_name: string; whatsapp: string | null; email: string | null; birthday_month: number | null
  signup_src: string | null; lucky_draw_opt_in: boolean; created_at: string; anonymised_at: string | null
  crm_stores: { name: string }[] | { name: string } | null
  crm_vouchers: { code: string; valid_until: string; redeemed_at: string | null; redeemed_channel: string | null; shopify_status: 'pending' | 'active' | 'failed'; expired_at: string | null } | { code: string; valid_until: string; redeemed_at: string | null; redeemed_channel: string | null; shopify_status: 'pending' | 'active' | 'failed'; expired_at: string | null }[] | null
}

// GET /api/admin/crm/members?q=&format=csv — members and their card state. Admins see full contact details.
export async function GET(request: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const sp = request.nextUrl.searchParams
  const q = (sp.get('q') ?? '').trim().replace(/[%,()"]/g, '').slice(0, 80)
  const csv = sp.get('format') === 'csv'

  try {
    let query = db.from('crm_members')
      .select('id, first_name, whatsapp, email, birthday_month, signup_src, lucky_draw_opt_in, created_at, anonymised_at, crm_stores(name), crm_vouchers(code, valid_until, redeemed_at, redeemed_channel, shopify_status, expired_at)')
      .order('created_at', { ascending: false })
    if (q) query = query.or(`whatsapp.ilike.%${q}%,email.ilike.%${q}%,first_name.ilike.%${q}%`)
    const data = csv
      ? await fetchAllCrm<Row>((from, to) => query.range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>)
      : ((await query.limit(300)).data ?? []) as unknown as Row[]

    const now = new Date()
    const rows = data.map((m) => {
      const v = Array.isArray(m.crm_vouchers) ? m.crm_vouchers[0] : m.crm_vouchers
      return {
        id: m.id,
        first_name: m.first_name,
        whatsapp: m.whatsapp ?? '',
        email: m.email ?? '',
        birthday_month: m.birthday_month ?? '',
        store: (Array.isArray(m.crm_stores) ? m.crm_stores[0]?.name : m.crm_stores?.name) ?? '',
        src: m.signup_src ?? '',
        lucky_draw: m.lucky_draw_opt_in,
        joined: m.created_at,
        anonymised: Boolean(m.anonymised_at),
        code: v?.code ?? '',
        code_masked: v ? maskCardCode(v.code) : '',
        valid_until: v?.valid_until ?? '',
        status: v ? voucherStatus(v, now) : 'none',
      }
    })

    if (csv) {
      const headers = ['first_name', 'whatsapp', 'email', 'birthday_month', 'store', 'src', 'lucky_draw', 'joined', 'anonymised', 'code', 'valid_until', 'status']
      return csvResponse('xocks-card-members.csv', toCsv(headers, rows.map((r) => [r.first_name, r.whatsapp, r.email, r.birthday_month, r.store, r.src, r.lucky_draw ? 'yes' : 'no', r.joined, r.anonymised ? 'yes' : 'no', r.code, r.valid_until, r.status])))
    }
    return json({ members: rows.map(({ code: _code, ...r }) => r) })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not load' }, 500)
  }
}
