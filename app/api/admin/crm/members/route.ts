import { type NextRequest } from 'next/server'
import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { maskCardCode } from '@/lib/crm/codes'

// CSV: quote every cell, double any quotes inside.
const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
function csvResponse(name: string, body: string): Response {
  return new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' } })
}
const toCsv = (headers: string[], rows: unknown[][]) => [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n')

export const dynamic = 'force-dynamic'

// GET /api/admin/crm/members?q=&format=csv — admin view of members and their voucher state.
// Admins see full contact details (not shown to the public or to the till).
export async function GET(request: NextRequest) {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const sp = request.nextUrl.searchParams
  const q = (sp.get('q') ?? '').trim().slice(0, 80)

  let query = db
    .from('crm_members')
    .select('id, first_name, whatsapp, email, birthday_month, signup_src, lucky_draw_opt_in, created_at, source_store_id, crm_stores(name), crm_vouchers(code, valid_until, redeemed_at, redeemed_channel, shopify_status, deactivate_status)')
    .order('created_at', { ascending: false })
    .limit(sp.get('format') === 'csv' ? 10000 : 300)
  if (q) query = query.or(`whatsapp.ilike.%${q}%,email.ilike.%${q}%,first_name.ilike.%${q}%`)

  const { data, error } = await query
  if (error) return json({ error: error.message }, 500)

  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map((m) => {
    const store = m.crm_stores as { name: string } | null
    const v = (Array.isArray(m.crm_vouchers) ? m.crm_vouchers[0] : m.crm_vouchers) as
      | { code: string; valid_until: string; redeemed_at: string | null; redeemed_channel: string | null; shopify_status: string; deactivate_status: string | null }
      | null
    return {
      id: m.id as string,
      first_name: m.first_name as string,
      whatsapp: m.whatsapp as string,
      email: m.email as string,
      birthday_month: m.birthday_month as number,
      store: store?.name ?? '',
      src: (m.signup_src as string | null) ?? '',
      lucky_draw: Boolean(m.lucky_draw_opt_in),
      joined: m.created_at as string,
      code: v?.code ?? '',
      code_masked: v ? maskCardCode(v.code) : '',
      valid_until: v?.valid_until ?? '',
      status: !v ? 'none'
        : v.redeemed_at ? `redeemed (${v.redeemed_channel})`
        : v.shopify_status !== 'active' ? 'pending'
        : new Date(v.valid_until).getTime() <= Date.now() ? 'expired' : 'active',
    }
  })

  if (sp.get('format') === 'csv') {
    const headers = ['first_name', 'whatsapp', 'email', 'birthday_month', 'store', 'src', 'lucky_draw', 'joined', 'code', 'valid_until', 'status']
    return csvResponse('xocks-card-members.csv', toCsv(headers, rows.map((r) => [r.first_name, r.whatsapp, r.email, r.birthday_month, r.store, r.src, r.lucky_draw ? 'yes' : 'no', r.joined, r.code, r.valid_until, r.status])))
  }
  return json({ members: rows.map(({ code, ...r }) => ({ ...r, code: undefined })) })
}
