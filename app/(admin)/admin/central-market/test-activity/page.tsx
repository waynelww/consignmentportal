'use client'

// Test activity: everything the test PTs did in the sandbox. Reads the same admin APIs as the
// real pages with ?scope=test, so none of this data reaches a real report. Reset wipes test
// activity only; real rows are never touched.
import { useState } from 'react'
import { toast } from 'sonner'
import {
  BTN_DARK, BTN_LINE, Card, CmNav, DateRange, Empty, ErrorBanner, Stat, cmFetch, qs, rm, useCmData,
} from '@/components/admin/central-market/ui'
import { HandoverCard, PtVarianceTable, ShiftsTable, type PtRow, type ShiftRow } from '@/components/admin/central-market/shift-views'
import { cmBusinessDay } from '@/lib/cm/day'

const RESET_PHRASE = 'RESET TEST DATA'

interface StaffLite { rows: { active: boolean; is_test: boolean }[] }
interface SalesTotals { scope: 'test' | 'real'; totals: { sales_count: number; voided_count: number; total: number } }
interface ResetResult { ok?: boolean; sandbox_zones?: number }

export default function CmTestActivityPage() {
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const [confirming, setConfirming] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [result, setResult] = useState<string | null>(null)

  const query = qs({ from: range.from, to: range.to, scope: 'test' })
  const shifts = useCmData<{ scope: string; shifts: ShiftRow[] }>(`/api/admin/cm/shifts${query}`)
  const sales = useCmData<SalesTotals>(`/api/admin/cm/sales${query}`)
  const variance = useCmData<{ scope: string; rows: PtRow[] }>(`/api/admin/cm/variance${qs({ from: range.from, to: range.to, by: 'pt', scope: 'test' })}`)
  const staff = useCmData<StaffLite>('/api/admin/cm/staff')
  // A handover needs two PTs: the one who hands over, and the one who receives.
  const activeTestPts = staff.data?.rows.filter((r) => r.is_test && r.active).length ?? 0

  function reloadAll() {
    shifts.reload()
    sales.reload()
    variance.reload()
  }

  async function runReset() {
    setResetting(true)
    try {
      const res = await cmFetch<ResetResult>('/api/admin/cm/test/reset', {
        method: 'POST',
        body: JSON.stringify({ confirm: RESET_PHRASE }),
      })
      const msg = `Test data reset. The sandbox stock is re-copied from the real stock${res?.sandbox_zones != null ? ` (${res.sandbox_zones} SKUs)` : ''}. Real data was not touched.`
      setResult(msg)
      toast.success('Test data reset')
      setConfirming(false)
      reloadAll()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setResetting(false)
    }
  }

  const salesTotals = sales.data?.totals

  return (
    <div className="space-y-6">
      <CmNav />

      <div role="status" className="rounded-xl border border-orange-300 bg-orange-50 px-5 py-3 text-sm text-orange-900">
        <span className="font-semibold">TEST DATA — not real.</span>{' '}
        These figures come from test PTs practising in the sandbox. None of it is in the real reports.
      </div>

      {result && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm px-4 py-3">{result}</div>
      )}

      {staff.data && activeTestPts < 2 && (
        <div className="rounded-lg border border-gray-200 bg-white px-5 py-3 text-sm text-gray-700">
          Add a second Test PT to try handovers.
        </div>
      )}

      <HandoverCard url="/api/admin/cm/handovers?scope=test" title="Test handovers"
        empty="No test handovers yet. Hand over a test shift to see it here." />

      <Card title="Test shifts"
        action={
          <button onClick={() => setConfirming(true)} className={BTN_LINE} disabled={resetting}>Reset test data</button>
        }>
        <div className="mb-4">
          <DateRange from={range.from} to={range.to} onChange={setRange} />
        </div>
        <ErrorBanner message={shifts.error} />
        {shifts.loading && !shifts.data ? (
          <div className="h-32 bg-gray-100 animate-pulse rounded-lg" />
        ) : !shifts.data || shifts.data.shifts.length === 0 ? (
          <Empty>No test shifts in this range.</Empty>
        ) : (
          <ShiftsTable shifts={shifts.data.shifts} hrefSuffix="?scope=test" />
        )}
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Stat label="Test sales" value={salesTotals ? salesTotals.sales_count : '—'}
          sub={salesTotals ? `${salesTotals.voided_count} voided` : sales.error ?? undefined} />
        <Stat label="Test sales total" value={salesTotals ? rm(salesTotals.total) : '—'} />
        <Stat label="Test shifts" value={shifts.data ? shifts.data.shifts.length : '—'}
          sub={shifts.data ? `${shifts.data.shifts.filter((s) => s.status === 'open').length} open` : undefined} />
      </div>

      <Card title="Test counts and variance by PT">
        <p className="text-xs text-gray-500 mb-4">Test counts only. Closed test shifts, same rules as the real variance report.</p>
        <ErrorBanner message={variance.error} />
        {variance.loading && !variance.data ? (
          <div className="h-32 bg-gray-100 animate-pulse rounded-lg" />
        ) : !variance.data || variance.data.rows.length === 0 ? (
          <Empty>No closed test shifts in this range.</Empty>
        ) : (
          <PtVarianceTable rows={variance.data.rows} />
        )}
      </Card>

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="cm-reset-title"
            className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 max-lg:max-h-[calc(100dvh-2rem)] max-lg:overflow-y-auto max-lg:overscroll-contain">
            <h2 id="cm-reset-title" className="text-base font-semibold text-gray-900">Reset test data?</h2>
            <p className="text-sm text-gray-700">
              This deletes every test shift, sale, refill and count and re-copies the real stock into the sandbox. Real data is not touched.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirming(false)} className={BTN_LINE} disabled={resetting}>Cancel</button>
              <button onClick={runReset} className={BTN_DARK} disabled={resetting}>
                {resetting ? 'Resetting…' : 'Reset test data'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
