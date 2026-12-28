/**
 * GET /api/admin/orders — the Orders page: numbers (last 14 days), Needs action (open cases,
 * oldest first), all orders (filters: show, stage, late, region, date; search by order no /
 * phone / email / customer name), the three box counts, Flexship state, targets and their
 * change log. Admin + ops only. Read only.
 *
 * show (the page's status chips and boxes, by the stored stage):
 *   not_shipped   Paid, In Flexship, Label made, Refused (not picked up yet)
 *   on_the_way    Picked up, In transit, Out for delivery
 *   active        paid, not delivered or cancelled, and no open case (the "On the way" box)
 *   delivered     Delivered, Check-in due, Done, delivered in the date range (Paid from/to), or
 *                 in the last 14 days when no range is set
 *   needs_action  orders with an open case
 *
 * channel: '' (all) | web | tiktok | shopee — the list only. The three boxes and the Needs action
 * count always cover every channel. Search also matches TikTok / Shopee order numbers.
 */
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { flexshipConfigured } from '@/lib/flexship/config'
import { normalizePhone } from '@/lib/gang/phone'
import { loadMetrics, loadOpenCases, loadStuckOnStock } from '@/lib/orders/reports'
import { computeStage, dueForStage } from '@/lib/orders/stages'
import { EMAILS_KEY, loadChaseSettings, loadTargets, parseEmails } from '@/lib/orders/targets'
import { mytDateTextToIso } from '@/lib/orders/time'
import { BEFORE_DELIVERY, CASE_TYPE_LABELS, CHANNELS, STAGES, STAGE_LABELS } from '@/lib/orders/types'
import type { OrderRow, Stage } from '@/lib/orders/types'

const PAGE = 50

const NOT_SHIPPED: Stage[] = ['placed_paid', 'in_flexship', 'label', 'refused']
const ON_THE_WAY: Stage[] = ['picked_up', 'in_transit', 'out_for_delivery']
const DELIVERED: Stage[] = ['delivered', 'check_in_due', 'done']
const SHOWS = ['not_shipped', 'on_the_way', 'active', 'delivered', 'needs_action'] as const

/** The latest thing that happened to an order (for "Last update"). */
function lastUpdateAt(o: OrderRow): string | null {
  const ts = [o.paid_at, o.placed_at, o.shopify_fulfilled_at, o.label_at, o.picked_up_at, o.last_scan_at, o.out_for_delivery_at, o.delivered_at, o.problem_scan_at]
    .filter((x): x is string => !!x)
  return ts.length ? ts.reduce((a, b) => (new Date(b).getTime() > new Date(a).getTime() ? b : a)) : null
}

export async function GET(request: Request) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const db = auth.db
  const sp = new URL(request.url).searchParams
  const now = new Date()
  const t = await loadTargets(db)

  // ── All orders, filtered ──
  const stage = sp.get('stage') ?? ''
  const late = sp.get('late') === '1'
  const region = sp.get('region') ?? ''
  const from = sp.get('from') ? mytDateTextToIso(sp.get('from')!) : null
  const to = sp.get('to') ? mytDateTextToIso(sp.get('to')!) : null
  const q = (sp.get('q') ?? '').trim()
  const page = Math.max(0, Number(sp.get('page') ?? 0) || 0)
  const show = (SHOWS as readonly string[]).includes(sp.get('show') ?? '') ? (sp.get('show') as (typeof SHOWS)[number]) : ''
  const fourteen = new Date(now.getTime() - 14 * 86400_000)
  const channel = (CHANNELS as readonly string[]).includes(sp.get('channel') ?? '') ? sp.get('channel')! : ''

  // Open cases first: "Needs action" and the "On the way" box are about which orders have one.
  const needs = await loadOpenCases(db, now, t)
  const openOrderIds = [...new Set(needs.map((n) => n.case.order_tracking_id).filter(Boolean))] as string[]
  const notIn = `(${openOrderIds.join(',')})`

  let query = db.from('order_tracking').select('*', { count: 'exact' })
  if ((STAGES as readonly string[]).includes(stage)) query = query.eq('stage', stage)
  if (show === 'not_shipped') query = query.in('stage', NOT_SHIPPED)
  if (show === 'on_the_way') query = query.in('stage', ON_THE_WAY)
  if (show === 'active') {
    query = query.in('stage', BEFORE_DELIVERY)
    if (openOrderIds.length) query = query.not('id', 'in', notIn)
  }
  if (show === 'delivered') {
    query = query.in('stage', DELIVERED)
    if (!from && !to) query = query.gte('delivered_at', fourteen.toISOString())
  }
  if (show === 'needs_action') query = query.in('id', openOrderIds.length ? openOrderIds : ['00000000-0000-0000-0000-000000000000'])
  if (late) query = query.lt('due_at', now.toISOString()).in('stage', BEFORE_DELIVERY).eq('is_test', false)
  if (region === 'peninsula' || region === 'east') query = query.eq('region', region)
  if (channel) query = query.eq('channel', channel)
  if (from) query = query.gte('paid_at', from)
  if (to) query = query.lt('paid_at', new Date(new Date(to).getTime() + 86400_000).toISOString())
  if (q) {
    const safe = q.replace(/[%_\\,()]/g, '')
    if (safe.includes('@')) query = query.ilike('email', `%${safe}%`)
    else {
      const digits = safe.replace(/\D/g, '')
      const phone = digits.length >= 9 ? normalizePhone(digits) : null
      // TikTok / Shopee order numbers are long digit (or digit+letter) strings: also match them.
      if (phone) query = query.or(`phone.eq.${phone},order_name.ilike.%${digits}%,marketplace_order_id.ilike.%${safe}%`)
      else if (/^#?\d+$/.test(safe)) query = query.or(`order_name.ilike.%${safe.replace(/^#/, '')}%,marketplace_order_id.ilike.%${safe.replace(/^#/, '')}%`)
      else query = query.or(`order_name.ilike.%${safe.replace(/^#/, '')}%,customer_name.ilike.%${safe}%,marketplace_order_id.ilike.%${safe}%`)
    }
  }
  const { data: rows, count, error } = await query
    .order('paid_at', { ascending: false, nullsFirst: false })
    .range(page * PAGE, page * PAGE + PAGE - 1)
  if (error) return json({ error: error.message }, 500)

  const ids = (rows ?? []).map((r) => r.id as string)
  const { data: openCaseRows } = ids.length
    ? await db.from('cases').select('order_tracking_id').in('order_tracking_id', ids).in('status', ['open', 'acknowledged'])
    : { data: [] }
  const openCount = new Map<string, number>()
  for (const c of (openCaseRows ?? []) as { order_tracking_id: string }[]) openCount.set(c.order_tracking_id, (openCount.get(c.order_tracking_id) ?? 0) + 1)

  const orders = ((rows ?? []) as OrderRow[]).map((o) => {
    const st = computeStage(o, now, t) as Stage
    const due = dueForStage(o, st, t)
    const lateMs = due && !o.is_test && BEFORE_DELIVERY.includes(st) && now > due ? now.getTime() - due.getTime() : 0
    return {
      order_name: o.order_name, channel: o.channel, marketplace_order_id: o.marketplace_order_id ?? null, stage: st, stage_label: STAGE_LABELS[st], paid_at: o.paid_at, region: o.region,
      customer_name: o.customer_name, ship_state: o.ship_state, due_at: due?.toISOString() ?? null, late_ms: lateMs,
      open_cases: openCount.get(o.id) ?? 0, tracking_no: o.tracking_no ?? o.shopify_tracking_no, is_test: o.is_test,
      flexship_status: o.flexship_status, last_update_at: lastUpdateAt(o),
    }
  })

  // ── The three boxes (same date range and region as the list; not the search or chips) ──
  const countQ = () => {
    let c = db.from('order_tracking').select('id', { count: 'exact', head: true })
    if (region === 'peninsula' || region === 'east') c = c.eq('region', region)
    if (from) c = c.gte('paid_at', from)
    if (to) c = c.lt('paid_at', new Date(new Date(to).getTime() + 86400_000).toISOString())
    return c
  }
  let activeQ = countQ().in('stage', BEFORE_DELIVERY)
  if (openOrderIds.length) activeQ = activeQ.not('id', 'in', notIn)
  let deliveredQ = countQ().in('stage', DELIVERED)
  if (!from && !to) deliveredQ = deliveredQ.gte('delivered_at', fourteen.toISOString())
  const needsQ = openOrderIds.length ? countQ().in('id', openOrderIds) : null
  const [activeC, deliveredC, needsC] = await Promise.all([activeQ, deliveredQ, needsQ])
  const counts = { needs_action: needsC?.count ?? 0, active: activeC.count ?? 0, delivered: deliveredC.count ?? 0, delivered_window: from || to ? 'range' : '14d' }

  // ── Numbers ──
  const [metrics, stuckOnStock, chase] = await Promise.all([
    loadMetrics(db, fourteen, now, now, t), loadStuckOnStock(db), loadChaseSettings(db),
  ])

  // ── Runs: last sync, last Flexship read, last test ──
  const { data: runs } = await db.from('order_tracker_runs').select('kind, started_at, finished_at, ok, flexship_connected, flexship_ok, flexship_error, summary')
    .in('kind', ['sync', 'refresh', 'flexship_test']).order('started_at', { ascending: false }).limit(20)
  const runList = (runs ?? []) as { kind: string; started_at: string; finished_at: string | null; ok: boolean | null; flexship_connected: boolean | null; flexship_ok: boolean | null; flexship_error: string | null; summary: unknown }[]
  const lastSync = runList.find((r) => r.kind !== 'flexship_test' && r.finished_at) ?? null
  const lastFlexshipRead = runList.find((r) => r.kind !== 'flexship_test' && r.flexship_connected && r.finished_at) ?? null
  const lastTest = runList.find((r) => r.kind === 'flexship_test') ?? null

  const { data: emailsRow } = await db.from('settings').select('value').eq('key', EMAILS_KEY).maybeSingle()
  const { data: log } = await db.from('order_tracker_settings_log').select('key, old_value, new_value, changed_by_name, changed_at').order('changed_at', { ascending: false }).limit(20)

  return json({
    now: now.toISOString(),
    role: auth.role,
    metrics,
    needs_action: needs.map((n) => ({
      id: n.case.id, case_no: n.case.case_no, order_name: n.case.order_name, type: n.case.type,
      type_label: CASE_TYPE_LABELS[n.case.type] ?? n.case.type, status: n.case.status, summary: n.case.summary,
      opened_at: n.case.opened_at, late_ms: n.lateMs, stage: n.stage, promised_update_at: n.case.promised_update_at,
      customer_name: n.case.customer_name,
      channel: n.channel,
      promised_overdue: n.promisedOverdue,
    })),
    orders, total: count ?? 0, page, page_size: PAGE, counts,
    flexship: {
      configured: flexshipConfigured(),
      last_read: lastFlexshipRead ? { at: lastFlexshipRead.finished_at, ok: lastFlexshipRead.flexship_ok, error: lastFlexshipRead.flexship_error } : null,
      last_test: lastTest ? { at: lastTest.finished_at ?? lastTest.started_at, ok: lastTest.ok, summary: lastTest.summary } : null,
    },
    last_sync: lastSync ? { at: lastSync.finished_at, ok: lastSync.ok, summary: lastSync.summary } : null,
    targets: t,
    stuck_on_stock: stuckOnStock,
    chase_whatsapp: chase.whatsapp,
    chase_send: chase.send,
    emails: parseEmails((emailsRow as { value?: string } | null)?.value).join(', '),
    targets_log: log ?? [],
  })
}
