// Admin/ops only. Part-timers never reach this route.
import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireEventsAccess, loadProfitUnlockAmount } from '@/lib/events/target-api'
import { createServiceClient } from '@/lib/supabase/server'
import { costLines } from '@/lib/pos/goal'
import { buildSimilarView } from '@/lib/event-history/card'
import { normalizeCategory, inclusiveDays } from '@/lib/event-history/rules'
import type { HistoryRow } from '@/lib/event-history/similar'
import { loadTestEventIds, isTestEvent, withoutTestRows } from '@/lib/events/test-events'

export async function GET(request: NextRequest) {
  const access = await requireEventsAccess()
  if ('error' in access) return access.error
  const eventId = z.string().uuid().safeParse(request.nextUrl.searchParams.get('eventId'))
  if (!eventId.success) return Response.json({ error: 'eventId required' }, { status: 400 })

  const supabase = await createServiceClient()
  const { data: ev } = await supabase.from('events').select('id, start_date, end_date, category').eq('id', eventId.data).maybeSingle()
  if (!ev) return Response.json({ error: 'Event not found' }, { status: 404 })

  // Test events get no similar-event stats or crew check (events.is_test).
  const testIds = await loadTestEventIds(supabase)
  if (isTestEvent(testIds, ev.id)) return Response.json({ view: null, test_event: true })

  const { data: target } = await supabase
    .from('event_targets')
    .select('fixed_cost, pt_days, tier1_total, tier2_total, tier3_total')
    .eq('event_id', eventId.data)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const unlock = await loadProfitUnlockAmount()
  const { data: hist } = await supabase
    .from('event_history')
    .select('id, event_id, name, category, days, sales, rental, pt_cost, pt_days, ft_cost, delivery, start_date')
    .or(`event_id.is.null,event_id.neq.${eventId.data}`)
  // Rows of test events are never history.
  const history: HistoryRow[] = withoutTestRows(hist ?? [], testIds).map((h) => ({
    id: h.id, name: h.name, category: normalizeCategory(h.category), days: h.days, sales: Number(h.sales),
    rental: Number(h.rental), pt_cost: Number(h.pt_cost), pt_days: h.pt_days, ft_cost: Number(h.ft_cost),
    delivery: Number(h.delivery), start_date: h.start_date,
  }))

  const fixed = Number(target?.fixed_cost ?? 0)
  const lines = costLines(fixed, unlock)
  const view = buildSimilarView({
    history,
    category: normalizeCategory(ev.category),
    days: inclusiveDays(ev.start_date, ev.end_date ?? ev.start_date),
    plannedPtDays: Number(target?.pt_days ?? 0),
    coverLine: lines.cover,
    unlockLine: lines.unlock,
    tiers: [
      { label: 'Tier 1', amount: Number(target?.tier1_total ?? 0) },
      { label: 'Tier 2', amount: Number(target?.tier2_total ?? 0) },
      { label: 'Tier 3', amount: Number(target?.tier3_total ?? 0) },
    ],
  })
  return Response.json({ view })
}
