import { type NextRequest } from 'next/server'
import { requireCmAdmin } from '@/lib/cm/auth'
import { csvDownload, json, wantsCsv } from '@/lib/cm/admin-http'
import { weekLabel } from '@/lib/cm/pt-pay'
import { profileNames, type WeekTotals } from '@/lib/cm/pt-pay-db'
import { ptPayError } from '@/lib/cm/pt-pay-http'

/** History: every pay week, newest first. */
export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const { db } = auth
  try {
    const { data, error } = await db.from('cm_pay_weeks')
      .select('id, week_start, week_end, status, approved_by, approved_at, totals, calculated_at, sheet_written_at')
      .order('week_start', { ascending: false }).limit(520)
    if (error) throw error
    const names = await profileNames(db, (data ?? []).map((w) => w.approved_by))
    const rows = (data ?? []).map((w) => {
      const t = (w.totals ?? {}) as Partial<WeekTotals>
      return {
        id: w.id, week_start: w.week_start, week_end: w.week_end, label: weekLabel(w.week_start), status: w.status,
        total_pay: t.total_pay ?? null, total_sales: t.total_sales ?? null, pts: t.per_pt?.length ?? 0, flags: t.flags?.length ?? 0,
        approved_by: w.approved_by ? names[w.approved_by] ?? 'Admin' : null, approved_at: w.approved_at,
        calculated_at: w.calculated_at, sheet_written_at: w.sheet_written_at,
      }
    })
    if (wantsCsv(request.nextUrl.searchParams)) {
      return csvDownload('cm-pt-pay-history',
        ['week_start', 'week_end', 'status', 'total_pay', 'total_sales', 'pts', 'approved_by', 'approved_at', 'sheet_written_at'],
        rows.map((r) => [r.week_start, r.week_end, r.status, r.total_pay, r.total_sales, r.pts, r.approved_by, r.approved_at, r.sheet_written_at]))
    }
    return json({ rows })
  } catch (e) {
    return ptPayError(e, 'history')
  }
}
