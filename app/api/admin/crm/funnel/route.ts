import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { fetchAllCrm } from '@/lib/crm/paging'
import { buildFunnel, type FunnelMember, type VoucherState } from '@/lib/crm/rules'

export const dynamic = 'force-dynamic'

// GET /api/admin/crm/funnel — last 12 months. Scans → registrations → codes → redeemed online / CM → expired,
// by month (MYT) and by the place the card was picked up.
export async function GET() {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const now = new Date()
  const since = new Date(now.getTime() - 366 * 86_400_000).toISOString()
  try {
    const [members, scans] = await Promise.all([
      fetchAllCrm<{ created_at: string; source_store_id: string | null; crm_vouchers: VoucherState | VoucherState[] | null }>((from, to) =>
        db.from('crm_members').select('created_at, source_store_id, crm_vouchers(redeemed_at, redeemed_channel, shopify_status, valid_until, expired_at)')
          .gte('created_at', since).order('id').range(from, to)),
      fetchAllCrm<{ scanned_at: string }>((from, to) =>
        db.from('crm_scans').select('scanned_at').gte('scanned_at', since).order('id').range(from, to)),
    ])
    const rows: FunnelMember[] = members.map((m) => ({
      created_at: m.created_at,
      source_store_id: m.source_store_id,
      voucher: Array.isArray(m.crm_vouchers) ? m.crm_vouchers[0] ?? null : m.crm_vouchers,
    }))
    const funnel = buildFunnel(rows, scans, now)
    const { data: stores } = await db.from('crm_stores').select('id, name, type')
    const names = new Map((stores ?? []).map((s) => [s.id, `${s.name} (${s.type})`]))
    return json({
      as_of: now.toISOString(),
      months: funnel.months,
      stores: funnel.stores.map((s) => ({ ...s, store: s.store_id ? names.get(s.store_id) ?? 'Unknown place' : 'Not recorded' })),
    })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not load' }, 500)
  }
}
