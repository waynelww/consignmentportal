import { requireCrmAdmin, json } from '@/lib/crm/admin'
import { fetchAllCrm } from '@/lib/crm/paging'
import { voucherStatus, type VoucherState } from '@/lib/crm/rules'

export const dynamic = 'force-dynamic'

// GET /api/admin/crm/overview — counts, the last 30 days of scans, and everything needing attention.
export async function GET() {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const now = new Date()
  const since30 = new Date(now.getTime() - 30 * 86_400_000).toISOString()

  try {
    const [members, vouchers, scans, flags, deactivateFailed, stores] = await Promise.all([
      db.from('crm_members').select('id', { count: 'exact', head: true }).is('anonymised_at', null),
      fetchAllCrm<VoucherState>((from, to) => db.from('crm_vouchers')
        .select('redeemed_at, redeemed_channel, valid_until, shopify_status, expired_at').order('id').range(from, to)),
      fetchAllCrm<{ scanned_at: string }>((from, to) => db.from('crm_scans')
        .select('scanned_at').gte('scanned_at', since30).order('id').range(from, to)),
      db.from('crm_flags').select('id, kind, detail, created_at, voucher_id, member_id').is('resolved_at', null).order('created_at', { ascending: false }).limit(200),
      db.from('crm_vouchers').select('id, code, deactivate_status, deactivate_attempts, deactivate_error, redeemed_at, cm_sale_id, updated_at').eq('deactivate_status', 'failed'),
      db.from('crm_stores').select('id, name, type, active, sort').order('sort').order('name'),
    ])

    const counts = { active: 0, expired: 0, pending: 0, shopify_failed: 0, redeemed_online: 0, redeemed_cm: 0, redeemed_other: 0 }
    for (const v of vouchers) {
      const st = voucherStatus(v, now)
      if (st === 'redeemed_online') counts.redeemed_online++
      else if (st === 'redeemed_cm') counts.redeemed_cm++
      else if (st === 'redeemed_other') counts.redeemed_other++
      else if (st === 'shopify_pending') counts.pending++
      else if (st === 'shopify_failed') counts.shopify_failed++
      else if (st === 'active' || st === 'expired') counts[st]++
    }

    const perDay = new Map<string, number>()
    for (const s of scans) {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(s.scanned_at))
      perDay.set(day, (perDay.get(day) ?? 0) + 1)
    }

    const errors = [members.error, flags.error, deactivateFailed.error, stores.error].filter(Boolean).map((e) => e!.message)
    return json({
      as_of: now.toISOString(),
      totals: {
        members: members.count ?? 0,
        active: counts.active,
        expired: counts.expired,
        pending: counts.pending,
        shopify_failed: counts.shopify_failed,
        redeemed: { online: counts.redeemed_online, cm: counts.redeemed_cm, other: counts.redeemed_other },
        scans_30d: scans.length,
      },
      scans_by_day: [...perDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count })),
      flags: flags.data ?? [],
      deactivate_failed: deactivateFailed.data ?? [],
      stores: stores.data ?? [],
      errors,
    })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Could not load' }, 500)
  }
}
