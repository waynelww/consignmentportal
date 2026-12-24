/**
 * POST/GET /api/cron/cm-pt-pay — every Wednesday 22:10 MYT (pg_cron job xcms-cm-pt-pay, single-use
 * x-cron-token for job 'cm-pt-pay'; or by hand with Authorization: Bearer CRON_SECRET).
 * Calculates the pay week that just ended (Thu–Wed) as a DRAFT and sends ONE in-app notification
 * to the admins. It NEVER approves. An approved week is left alone. ?week=YYYY-MM-DD (a Thursday)
 * picks another week (by hand only).
 * See supabase/migrations/20261227_cm_pt_pay.sql and the handbook "CM PT pay".
 */
import { cronAuthorised } from '@/lib/orders/admin'
import { createServiceClient } from '@/lib/supabase/server'
import { formatRm } from '@/lib/cm/money'
import { isThursday, lastFinishedWeek, weekLabel } from '@/lib/cm/pt-pay'
import { calculateWeek, loadWeek } from '@/lib/cm/pt-pay-db'
import { notifyTeamInApp } from '@/lib/notify'

export const preferredRegion = 'sin1'
export const maxDuration = 60

async function run(request: Request) {
  if (!(await cronAuthorised(request, 'cm-pt-pay'))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const db = await createServiceClient()
  const q = new URL(request.url).searchParams.get('week')
  const weekStart = q && isThursday(q) ? q : lastFinishedWeek(new Date())
  const label = weekLabel(weekStart)
  try {
    const existing = await loadWeek(db, weekStart)
    if (existing?.status === 'approved') {
      console.log(`[cron cm-pt-pay] ${weekStart} already approved: left alone`)
      return Response.json({ ok: true, week_start: weekStart, skipped: 'approved' })
    }
    const { week, result } = await calculateWeek(db, weekStart, null, 'cron_draft')
    const flags = result.flags.length ? ` ${result.flags.length} flag${result.flags.length === 1 ? '' : 's'} to check.` : ''
    const sent = await notifyTeamInApp(db, {
      title: `PT pay ready to check: ${label}`,
      message: `PT pay ready to check: ${label}, total ${formatRm(result.total_pay)}.${flags} Draft only: approve it on the PT pay page.`,
      reference_id: week.id,
      reference_type: 'cm_pt_pay',
    })
    // Counts only: never names, bank details or per-PT pay in logs.
    console.log(`[cron cm-pt-pay] ${weekStart} draft · lines=${result.lines.length} flags=${result.flags.length} notified=${sent}`)
    return Response.json({ ok: true, week_start: weekStart, total_pay: result.total_pay, lines: result.lines.length, flags: result.flags.length, notified: sent })
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 300)
    console.error(`[cron cm-pt-pay] ${weekStart} failed: ${msg}`)
    await notifyTeamInApp(db, {
      title: `PT pay could not be calculated: ${label}`,
      message: `The Wednesday PT pay job failed for ${label}: ${msg}. Open PT pay and press Calculate.`,
      reference_id: null,
      reference_type: 'cm_pt_pay',
    })
    return Response.json({ ok: false, week_start: weekStart, error: msg }, { status: 500 })
  }
}

export const GET = run
export const POST = run
