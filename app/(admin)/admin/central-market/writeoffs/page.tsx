'use client'

import { useState } from 'react'
import { Card, CmNav, CsvLink, DateRange, ErrorBanner, Stat, qs, useCmData } from '@/components/admin/central-market/ui'
import { ThresholdEditor, WriteoffTable, WriteoffTotals, type WriteoffData } from '@/components/admin/central-market/writeoff-views'
import { cmBusinessDay } from '@/lib/cm/day'
import { cn } from '@/lib/utils'

// Damaged-sock write-offs at Central Market. Not sales: no money, never in sales totals.
export default function CmWriteoffsPage() {
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const [test, setTest] = useState(false)
  const scope = test ? 'test' : undefined
  const { data, error, loading, reload } = useCmData<WriteoffData>(`/api/admin/cm/writeoffs${qs({ ...range, scope })}`)

  return (
    <div className="space-y-6">
      <CmNav />
      {test && (
        <div role="status" className="rounded-xl border border-orange-300 bg-orange-50 px-5 py-3 text-sm text-orange-900">
          <span className="font-semibold">TEST DATA — not real.</span> Test PTs&apos; write-offs from the sandbox. Cleared by Reset test data.
        </div>
      )}
      <Card title="Damaged-sock write-offs" action={<CsvLink href={`/api/admin/cm/writeoffs${qs({ ...range, scope, format: 'csv' })}`} />}>
        <div className="flex flex-wrap items-end justify-between gap-4 mb-4">
          <DateRange from={range.from} to={range.to} onChange={setRange} />
          <div className="flex items-end gap-4 flex-wrap">
            {data && !test && <ThresholdEditor field="writeoff_flag_threshold" value={data.threshold} onSaved={reload} />}
            <button onClick={() => setTest((t) => !t)}
              className={cn('px-3 py-1.5 rounded-lg text-xs font-medium', test ? 'bg-orange-500 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
              {test ? 'Showing test data' : 'Show test data'}
            </button>
          </div>
        </div>
        <p className="text-xs text-gray-500 mb-4">
          Failed patches and damaged socks taken off sale. Not sales: no money, never in sales, cash/card/QR, bonus or discount figures.
          Stock came off the zone shown, so the next count already expects it. Voiding puts the pairs back into that zone.
        </p>
        <ErrorBanner message={error} />
        {loading && !data ? <div className="h-32 bg-gray-100 animate-pulse rounded-lg" /> : data && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Pairs written off" value={data.totals.pairs} />
              <Stat label="Write-offs" value={data.totals.records} sub={`${data.totals.voided} voided`} />
              <Stat label="Flagged PT shifts" value={data.flags.length} tone={data.flags.length > 0 ? 'bad' : undefined} sub={`More than ${data.threshold} in one shift`} />
            </div>
            <WriteoffTotals data={data} />
            <WriteoffTable data={data} onChanged={reload} />
          </div>
        )}
      </Card>
    </div>
  )
}
