'use client'

import { useState } from 'react'
import {
  BTN, Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, qs, useCmData,
} from '@/components/admin/central-market/ui'
import { PtVarianceTable, SkuVarianceTable, type PtRow, type SkuRow } from '@/components/admin/central-market/shift-views'
import { cmBusinessDay } from '@/lib/cm/day'
import { cn } from '@/lib/utils'

export default function CmVariancePage() {
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const [by, setBy] = useState<'pt' | 'sku'>('pt')
  const query = qs({ from: range.from, to: range.to, by })
  const { data, error, loading } = useCmData<{ rows: PtRow[] | SkuRow[] }>(`/api/admin/cm/variance${query}`)

  return (
    <div className="space-y-6">
      <CmNav />
      <Card title="Variance"
        action={<CsvLink href={`/api/admin/cm/variance${qs({ ...range, by, format: 'csv' })}`} />}>
        <div className="flex flex-wrap items-end justify-between gap-4 mb-4">
          <DateRange from={range.from} to={range.to} onChange={setRange} />
          <div className="flex gap-2">
            {(['pt', 'sku'] as const).map((k) => (
              <button key={k} onClick={() => setBy(k)}
                className={cn(BTN, by === k ? 'bg-[#0A0A0A] text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
                {k === 'pt' ? 'By PT' : 'By SKU'}
              </button>
            ))}
          </div>
        </div>
        <p className="text-xs text-gray-500 mb-4">
          Stock figures come from closed shifts only. Missing and likely rung wrong are kept apart: a rung-wrong SKU is a short paired with an over of the same type.
        </p>
        <ErrorBanner message={error} />

        {loading && !data ? (
          <div className="h-32 bg-gray-100 animate-pulse rounded-lg" />
        ) : !data || data.rows.length === 0 ? (
          <Empty>No closed shifts in this range.</Empty>
        ) : by === 'pt' ? (
          <PtVarianceTable rows={data.rows as PtRow[]} />
        ) : (
          <SkuVarianceTable rows={data.rows as SkuRow[]} />
        )}
      </Card>
    </div>
  )
}
