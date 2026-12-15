import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireEventsAccess } from '@/lib/events/target-api'
import { loadBonusSettings, loadEventTarget, eventDays } from '@/lib/pos/server'
import { tierHit, tiersForDay } from '@/lib/pos/bonus'
import { pickMvp } from '@/lib/pos/mvp'
import { summariseProductsSold, TYPE_LABELS, type SoldSale } from '@/lib/pos/products-sold'
import { teamGoalAmount } from '@/lib/pos/goal'
import type { DaySummaryInput, ManagementExtras } from '@/lib/events/day-summary'

const r2 = (n: number) => Math.round(n * 100) / 100
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function addDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
}
function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
}

// GET /api/events/[eventId]/day-summary?day=YYYY-MM-DD
// Admin/ops only. The figures behind the two end-of-day WhatsApp summaries.
// Part-timers never call this. Test events work here too (their own page).
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const ctx = await requireEventsAccess()
  if (ctx.error) return ctx.error
  const { eventId } = await params
  const day = request.nextUrl.searchParams.get('day') ?? ''
  if (!DAY_RE.test(day)) return Response.json({ error: 'day must be YYYY-MM-DD' }, { status: 400 })
  const db = await createServiceClient()

  const { data: event } = await db.from('events').select('id, name, start_date, end_date').eq('id', eventId).maybeSingle()
  if (!event) return Response.json({ error: 'Event not found' }, { status: 404 })

  const [{ data: rows, error }, { data: wRows, error: wErr }, target, settings, { data: staffRows }] = await Promise.all([
    db.from('pos_sales')
      .select('id, staff_id, event_day, total, discount_amount, voided_at, bonus_eligible_amount, discount_label, pos_sale_items(product_id, name, sku, qty, stock_qty, unit_price, is_pair, products(category, image_url))')
      .eq('event_id', eventId),
    db.from('pos_writeoffs').select('event_day, qty, voided_at').eq('event_id', eventId),
    loadEventTarget(db, eventId),
    loadBonusSettings(db),
    db.from('event_staff').select('pos_staff(id, name)').eq('event_id', eventId),
  ])
  if (error) return Response.json({ error: error.message }, { status: 500 })
  if (wErr) return Response.json({ error: wErr.message }, { status: 500 })

  const names = new Map<string, string>()
  for (const s of (staffRows ?? []) as unknown as { pos_staff: { id: string; name: string } | null }[]) if (s.pos_staff) names.set(s.pos_staff.id, s.pos_staff.name)

  type Row = {
    id: string; staff_id: string; event_day: string; total: number | string; discount_amount: number | string
    voided_at: string | null; bonus_eligible_amount: number | string; discount_label: string | null
    pos_sale_items: { product_id: string; name: string; sku: string; qty: number; stock_qty: number; unit_price: number | string; is_pair: boolean; products: { category: string | null; image_url: string | null } | null }[]
  }
  const sales = ((rows ?? []) as unknown as Row[]).map((r) => ({
    staff_id: r.staff_id,
    name: names.get(r.staff_id) ?? '—',
    event_day: r.event_day,
    total: Number(r.total),
    discount_amount: Number(r.discount_amount),
    voided_at: r.voided_at,
    eligible: Number(r.bonus_eligible_amount),
    discount_label: r.discount_label,
    items: (r.pos_sale_items ?? []).map((i) => ({
      product_id: i.product_id, name: i.name, sku: i.sku, qty: i.qty, stock_qty: i.stock_qty,
      unit_price: Number(i.unit_price), is_pair: i.is_pair, category: i.products?.category ?? null, image_url: i.products?.image_url ?? null,
    })),
  }))
  const live = sales.filter((s) => !s.voided_at)
  const upTo = live.filter((s) => s.event_day <= day)
  const onDay = live.filter((s) => s.event_day === day)

  // Per part-timer per day: sales, bonus-counted amount, tier (same rule as the admin POS table).
  const groupKey = (staffId: string, d: string) => `${staffId}|${d}`
  const groups = new Map<string, { staff_id: string; name: string; day: string; total: number; eligible: number }>()
  for (const s of upTo) {
    const k = groupKey(s.staff_id, s.event_day)
    const g = groups.get(k) ?? { staff_id: s.staff_id, name: s.name, day: s.event_day, total: 0, eligible: 0 }
    g.total += s.total; g.eligible += s.eligible
    groups.set(k, g)
  }
  let bonusesSoFar = 0
  const people: { name: string; sales: number; tier: 0 | 1 | 2 | 3 }[] = []
  for (const g of groups.values()) {
    const tiers = target ? tiersForDay(event.start_date, g.day, target.days) : null
    const hit = tierHit(g.eligible, tiers, settings)
    bonusesSoFar += hit.bonus
    if (g.day === day) people.push({ name: g.name, sales: r2(g.total), tier: hit.tier })
  }

  const dayTeamSales = r2(onDay.reduce((a, s) => a + s.total, 0))
  const cumulativeSales = r2(upTo.reduce((a, s) => a + s.total, 0))
  const fixedCost = target ? target.fixed_cost : null
  const goal = target ? teamGoalAmount(target.fixed_cost, settings.profit_unlock_amount) : null

  // MVP leader so far (whole event up to this day; live sales only).
  const mvpBase = new Map<string, { staff_id: string; name: string; total: number; days: Set<string> }>()
  for (const s of upTo) {
    const g = mvpBase.get(s.staff_id) ?? { staff_id: s.staff_id, name: s.name, total: 0, days: new Set<string>() }
    g.total += s.total; g.days.add(s.event_day)
    mvpBase.set(s.staff_id, g)
  }
  const mvp = pickMvp([...mvpBase.values()].map((g) => ({ staff_id: g.staff_id, name: g.name, total: r2(g.total), days: g.days.size })))

  // Stock sold by type on this day (pairs; patches and free patches are listed by the same rule as Products sold).
  const soldSales: SoldSale[] = onDay.map((s) => ({
    event_day: s.event_day, voided_at: s.voided_at, discount_amount: s.discount_amount, discount_label: s.discount_label,
    items: s.items.map(({ is_pair: _p, ...i }) => i),
  }))
  const products = summariseProductsSold(soldSales, day)
  const types = products.types.map((t) => ({ label: TYPE_LABELS[t.key] ?? t.label, qty: t.qty }))

  // Write-offs on this day (live entries only; pairs written off).
  const wLive = ((wRows ?? []) as { event_day: string; qty: number; voided_at: string | null }[]).filter((w) => !w.voided_at && w.event_day === day)
  const writeoffs = { entries: wLive.length, qty: wLive.reduce((a, w) => a + Number(w.qty), 0) }

  // Tomorrow's per-person tiers, if there is another event day.
  const tomorrow = addDay(day, 1)
  let tomorrowInfo: DaySummaryInput['tomorrow'] = null
  if (target && eventDays(event.start_date, event.end_date).includes(tomorrow)) {
    const t = tiersForDay(event.start_date, tomorrow, target.days)
    if (t) tomorrowInfo = { label: dayLabel(tomorrow), perPerson: t.tiers }
  }

  const input: DaySummaryInput = {
    eventName: event.name,
    dayLabel: dayLabel(day),
    dayTeamSales,
    cumulativeSales,
    goal,
    bonusTiers: [settings.bonus_tier1, settings.bonus_tier2, settings.bonus_tier3],
    people: people.sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name)),
    tomorrow: tomorrowInfo,
  }
  const extra: Omit<ManagementExtras, 'similar' | 'similarNote'> = {
    fixedCost,
    profitSoFar: fixedCost == null ? null : r2(cumulativeSales - fixedCost),
    bonusesSoFar: r2(bonusesSoFar),
    mvp: mvp ? { name: mvp.name, average: mvp.average } : null,
    types,
    writeoffs,
  }
  return Response.json({ input, extra, has_target: !!target, event_days: eventDays(event.start_date, event.end_date) })
}
