// /admin/gdex list (admin + ops). Rows carry no customer address or phone.
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { envBanner, gdexConfig, GDEX_TRACKING_URL } from '@/lib/gdex/env'
import { OPEN_STATUSES, publicPickup, type GdexPickup } from '@/lib/gdex/pickups'

export const preferredRegion = 'sin1'

const FILTERS: Record<string, string[] | null> = {
  open: ['draft', 'failed', ...OPEN_STATUSES],
  picked_up: ['picked_up', 'in_transit', 'delivered'],
  cancelled: ['cancelled'],
  all: null,
}

export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const url = new URL(request.url)
  const filter = url.searchParams.get('filter') ?? 'open'
  const q = (url.searchParams.get('q') ?? '').trim().replace(/[^\w#-]/g, '').slice(0, 40)
  const statuses = Object.hasOwn(FILTERS, filter) ? FILTERS[filter] : FILTERS.open
  const cfg = gdexConfig()
  let query = auth.db.from('gdex_pickups').select('*').order('created_at', { ascending: false }).limit(200)
  // Test (sandbox) and live pickups never mix: each deployment lists its own.
  if (cfg.env) query = query.eq('env', cfg.env)
  if (statuses) query = query.in('status', statuses)
  if (q) {
    const bare = q.replace(/^#/, '')
    query = query.or(`order_no.ilike.%${bare}%,consignment_no.ilike.%${bare}%`)
  }
  const { data, error } = await query
  if (error) return json({ error: `GDEX pickups not readable: ${error.message.slice(0, 120)}` }, 500)
  return json({
    env: cfg.env, banner: envBanner(cfg.env), missing: cfg.missing, host: cfg.host,
    pickups: ((data ?? []) as GdexPickup[]).map((p) => ({ ...publicPickup(p), tracking_link: p.consignment_no ? GDEX_TRACKING_URL(p.consignment_no) : null })),
  })
}
