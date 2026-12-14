import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { posSession } from '@/lib/pos/session'
import { loadBonusSettings, loadEventTarget, loadTeamGoal, loadLiveTeamSales } from '@/lib/pos/server'
import { buildMeDays } from '@/lib/pos/pt-views'
import { sellingOpen } from '@/lib/pos/selling'
import { todayMYT } from '@/lib/sales/last-sale'

// GET — the signed-in part-timer's own numbers: today's sales, every event day
// so far (sales, tiers, bonus), the daily bonus tiers, the team goal AMOUNT and
// whether it is reached. Never event profit, fixed cost, the unlock amount or
// anything about the MVP (see FORBIDDEN_PT_KEYS in lib/pos/pt-views.ts).
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const db = await createServiceClient()
  const s = await posSession(request, db, eventId)
  if (!s) return Response.json({ error: 'Signed out' }, { status: 401 })

  const today = todayMYT()
  const [{ data, error }, target, settings, teamSales] = await Promise.all([
    db.from('pos_sales')
      .select('event_day, payment_method, discount_amount, total, bonus_eligible_amount, pos_sale_items(qty, is_pair)')
      .eq('event_id', eventId).eq('staff_id', s.staff.id).is('voided_at', null),
    loadEventTarget(db, eventId),
    loadBonusSettings(db),
    loadLiveTeamSales(db, eventId).catch(() => null),
  ])
  if (error) return Response.json({ error: error.message }, { status: 500 })
  if (!teamSales) return Response.json({ error: 'Could not load the team goal' }, { status: 500 })

  const rows = data ?? []
  const r2 = (n: number) => Math.round(n * 100) / 100
  const split = { cash: 0, card: 0, qr: 0 } as Record<'cash' | 'card' | 'qr', number>
  const todayTot = { sales_count: 0, pairs: 0, total: 0, discounts: 0 }
  const perDay = new Map<string, { day: string; total: number; eligible: number }>()
  for (const r of rows) {
    const g = perDay.get(r.event_day) ?? { day: r.event_day, total: 0, eligible: 0 }
    g.total += Number(r.total); g.eligible += Number(r.bonus_eligible_amount)
    perDay.set(r.event_day, g)
    if (r.event_day !== today) continue
    split[r.payment_method as 'cash' | 'card' | 'qr'] += Number(r.total)
    todayTot.sales_count++; todayTot.total += Number(r.total); todayTot.discounts += Number(r.discount_amount)
    for (const i of (r.pos_sale_items ?? []) as { qty: number; is_pair: boolean }[]) if (i.is_pair) todayTot.pairs += i.qty
  }

  const days = buildMeDays({
    startDate: s.event.start_date, endDate: s.event.end_date, today, targetDays: target?.days ?? [],
    bonus: settings, rows: [...perDay.values()],
  })
  const goal = await loadTeamGoal(db, eventId, teamSales)
  return Response.json({
    today,
    selling: { open: sellingOpen(s.event.start_date, today), opens_on: s.event.start_date },
    today_summary: {
      sales_count: todayTot.sales_count, pairs: todayTot.pairs, total: r2(todayTot.total), discounts: r2(todayTot.discounts),
      split: { cash: r2(split.cash), card: r2(split.card), qr: r2(split.qr) },
    },
    bonus_amounts: [settings.bonus_tier1, settings.bonus_tier2, settings.bonus_tier3],
    days,
    // Team goal amount and whether reached only. null = no Event Target saved yet.
    team_goal: goal ? { amount: goal.amount, reached: goal.reached, to_go: goal.to_go } : null,
  })
}
