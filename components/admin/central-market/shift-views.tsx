'use client'

// Shift and variance tables shared by the real Shifts / Variance pages and the Test activity page.
// Pure presentation: each caller loads its own rows (with or without ?scope=test).
import Link from 'next/link'
import { Badge, TABLE_WRAP, TD, TH, fmtDay, fmtTime, rm, signed } from './ui'

export interface ShiftRow {
  id: string; business_day: string; pt_name: string; started_at: string; ended_at: string | null; status: 'open' | 'closed'
  members: { name: string; role: 'owner' | 'helper'; joined_at: string; left_at: string | null }[]
  closing_day: boolean; first_of_day: boolean; sales_count: number; pairs: number; sales_total: number
  cash_expected: number | null; cash_counted: number | null; cash_variance: number | null
  card_expected: number | null; card_terminal_total: number | null; card_variance: number | null; qr_total: number | null
  missing_pairs: number; likely_rung_wrong: number; over_count: number; handover_disputed: boolean
}

export interface PtRow {
  staff_id: string; pt_name: string; shifts: number; shifts_cash_off: number; missing_pairs: number
  likely_rung_wrong: number; over_count: number; cash_variance: number; card_variance: number; handovers_disputed: number
}
export interface SkuRow {
  product_id: string; sku: string; display_variance: number; back_variance: number
  missing_units: number; over_units: number; shifts_off: number
}

/** hrefSuffix carries the scope to the shift page (e.g. '?scope=test' on the Test activity page). */
export function ShiftsTable({ shifts, hrefSuffix = '' }: { shifts: ShiftRow[]; hrefSuffix?: string }) {
  return (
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
          {shifts.map((s) => (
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
                <Link href={`/admin/central-market/shifts/${s.id}${hrefSuffix}`} className="text-xs font-medium underline">Open</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function PtVarianceTable({ rows }: { rows: PtRow[] }) {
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

export function SkuVarianceTable({ rows }: { rows: SkuRow[] }) {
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
