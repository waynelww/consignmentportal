'use client'

import { useState } from 'react'
import {
  Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, qs, useCmData,
} from '@/components/admin/central-market/ui'
import { ShiftsTable, type ShiftRow } from '@/components/admin/central-market/shift-views'
import { cmBusinessDay } from '@/lib/cm/day'

export default function CmShiftsPage() {
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const query = qs({ from: range.from, to: range.to })
  const { data, error, loading } = useCmData<{ shifts: ShiftRow[] }>(`/api/admin/cm/shifts${query}`)

  return (
    <div className="space-y-6">
      <CmNav />
      <Card title="Shifts" action={<CsvLink href={`/api/admin/cm/shifts${qs({ ...range, format: 'csv' })}`} />}>
        <div className="mb-4">
          <DateRange from={range.from} to={range.to} onChange={setRange} />
        </div>
        <ErrorBanner message={error} />
        {loading && !data ? (
          <div className="h-32 bg-gray-100 animate-pulse rounded-lg" />
        ) : !data || data.shifts.length === 0 ? (
          <Empty>No shifts in this range.</Empty>
        ) : (
          <ShiftsTable shifts={data.shifts} />
        )}
      </Card>
    </div>
  )
}
