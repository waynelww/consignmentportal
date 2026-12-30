'use client'

// Shift and variance tables shared by the real Shifts / Variance pages and the Test activity page.
// Pure presentation: each caller loads its own rows (with or without ?scope=test).
import Link from 'next/link'
import { Badge, Card, Empty, ErrorBanner, TABLE_WRAP, TD, TH, fmtDay, fmtTime, rm, signed, useCmData, KLink } from './ui'
import { ResponsiveTable } from '@/components/shared/mobile'

export interface ShiftRow {
  id: string; business_day: string; pt_name: string; started_at: string; ended_at: string | null; status: 'open' | 'closed'
  members: { name: string; role: 'owner' | 'helper'; joined_at: string; left_at: string | null }[]
  closing_day: boolean; first_of_day: boolean; sales_count: number; pairs: number; sales_total: number
  gift_sets?: number; gift_set_total?: number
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
      <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
        <thead className="bg-gray-50">
          <tr>
            <th className={TH}>Day</th><th className={TH}>PT</th><th className={TH}>Shift</th>
            <th className={TH}>Status</th><th className={TH}>Sales</th><th className={TH}>Pairs</th>
            <th className={TH}>Sales RM</th><th className={TH}>Gift sets</th><th className={TH}>Cash var.</th><th className={TH}>Card var.</th>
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
              <td className={TD + ' tabular-nums'} data-testid="shift-gift-sets">{s.gift_sets ? `${s.gift_sets} · ${rm(s.gift_set_total ?? 0)}` : '—'}</td>
              <td className={TD + ' tabular-nums ' + (s.cash_variance ? 'text-red-600 font-medium' : '')}>{signed(s.cash_variance, true)}</td>
              <td className={TD + ' tabular-nums ' + (s.card_variance ? 'text-red-600 font-medium' : '')}>{signed(s.card_variance, true)}</td>
              <td className={TD + ' tabular-nums'}>{rm(s.qr_total)}</td>
              <td className={TD + ' tabular-nums ' + (s.missing_pairs ? 'text-red-600' : '')}>{s.missing_pairs ? signed(s.missing_pairs) : '—'}</td>
              <td className={TD + ' tabular-nums'}>{s.likely_rung_wrong || '—'}</td>
              <td className={TD + ' tabular-nums'}>{s.over_count || '—'}</td>
              <td className={TD}>{s.handover_disputed ? <Badge tone="bad">Disputed</Badge> : <Badge tone="ok">Agreed</Badge>}</td>
              <td className={TD}>
                <KLink href={`/admin/central-market/shifts/${s.id}${hrefSuffix}`} className="text-xs font-medium underline">Open</KLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table></ResponsiveTable>
    </div>
  )
}

export function PtVarianceTable({ rows }: { rows: PtRow[] }) {
  return (
    <div className={TABLE_WRAP}>
      <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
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
      </table></ResponsiveTable>
    </div>
  )
}

export function SkuVarianceTable({ rows }: { rows: SkuRow[] }) {
  return (
    <div className={TABLE_WRAP}>
      <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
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
      </table></ResponsiveTable>
    </div>
  )
}

// ─── Handovers (QR + spot check) ─────────────────────────────────────────────

export interface HandoverLineRow { product_id: string; sku: string; name: string; incoming: number | null; outgoing: number | null }
export interface HandoverRound {
  round: number; kind: 'spot' | 'recount'; result: 'open' | 'match' | 'mismatch'; cash_recount: boolean; decided_at: string | null
  lines: HandoverLineRow[]; incoming_cash_sen: number | null; outgoing_cash_sen: number | null
}
export interface HandoverRow {
  id: string; shift_id: string; new_shift_id: string | null; is_test: boolean
  status: 'open' | 'completed' | 'cancelled' | 'expired'
  outgoing_name: string; incoming_name: string | null; created_at: string; used_at: string | null
  /** True when the spot check did not match and a recount together round was opened. */
  recounted: boolean; rounds: HandoverRound[]
}

const HANDOVER_STATUS: Record<HandoverRow['status'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  completed: { label: 'Completed', tone: 'ok' },
  open: { label: 'Waiting', tone: 'warn' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'bad' },
}

const cashRm = (sen: number | null) => (sen === null ? '—' : rm(sen / 100))

/** Every handover on a shift (or on the test scope): who handed over and who received, each round's SKUs and counts. */
export function HandoverCard({ url, title, empty }: { url: string; title: string; empty: string }) {
  const { data, error, loading } = useCmData<{ handovers: HandoverRow[] }>(url)
  return (
    <Card title={title}>
      <ErrorBanner message={error} />
      {loading && !data ? <div className="h-24 bg-gray-100 animate-pulse rounded-lg" /> :
        !data || data.handovers.length === 0 ? <Empty>{empty}</Empty> : (
          <div className="space-y-4">
            {data.handovers.map((h) => <HandoverBlock key={h.id} h={h} />)}
          </div>
        )}
    </Card>
  )
}

function HandoverBlock({ h }: { h: HandoverRow }) {
  const st = HANDOVER_STATUS[h.status]
  return (
    <div className="rounded-lg border border-gray-200 p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-gray-900">{h.outgoing_name}</span>
        <span className="text-gray-500">handed over to</span>
        <span className="font-semibold text-gray-900">{h.incoming_name ?? 'nobody yet'}</span>
        <Badge tone={st.tone}>{st.label}</Badge>
        {h.status === 'completed' && <Badge tone={h.recounted ? 'warn' : 'ok'}>{h.recounted ? 'Recount together' : 'Matched first time'}</Badge>}
        {h.is_test && <Badge tone="warn">Test</Badge>}
        <span className="text-xs text-gray-400 ml-auto">{fmtTime(h.created_at)}</span>
      </div>
      {h.rounds.length === 0 && <p className="text-sm text-gray-500">No count rounds were saved.</p>}
      {h.rounds.map((r) => <HandoverRoundTable key={r.round} r={r} />)}
    </div>
  )
}

function HandoverRoundTable({ r }: { r: HandoverRound }) {
  const title = r.kind === 'spot' ? `Spot check (round ${r.round})` : `Recount together (round ${r.round})`
  const result = r.result === 'match' ? 'Counts matched' : r.result === 'mismatch' ? 'Counts differed' : 'Open'
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{title} · {result}</p>
      {r.lines.length > 0 && (
        <div className={TABLE_WRAP}>
          <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
            <thead className="bg-gray-50"><tr><th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Incoming PT</th><th className={TH}>Outgoing PT</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {r.lines.map((l) => (
                <tr key={l.product_id} className={l.incoming !== l.outgoing ? 'bg-red-50' : undefined}>
                  <td className={TD + ' font-medium'}>{l.sku}</td>
                  <td className={TD}>{l.name}</td>
                  <td className={TD + ' tabular-nums'}>{l.incoming ?? '—'}</td>
                  <td className={TD + ' tabular-nums'}>{l.outgoing ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></ResponsiveTable>
        </div>
      )}
      {(r.kind === 'spot' || r.cash_recount) && (
        <p className="text-sm text-gray-700">Cash: incoming {cashRm(r.incoming_cash_sen)} · outgoing {cashRm(r.outgoing_cash_sen)}</p>
      )}
    </div>
  )
}
