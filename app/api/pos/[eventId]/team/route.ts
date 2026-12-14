import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { posSession } from '@/lib/pos/session'
import { loadLiveTeamSales, loadTeamGoal } from '@/lib/pos/server'
import { buildLeaderboard } from '@/lib/pos/pt-views'
import { todayMYT } from '@/lib/sales/last-sale'

// GET ?scope=today|all — team leaderboard for the signed-in part-timer: names,
// sales, days worked, average per day, team total, and the team goal AMOUNT and
// whether it is reached. Never event profit, fixed cost or MVP.
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const db = await createServiceClient()
  const s = await posSession(request, db, eventId)
  if (!s) return Response.json({ error: 'Signed out' }, { status: 401 })

  const scope = request.nextUrl.searchParams.get('scope') === 'all' ? 'all' : 'today'
  const today = todayMYT()
  const sales = await loadLiveTeamSales(db, eventId).catch(() => null)
  if (!sales) return Response.json({ error: 'Could not load the team totals' }, { status: 500 })

  const board = buildLeaderboard(sales.map((x) => ({ staff_id: x.staff_id, name: x.name, day: x.event_day, total: x.total })), scope, today)
  const goal = await loadTeamGoal(db, eventId, sales)
  return Response.json({
    scope,
    today,
    me_id: s.staff.id,
    team_total: board.team_total,
    rows: board.rows,
    team_goal: goal ? { amount: goal.amount, reached: goal.reached, to_go: goal.to_go } : null,
  })
}
