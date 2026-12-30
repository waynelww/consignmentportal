import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, csvDownload, json, readBody, wantsCsv } from '@/lib/cm/admin-http'
import { addDays, flagText, isThursday, weekLabel } from '@/lib/cm/pt-pay'
import { SHIFT_LABEL, kioskSourceFor } from '@/lib/cm/pt-pay-config'
import { loadKiosks } from '@/lib/cm/kiosk-db'
import { kioskShort } from '@/lib/cm/kiosks'
import { salesSourceText } from '@/lib/cm/pt-pay-sources'
import { approveWeek, calculateWeek, loadEvents, loadLines, loadWeek, profileNames, reopenWeek, writeWeekToSheet } from '@/lib/cm/pt-pay-db'
import { ptPayError } from '@/lib/cm/pt-pay-http'
import { serviceAccountEmail } from '@/lib/google/sheets'

export const maxDuration = 60

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dow = (d: string) => DOW[new Date(`${d}T00:00:00Z`).getUTCDay()]

/**
 * One pay week across every kiosk: saved lines (each labelled with its kiosk), flags, per-PT
 * totals, log. No bank numbers (see /payout). Not per kiosk: ?kiosk= is ignored here.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ weekStart: string }> }) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const { weekStart } = await params
  if (!isThursday(weekStart)) return apiError('A pay week starts on a Thursday.', 400)
  try {
    const [week, kiosks] = await Promise.all([loadWeek(db, weekStart), loadKiosks(db)])
    const lines = week ? await loadLines(db, week.id) : []
    if (wantsCsv(request.nextUrl.searchParams)) {
      if (!week) return apiError('This week has not been calculated yet.', 404)
      return csvDownload(`cm-pt-pay-${weekStart}`,
        ['date', 'day', 'kiosk', 'shift', 'pt', 'hours', 'sales', 'commission_tier', 'base_pay', 'commission', 'pay', 'full_day', 'note', 'status'],
        lines.map((l) => [l.business_day, dow(l.business_day), l.kiosk ?? 'CM', SHIFT_LABEL[l.shift], l.staff_name, l.hours, l.sales.toFixed(2),
          l.commission_tier, l.base_pay?.toFixed(2) ?? '', l.commission.toFixed(2), l.pay?.toFixed(2) ?? '', l.full_day, l.note, week.status]))
    }
    const cm = kiosks.find((k) => k.code === 'cm')
    // Weeks saved before kiosks have no kiosk on their days: they are Central Market's.
    const days = (week?.totals?.days ?? []).map((d) => (d.kiosk_id ? d : { ...d, kiosk_id: cm?.id, kiosk: 'CM' }))
    const kioskLabels = [...new Set(days.map((d) => d.kiosk ?? 'CM'))]
    const weekDates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
    // Saved with the week when calculated; before that, what Calculate will use (kiosks open this week).
    const sourceParts = week?.totals?.kiosk_sources
      ?? (week?.totals?.day_sources ? [{ kiosk: 'CM', day_sources: week.totals.day_sources }] : null)
      ?? kiosks.map((k) => ({ kiosk: kioskShort(k.code), day_sources: weekDates.map((d) => ({ business_day: d, source: kioskSourceFor(k)(d) })) }))
        .filter((p) => p.kiosk === 'CM' || p.day_sources.some((d) => d.source !== 'none'))
    const salesSources = sourceParts.length > 1
      ? sourceParts.map((p) => `${p.kiosk}: ${salesSourceText(p.day_sources)}`).join(' ')
      : salesSourceText(sourceParts[0]?.day_sources ?? [])
    const events = week ? await loadEvents(db, week.id) : []
    const names = await profileNames(db, [week?.approved_by, week?.calculated_by, week?.sheet_written_by, ...events.map((e) => e.actor)])
    const t = week?.totals ?? {}
    return json({
      week_start: weekStart,
      week_end: addDays(weekStart, 6),
      label: weekLabel(weekStart),
      week: week && {
        id: week.id, status: week.status, approved_at: week.approved_at, approved_by: week.approved_by ? names[week.approved_by] ?? 'Admin' : null,
        calculated_at: week.calculated_at, calculated_by: week.calculated_by ? names[week.calculated_by] ?? 'Admin' : (week.calculated_at ? 'Scheduled job' : null),
        sales_source_note: week.sales_source_note, sales_fetched_at: week.sales_fetched_at, hourly_hours: week.hourly_sales?.length ?? 0,
        sheet_written_at: week.sheet_written_at, sheet_written_by: week.sheet_written_by ? names[week.sheet_written_by] ?? 'Admin' : null,
        sheet_summary: week.sheet_summary,
      },
      sales_sources: salesSources,
      kiosks: kioskLabels.length ? kioskLabels : ['CM'],
      lines: lines.map((l) => ({ ...l, kiosk_id: l.kiosk_id ?? cm?.id })),
      days,
      flags: (t.flags ?? []).map((f) => ({ ...f, text: flagText(f) })),
      per_pt: t.per_pt ?? [],
      total_pay: t.total_pay ?? 0,
      total_sales: t.total_sales ?? 0,
      total_commission: t.total_commission ?? 0,
      unassigned_sales: t.unassigned_sales ?? 0,
      events: events.map((e) => ({ ...e, actor: e.actor ? names[e.actor] ?? 'Admin' : 'Scheduled job' })),
      service_account: serviceAccountEmail(),
    })
  } catch (e) {
    return ptPayError(e, 'week')
  }
}

const Action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('calculate') }),
  z.object({ action: z.literal('approve'), calculated_at: z.string().min(10) }),
  z.object({ action: z.literal('reopen'), reason: z.string().trim().min(5, 'Write a reason (at least 5 letters)').max(300) }),
  z.object({ action: z.literal('sheet') }),
])

export async function POST(request: NextRequest, { params }: { params: Promise<{ weekStart: string }> }) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db, user } = auth
  const { weekStart } = await params
  if (!isThursday(weekStart)) return apiError('A pay week starts on a Thursday.', 400)
  const body = await readBody(request, Action)
  if ('error' in body) return body.error
  const a = body.data
  try {
    if (a.action === 'calculate') {
      const { week } = await calculateWeek(db, weekStart, user.id, 'calculated')
      return json({ ok: true, calculated_at: week.calculated_at })
    }
    const week = await loadWeek(db, weekStart)
    if (!week) return apiError('This week has not been calculated yet.', 404)
    if (a.action === 'approve') { await approveWeek(db, week.id, user.id, a.calculated_at); return json({ ok: true }) }
    if (a.action === 'reopen') { await reopenWeek(db, week.id, user.id, a.reason); return json({ ok: true }) }
    const r = await writeWeekToSheet(db, week, user.id)
    return json({ ok: true, ...r })
  } catch (e) {
    return ptPayError(e, a.action)
  }
}
