'use client'

import Link from 'next/link'
import { useState } from 'react'
import {
  Badge, Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, TABLE_WRAP, TD, TH, fmtDay, fmtTime, qs, rm, signed,
  useCmData,
} from '@/components/admin/central-market/ui'
import { cmBusinessDay } from '@/lib/cm/day'

interface ShiftRow {
  id: string; business_day: string; pt_name: string; started_at: string; ended_at: string | null; status: 'open' | 'closed'
  members: { name: string; role: 'owner' | 'helper'; joined_at: string; left_at: string | null }[]
  closing_day: boolean; first_of_day: boolean; sales_count: number; pairs: number; sales_total: number
  cash_expected: number | null; cash_counted: number | null; cash_variance: number | null
  card_expected: number | null; card_terminal_total: number | null; card_variance: number | null; qr_total: number | null
  missing_pairs: number; likely_rung_wrong: number; over_count: number; handover_disputed: boolean
}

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
          <div className={TABLE_WRAP}>
            <table className="min-w-full divide-y divide-gray-100">
              <thead className="bg-gray-50">
                <tr>
                  <th className={TH}>Day</th><th className={TH}>PT</th><th className={TH}>Shift</th>
                  <th className={TH}>Status</th><th className={TH}>Sales</th><th className={TH}>Pairs</th>
                  <th className={TH}>Sales RM</th><th className={TH}>Cash var.</th><th className={TH}>Card var.</th>
                  <th className={TH}>QR</th><th className={TH}>Missing</th><th className={TH}>Rung wrong</th>
                  <th className={TH}>Over</th><th className={TH}>Handover</th><th className={TH}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.shifts.map((s) => (
                  <tr key={s.id} className="hover:bg-gray-50">
                    <td className={TD}>{fmtDay(s.business_day)}{s.first_of_day && <span className="ml-1 text-[10px] text-gray-400">first</span>}</td>
                    <td className={TD}>
                      {s.pt_name}
                      {s.members.filter((m) => m.role === 'helper').map((m) => (
                        <div key={m.name + m.joined_at} className="text-[11px] text-gray-500">
                          + {m.name} helper {fmtTime(m.joined_at)}–{m.left_at ? fmtTime(m.left_at) : 'on shift'}
                        </div>
                      ))}
                    </td>
                    <td className={TD}>{fmtTime(s.started_at)} – {s.ended_at ? fmtTime(s.ended_at) : 'open'}</td>
                    <td className={TD}>{s.status === 'open' ? <Badge tone="warn">Open</Badge> : <Badge tone="neutral">Closed</Badge>}</td>
                    <td className={TD + ' tabular-nums'}>{s.sales_count}</td>
                    <td className={TD + ' tabular-nums'}>{s.pairs}</td>
                    <td className={TD + ' tabular-nums'}>{rm(s.sales_total)}</td>
                    <td className={TD + ' tabular-nums ' + (s.cash_variance ? 'text-red-600 font-medium' : '')}>{signed(s.cash_variance, true)}</td>
                    <td className={TD + ' tabular-nums ' + (s.card_variance ? 'text-red-600 font-medium' : '')}>{signed(s.card_variance, true)}</td>
                    <td className={TD + ' tabular-nums'}>{rm(s.qr_total)}</td>
                    <td className={TD + ' tabular-nums ' + (s.missing_pairs ? 'text-red-600' : '')}>{s.missing_pairs ? signed(s.missing_pairs) : '—'}</td>
                    <td className={TD + ' tabular-nums'}>{s.likely_rung_wrong || '—'}</td>
                    <td className={TD + ' tabular-nums'}>{s.over_count || '—'}</td>
                    <td className={TD}>{s.handover_disputed ? <Badge tone="bad">Disputed</Badge> : <Badge tone="ok">Agreed</Badge>}</td>
                    <td className={TD}>
                      <Link href={`/admin/central-market/shifts/${s.id}`} className="text-xs font-medium underline">Open</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
