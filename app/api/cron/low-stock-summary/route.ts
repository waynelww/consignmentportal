/**
 * GET /api/cron/low-stock-summary
 * Driven by .github/workflows/low-stock-summary.yml at 09:00 MYT daily.
 *
 * 1. Recalculates the 4-month plan levels for active stores (stores on the
 *    plan get their plan_level refreshed from the latest sales).
 * 2. Emails one summary to the operator address in the low_stock_alert_email
 *    setting: stores needing restock, worst first, with their low codes.
 *    This is the only low-stock alert: no in-app, push or WhatsApp.
 */
import { type NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { sendLowStockSummaryEmail, sendStockKpiEmail, type LowStockSummaryStore } from '@/lib/email/send-email'
import { lastCompletedWeek } from '@/lib/stock-kpi/evaluate'
import { loadKpiSettings } from '@/lib/stock-kpi/settings'
import { recordDailySnapshot } from '@/lib/stock-kpi/snapshot'
import { buildWeeklyReport, renderWeeklyReport } from '@/lib/stock-kpi/report'
import { recalcStockPlan, loadStockSnapshot } from '@/lib/restock/low-stock-data'
import { loadLowStockSettings } from '@/lib/restock/low-stock-settings'
import { malaysiaToday } from '@/lib/restock/wayne-calc'
import { formatStoreStock } from '@/lib/restock/low-stock'

export const maxDuration = 300

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization')
  const keyParam = request.nextUrl.searchParams.get('key')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}` && keyParam !== process.env.CRON_SECRET) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const db = await createServiceClient()
  const settings = await loadLowStockSettings(db)

  let plan
  try {
    plan = await recalcStockPlan({ db })
  } catch (err) {
    // Still send the summary on the last known plan levels.
    console.error('[cron low-stock-summary] plan recalc failed:', err)
    plan = { error: err instanceof Error ? err.message : String(err) }
  }

  const snapshot = await loadStockSnapshot(db, settings)
  const needing = snapshot.filter((s) => s.summary.needs_restock)

  // Weekly stock KPI history: record today before the email, so a failed
  // send (and the workflow's retry) never loses the day.
  const kpiSettings = await loadKpiSettings(db)
  let kpiSnapshot: unknown
  try {
    kpiSnapshot = await recordDailySnapshot(db, kpiSettings)
  } catch (err) {
    console.error('[cron low-stock-summary] stock KPI snapshot failed:', err)
    kpiSnapshot = { error: err instanceof Error ? err.message : String(err) }
  }

  const stores: LowStockSummaryStore[] = needing.map((s) => ({
    store_name: s.store_name,
    store_code: s.store_code,
    on_hand: s.summary.on_hand,
    stocked: s.summary.stocked,
    pct: s.summary.pct_of_stocked ?? 0,
    codes: s.codes.map((c) => ({
      sku: c.sku ?? '—',
      name: c.name ?? 'Unknown product',
      on_hand: c.on_hand,
      threshold: c.threshold,
      status: c.status === 'out_of_stock' ? 'out_of_stock' : 'low_stock',
    })),
  }))

  const date = malaysiaToday()
  await sendLowStockSummaryEmail({
    to: settings.alertEmail,
    date,
    stores,
    storesChecked: snapshot.length,
  })

  // Mondays: the weekly stock KPI report for the Mon–Sun week just ended.
  let kpiReport: unknown = null
  if (new Date(`${date}T00:00:00Z`).getUTCDay() === 1) {
    try {
      const { start, end } = lastCompletedWeek(date)
      const week = await buildWeeklyReport(db, kpiSettings, start, end)
      const email = renderWeeklyReport(week, kpiSettings)
      await sendStockKpiEmail({ to: kpiSettings.reportEmail, cc: kpiSettings.ccEmail, ...email })
      kpiReport = { sent: true, subject: email.subject }
    } catch (err) {
      console.error('[cron low-stock-summary] stock KPI report failed:', err)
      kpiReport = { error: err instanceof Error ? err.message : String(err) }
    }
  }

  return Response.json({
    ok: true,
    date,
    plan,
    stock_kpi: { snapshot: kpiSnapshot, weekly_report: kpiReport },
    stores_checked: snapshot.length,
    stores_needing_restock: needing.length,
    lines: needing.map((s) => `${s.store_code} ${s.store_name}: ${formatStoreStock(s.summary)}`),
  })
}
