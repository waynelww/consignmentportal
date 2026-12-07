'use client'

import { useState } from 'react'
import {
  BTN, Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, TABLE_WRAP, TD, TH, qs, signed, useCmData,
} from '@/components/admin/central-market/ui'
import { cmBusinessDay } from '@/lib/cm/day'
import { cn } from '@/lib/utils'

interface PtRow {
  staff_id: string; pt_name: string; shifts: number; shifts_cash_off: number; missing_pairs: number
  likely_rung_wrong: number; over_count: number; cash_variance: number; card_variance: number; handovers_disputed: number
}
interface SkuRow {
  product_id: string; sku: string; display_variance: number; back_variance: number
  missing_units: number; over_units: number; shifts_off: number
}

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
          <PtTable rows={data.rows as PtRow[]} />
        ) : (
          <SkuTable rows={data.rows as SkuRow[]} />
        )}
      </Card>
    </div>
  )
}

function PtTable({ rows }: { rows: PtRow[] }) {
  return (
    <div className={TABLE_WRAP}>
      <table className="min-w-full divide-y divide-gray-100">
        <thead className="bg-gray-50">
          <tr>
            <th className={TH}>PT</th><th className={TH}>Shifts</th><th className={TH}>Cash off</th>
            <th className={TH}>Missing units</th><th className={TH}>Rung wrong (SKUs)</th><th className={TH}>Over (SKUs)</th>
            <th className={TH}>Cash variance</th><th className={TH}>Card variance</th><th className={TH}>Handovers disputed</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((r) => (
            <tr key={r.staff_id}>
              <td className={TD + ' font-medium'}>{r.pt_name}</td>
              <td className={TD + ' tabular-nums'}>{r.shifts}</td>
              <td className={TD + ' tabular-nums'}>{r.shifts_cash_off}</td>
              <td className={TD + ' tabular-nums ' + (r.missing_pairs ? 'text-red-600' : '')}>{r.missing_pairs ? signed(r.missing_pairs) : '—'}</td>
              <td className={TD + ' tabular-nums'}>{r.likely_rung_wrong || '—'}</td>
              <td className={TD + ' tabular-nums'}>{r.over_count || '—'}</td>
              <td className={TD + ' tabular-nums ' + (r.cash_variance ? 'text-red-600 font-medium' : '')}>{signed(r.cash_variance, true)}</td>
              <td className={TD + ' tabular-nums ' + (r.card_variance ? 'text-red-600 font-medium' : '')}>{signed(r.card_variance, true)}</td>
              <td className={TD + ' tabular-nums'}>{r.handovers_disputed || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SkuTable({ rows }: { rows: SkuRow[] }) {
  return (
    <div className={TABLE_WRAP}>
      <table className="min-w-full divide-y divide-gray-100">
        <thead className="bg-gray-50">
          <tr>
            <th className={TH}>SKU</th><th className={TH}>Display variance</th><th className={TH}>Back variance</th>
            <th className={TH}>Missing units</th><th className={TH}>Over units</th><th className={TH}>Shifts off</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((r) => (
            <tr key={r.product_id}>
              <td className={TD + ' font-medium'}>{r.sku}</td>
              <td className={TD + ' tabular-nums'}>{signed(r.display_variance)}</td>
              <td className={TD + ' tabular-nums'}>{signed(r.back_variance)}</td>
              <td className={TD + ' tabular-nums ' + (r.missing_units ? 'text-red-600' : '')}>{r.missing_units ? signed(r.missing_units) : '—'}</td>
              <td className={TD + ' tabular-nums'}>{r.over_units ? signed(r.over_units) : '—'}</td>
              <td className={TD + ' tabular-nums'}>{r.shifts_off || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
