import { requireCrmAdmin, json } from '@/lib/crm/admin'

export const dynamic = 'force-dynamic'

// Malaysian calendar day (YYYY-MM-DD) for grouping scans.
const mytDay = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)

// GET /api/admin/crm/overview — counts, the last 30 days of scans, and everything needing attention.
export async function GET() {
  const auth = await requireCrmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const nowIso = new Date().toISOString()
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString()

  const [members, vouchers, scans, flags, deactivateFailed, stores] = await Promise.all([
    db.from('crm_members').select('id', { count: 'exact', head: true }),
    db.from('crm_vouchers').select('redeemed_channel, redeemed_at, valid_until, shopify_status'),
    db.from('crm_scans').select('scanned_at').gte('scanned_at', since30),
    db.from('crm_flags').select('id, kind, detail, created_at, voucher_id, member_id').is('resolved_at', null).order('created_at', { ascending: false }).limit(200),
    db.from('crm_vouchers').select('id, code, deactivate_status, deactivate_attempts, deactivate_error, redeemed_at, cm_sale_id, updated_at').eq('deactivate_status', 'failed'),
    db.from('crm_stores').select('id, name, active, sort').order('sort').order('name'),
  ])

  const now = Date.now()
  const vs = (vouchers.data ?? []) as { redeemed_channel: string | null; redeemed_at: string | null; valid_until: string; shopify_status: string }[]
  const byChannel = { online: 0, cm: 0, shopify_other: 0 }
  let active = 0, expired = 0, pending = 0
  for (const v of vs) {
    if (v.redeemed_channel && v.redeemed_channel in byChannel) byChannel[v.redeemed_channel as keyof typeof byChannel]++
    else if (v.shopify_status !== 'active') pending++
    else if (new Date(v.valid_until).getTime() <= now) expired++
    else active++
  }

  const perDay = new Map<string, number>()
  for (const s of (scans.data ?? []) as { scanned_at: string }[]) {
    const d = mytDay(new Date(s.scanned_at))
    perDay.set(d, (perDay.get(d) ?? 0) + 1)
  }

  return json({
    as_of: nowIso,
    totals: {
      members: members.count ?? 0,
      active, expired, pending,
      redeemed: byChannel,
      scans_30d: (scans.data ?? []).length,
    },
    scans_by_day: [...perDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count })),
    flags: flags.data ?? [],
    deactivate_failed: deactivateFailed.data ?? [],
    stores: stores.data ?? [],
    errors: [members.error, vouchers.error, scans.error, flags.error, deactivateFailed.error, stores.error]
      .filter(Boolean).map((e) => e!.message),
  })
}
