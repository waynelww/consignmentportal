import { type NextRequest } from 'next/server'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, csvDownload, json, wantsCsv } from '@/lib/cm/admin-http'
import { isThursday, weekLabel } from '@/lib/cm/pt-pay'
import { loadWeek, weekPayout } from '@/lib/cm/pt-pay-db'
import { ptPayError } from '@/lib/cm/pt-pay-http'

/**
 * Payout list: per PT name, bank, full account number, total. The only screen (with its
 * CSV) that shows full account numbers. Approved weeks use the snapshot taken at approval.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ weekStart: string }> }) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  const { weekStart } = await params
  if (!isThursday(weekStart)) return apiError('A pay week starts on a Thursday.', 400)
  try {
    const week = await loadWeek(db, weekStart)
    if (!week) return apiError('This week has not been calculated yet.', 404)
    const rows = await weekPayout(db, week)
    const total = Math.round(rows.reduce((s, r) => s + Math.round(r.total * 100), 0)) / 100
    if (wantsCsv(request.nextUrl.searchParams)) {
      return csvDownload(`cm-pt-payout-${weekStart}`, ['name', 'bank_name', 'bank_account_no', 'total', 'week', 'status'],
        rows.map((r) => [r.name, r.bank_name, r.bank_account_no ? `="${r.bank_account_no}"` : '', r.total.toFixed(2), weekLabel(weekStart), week.status]))
    }
    return json({ week_start: weekStart, label: weekLabel(weekStart), status: week.status, approved_at: week.approved_at, rows, total })
  } catch (e) {
    return ptPayError(e, 'payout')
  }
}
