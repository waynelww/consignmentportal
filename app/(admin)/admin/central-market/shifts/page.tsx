'use client'

import { useState } from 'react'
import {
  Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, fmtDay, qs, rm, useCmData,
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
      <Card title="Shifts" action={(
        <div className="flex gap-2 flex-wrap justify-end">
          <CsvLink href={`/api/admin/cm/shifts${qs({ ...range, format: 'csv' })}`} />
          <CsvLink href={`/api/admin/cm/sales${qs({ ...range, format: 'csv' })}`} label="Sales CSV" />
        </div>
      )}>
        <div className="mb-4">
          <DateRange from={range.from} to={range.to} onChange={setRange} />
        </div>
        <ErrorBanner message={error} />
        {loading && !data ? (
          <div className="h-32 bg-gray-100 animate-pulse rounded-lg" />
        ) : !data || data.shifts.length === 0 ? (
          <Empty>No shifts in this range.</Empty>
        ) : (
          <>
            <GiftSetsByDay shifts={data.shifts} />
            <ShiftsTable shifts={data.shifts} />
          </>
        )}
      </Card>
    </div>
  )
}

/** Gift sets sold per business day in the range (count + RM). Hidden when none were sold. */
function GiftSetsByDay({ shifts }: { shifts: ShiftRow[] }) {
  const byDay = new Map<string, { n: number; sen: number }>()
  for (const s of shifts) {
    if (!s.gift_sets) continue
    const d = byDay.get(s.business_day) ?? { n: 0, sen: 0 }
    d.n += s.gift_sets
    d.sen += Math.round((s.gift_set_total ?? 0) * 100)
    byDay.set(s.business_day, d)
  }
  if (byDay.size === 0) return null
  return (
    <div className="mb-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm" data-testid="gift-sets-by-day">
      <span className="font-medium text-gray-800">Gift sets sold:</span>{' '}
      {[...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => (
        <span key={day} className="mr-3 whitespace-nowrap text-gray-700">{fmtDay(day)} {d.n} · {rm(d.sen / 100)}</span>
      ))}
    </div>
  )
}
