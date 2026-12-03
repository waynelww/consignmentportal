/**
 * GET /api/cron/stock-kpi   (CRON_SECRET via Bearer header or ?key=)
 *
 * Normally driven by /api/cron/low-stock-summary (09:00 MYT daily): that job
 * records the daily snapshot and sends the weekly report on Mondays. This
 * route runs either piece on demand:
 *   ?action=snapshot                 record today's stock
 *   ?action=report                   JSON for the last completed Mon–Sun week
 *   ?action=report&end=YYYY-MM-DD    week ending that day (start = end − 6)
 *   ...&format=html                  the email body, for a look
 *   ...&send=1                       email it to the report recipients
 */
import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { malaysiaToday } from '@/lib/restock/wayne-calc'
import { sendStockKpiEmail } from '@/lib/email/send-email'
import { addDays, lastCompletedWeek } from '@/lib/stock-kpi/evaluate'
import { loadKpiSettings } from '@/lib/stock-kpi/settings'
import { recordDailySnapshot } from '@/lib/stock-kpi/snapshot'
import { buildWeeklyReport, renderWeeklyReport } from '@/lib/stock-kpi/report'

export const maxDuration = 300

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const authHeader = request.headers.get('authorization')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}` && params.get('key') !== process.env.CRON_SECRET) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const db = await createServiceClient()
  const settings = await loadKpiSettings(db)
  const action = params.get('action') ?? 'report'

  if (action === 'snapshot') {
    return Response.json({ ok: true, snapshot: await recordDailySnapshot(db, settings) })
  }
  if (action !== 'report') {
    return Response.json({ error: 'action must be snapshot or report' }, { status: 400 })
  }

  const end = params.get('end')
  if (end && !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return Response.json({ error: 'end must be YYYY-MM-DD' }, { status: 400 })
  }
  const { start, end: weekEnd } = end ? { start: addDays(end, -6), end } : lastCompletedWeek(malaysiaToday())
  const week = await buildWeeklyReport(db, settings, start, weekEnd)
  const email = renderWeeklyReport(week, settings)

  if (params.get('send') === '1') {
    await sendStockKpiEmail({ to: settings.reportEmail, cc: settings.ccEmail, ...email })
  }
  if (params.get('format') === 'html') {
    return new Response(`<!doctype html><meta charset="utf-8"><div style="max-width:640px;margin:24px auto;font-family:Arial,sans-serif">${email.body}</div>`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  }
  return Response.json({ ok: true, sent: params.get('send') === '1', subject: email.subject, week })
}
