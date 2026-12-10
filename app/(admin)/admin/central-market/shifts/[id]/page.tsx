'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import {
  Badge, Card, CmNav, CsvLink, Empty, ErrorBanner, Stat, TABLE_WRAP, TD, TH, fmtDay, fmtTime, rm, signed, useCmData,
} from '@/components/admin/central-market/ui'
import { ShiftWriteoffsExchanges } from '@/components/admin/central-market/writeoff-views'
import { DENOMINATIONS, breakdownSen, buildCashMessage, cashTotalLabel, formatAmount } from '@/lib/cm/cash-count'
import { whatsappUrl } from '@/lib/cm/share'

type Cls = 'ok' | 'missing' | 'likely_rung_wrong' | 'over' | null

interface Member { staff_id: string; name: string; role: 'owner' | 'helper'; joined_at: string; left_at: string | null }

interface Detail {
  members: Member[]
  shift: {
    id: string; business_day: string; pt_name: string; status: 'open' | 'closed'; started_at: string; ended_at: string | null
    closing_day: boolean; first_of_day: boolean; opening_float: number
    handover: { agreed: boolean; flags: number }
    cash_breakdown: Record<string, number> | null
  }
  summary: {
    sales_count: number; pairs: number; sales_total: number
    card_voucher_count: number; card_voucher_total: number
    cash_expected: number | null; cash_counted: number | null; cash_variance: number | null
    card_expected: number | null; card_terminal_total: number | null; card_variance: number | null
    qr_total: number | null; missing_pairs: number; missing_unpaired: number; likely_rung_wrong: number; over_count: number
  }
  start_checks: { product_id: string; sku: string; name: string; previous_count: number; recount_by_a: number; recount_by_b: number; second_name: string }[]
  counts: {
    display: { product_id: string; sku: string; name: string; expected: number; counted: number; variance: number; classification: Cls; paired_with: string | null }[]
    back: { product_id: string; sku: string; name: string; expected: number; counted: number; variance: number }[]
  }
  sales: {
    id: string; sale_no: number; created_at: string; staff_name: string; payment_method: string; discount_label: string | null
    discount_amount: number; total: number; offline: boolean; voided_at: string | null; void_reason: string | null
    void_staff_name: string | null; items: { sku: string; name: string; kind: string; qty: number }[]
  }[]
  refills: { id: string; created_at: string; staff_name: string; sku: string; name: string; qty: number }[]
  flags: { id: string; sale_no: number | null; sku: string; shortfall: number; created_at: string; resolved_at: string | null }[]
}

/** The cash count by note and coin, and the WhatsApp cash message for this shift. */
function CashBreakdownCard({ shift }: { shift: Detail['shift'] }) {
  const b = shift.cash_breakdown
  if (!b) {
    return (
      <Card title="Cash by denomination">
        <Empty>No denomination count was saved for this shift.</Empty>
      </Card>
    )
  }
  const message = buildCashMessage({
    kind: shift.closing_day ? 'closing' : 'handover',
    businessDay: shift.business_day,
    breakdown: b,
  })
  const total = breakdownSen(b)
  return (
    <Card
      title="Cash by denomination"
      action={(
        <div className="flex gap-2">
          <button type="button"
            onClick={() => {
              navigator.clipboard.writeText(message)
                .then(() => toast.success('Cash message copied'))
                .catch(() => toast.error('Could not copy. Select the text and copy it.'))
            }}
            className="h-9 px-3 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-black">
            Copy cash message
          </button>
          <a href={whatsappUrl(message)} target="_blank" rel="noopener noreferrer"
            className="h-9 px-3 inline-flex items-center rounded-lg bg-[#25D366] text-white text-sm font-medium">
            WhatsApp
          </a>
        </div>
      )}
    >
      <div className={TABLE_WRAP}>
        <table className="min-w-full divide-y divide-gray-100">
          <thead className="bg-gray-50">
            <tr><th className={TH}>Denomination</th><th className={TH}>Count</th><th className={TH}>Amount</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {DENOMINATIONS.map((d) => {
              const qty = b[d.key] ?? 0
              return (
                <tr key={d.key}>
                  <td className={TD}>{d.label}</td>
                  <td className={TD + ' tabular-nums'}>{qty}</td>
                  <td className={TD + ' tabular-nums'}>{formatAmount(qty * d.sen)}</td>
                </tr>
              )
            })}
            <tr className="bg-gray-50">
              <td className={TD + ' font-semibold'}>Total cash counted</td>
              <td className={TD} />
              <td className={TD + ' tabular-nums font-semibold'}>{cashTotalLabel(total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <pre className="mt-4 whitespace-pre-wrap break-words rounded-lg bg-gray-50 p-3 text-[13px] leading-relaxed font-sans text-gray-900">{message}</pre>
    </Card>
  )
}

const CLASS_LABEL: Record<NonNullable<Cls>, { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  ok: { text: 'Tallies', tone: 'ok' },
  missing: { text: 'Missing', tone: 'bad' },
  likely_rung_wrong: { text: 'Likely rung wrong', tone: 'warn' },
  over: { text: 'Over', tone: 'neutral' },
}

const METHOD: Record<string, string> = { cash: 'Cash', card: 'Card', qr: 'QR' }

export default function CmShiftDetailPage() {
  const { id } = useParams<{ id: string }>()
  // ?scope=test opens a test shift (from the Test activity page). Read after mount, like the settings tabs.
  const [test, setTest] = useState<boolean | null>(null)
  useEffect(() => {
    setTest(new URLSearchParams(window.location.search).get('scope') === 'test')
  }, [])
  const scopeQs = test ? '?scope=test' : ''
  const { data, error, loading } = useCmData<Detail>(test === null ? null : `/api/admin/cm/shifts/${id}${scopeQs}`)

  return (
    <div className="space-y-6">
      {test && (
        <div role="status" className="rounded-xl border border-orange-300 bg-orange-50 px-5 py-3 text-sm text-orange-900">
          <span className="font-semibold">TEST DATA — not real.</span> This is a test PT&apos;s shift from the sandbox.
        </div>
      )}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <Link href={test ? '/admin/central-market/test-activity' : '/admin/central-market/shifts'} className="text-gray-500 hover:text-gray-800"><ArrowLeft size={18} /></Link>
          <CmNav />
        </div>
        {data && <CsvLink href={`/api/admin/cm/shifts/${id}${test ? '?scope=test&format=csv' : '?format=csv'}`} label="Sales CSV" />}
      </div>

      <ErrorBanner message={error} />
      {loading && !data && <div className="h-40 bg-gray-100 animate-pulse rounded-xl" />}

      {data && (
        <>
          <Card title={`${data.shift.pt_name} · ${fmtDay(data.shift.business_day)}`}>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-gray-600">
              <span>Started {fmtTime(data.shift.started_at)}</span>
              <span>Ended {data.shift.ended_at ? fmtTime(data.shift.ended_at) : '—'}</span>
              <span>Float {rm(data.shift.opening_float)}</span>
              <span>{data.shift.status === 'open' ? <Badge tone="warn">Open</Badge> : <Badge tone="neutral">Closed</Badge>}</span>
              {data.shift.first_of_day && <Badge tone="neutral">First shift of the day</Badge>}
              {data.shift.closing_day && <Badge tone="neutral">Closing day</Badge>}
            </div>
          </Card>

          <Card title="PTs on this shift">
            <p className="text-xs text-gray-500 mb-3">
              Every PT on the shift carries its variance. Helpers joined at the handover and left when they logged out.
            </p>
            <div className={TABLE_WRAP}>
              <table className="w-full text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className={TH}>PT</th><th className={TH}>Role</th><th className={TH}>Joined</th><th className={TH}>Left</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(data.members ?? []).map((m) => (
                    <tr key={m.staff_id + m.joined_at}>
                      <td className={TD}>{m.name}</td>
                      <td className={TD}>{m.role === 'owner' ? <Badge tone="neutral">Owner</Badge> : <Badge tone="neutral">Helper</Badge>}</td>
                      <td className={TD + ' tabular-nums'}>{fmtTime(m.joined_at)}</td>
                      <td className={TD + ' tabular-nums'}>{m.left_at ? fmtTime(m.left_at) : <span className="text-gray-400">on shift</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Sales" value={data.summary.sales_count} sub={`${data.summary.pairs} pairs`} />
            <Stat label="Sales RM" value={rm(data.summary.sales_total)} sub="Excludes voided" />
            <Stat label="QR total" value={rm(data.summary.qr_total)} />
            <Stat label="Xocks Card" value={rm(data.summary.card_voucher_total)} sub={`${data.summary.card_voucher_count} sale${data.summary.card_voucher_count === 1 ? '' : 's'} · discount given`} />
            <Stat label="Handover" value={data.shift.handover.agreed ? 'Agreed' : 'Disputed'}
              tone={data.shift.handover.agreed ? 'good' : 'bad'}
              sub={data.shift.handover.agreed ? 'No SKU disagreed' : `${data.shift.handover.flags} SKU${data.shift.handover.flags === 1 ? '' : 's'} recounted`} />
          </div>

          <ShiftWriteoffsExchanges shiftId={id} test={Boolean(test)} />

          <Card title="Cash and card">
            <div className={TABLE_WRAP}>
              <table className="min-w-full divide-y divide-gray-100">
                <thead className="bg-gray-50">
                  <tr><th className={TH}>Till</th><th className={TH}>Expected</th><th className={TH}>Counted / terminal</th><th className={TH}>Variance</th></tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  <tr>
                    <td className={TD}>Cash (float + cash sales)</td>
                    <td className={TD + ' tabular-nums'}>{rm(data.summary.cash_expected)}</td>
                    <td className={TD + ' tabular-nums'}>{rm(data.summary.cash_counted)}</td>
                    <td className={TD + ' tabular-nums font-medium ' + (data.summary.cash_variance ? 'text-red-600' : '')}>{signed(data.summary.cash_variance, true)}</td>
                  </tr>
                  <tr>
                    <td className={TD}>Card (sales vs terminal)</td>
                    <td className={TD + ' tabular-nums'}>{rm(data.summary.card_expected)}</td>
                    <td className={TD + ' tabular-nums'}>{rm(data.summary.card_terminal_total)}</td>
                    <td className={TD + ' tabular-nums font-medium ' + (data.summary.card_variance ? 'text-red-600' : '')}>{signed(data.summary.card_variance, true)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>

          <CashBreakdownCard shift={data.shift} />

          <Card title="Stock variance (display)">
            <div className="grid grid-cols-3 gap-4 mb-4">
              <Stat label="Missing, no pair" value={data.summary.missing_unpaired ? signed(data.summary.missing_unpaired) : '0'} tone={data.summary.missing_unpaired ? 'bad' : undefined}
                sub="Unexplained units short" />
              <Stat label="Likely rung wrong" value={data.summary.likely_rung_wrong} sub="SKUs paired with an over of the same type" />
              <Stat label="Over, no pair" value={data.summary.over_count} sub="SKUs over with nothing to pair" />
            </div>
            <p className="text-xs text-gray-500 mb-3">
              Missing and likely rung wrong are shown apart. A rung-wrong SKU is a short and an over of the same type in the same shift, so it is not stock lost.
            </p>
            <CountTable rows={data.counts.display} withClass />
          </Card>

          {data.counts.back.length > 0 && (
            <Card title="Stock variance (back)">
              <CountTable rows={data.counts.back} withClass={false} />
            </Card>
          )}

          <Card title="Handover">
            {data.shift.handover.agreed ? (
              <p className="text-sm text-gray-600">Both PTs agreed on every SKU at handover. No recount.</p>
            ) : data.start_checks.length === 0 ? (
              <p className="text-sm text-red-600">Handover was disputed, but no recount rows were saved.</p>
            ) : (
              <div className={TABLE_WRAP}>
                <table className="min-w-full divide-y divide-gray-100">
                  <thead className="bg-gray-50">
                    <tr><th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Previous count</th><th className={TH}>Recount (PT)</th><th className={TH}>Recount (2nd PT)</th><th className={TH}>Second PT</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.start_checks.map((c) => (
                      <tr key={c.product_id}>
                        <td className={TD + ' font-medium'}>{c.sku}</td>
                        <td className={TD}>{c.name}</td>
                        <td className={TD + ' tabular-nums'}>{c.previous_count}</td>
                        <td className={TD + ' tabular-nums'}>{c.recount_by_a}</td>
                        <td className={TD + ' tabular-nums'}>{c.recount_by_b}</td>
                        <td className={TD}>{c.second_name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`Sales (${data.sales.length})`}>
            {data.sales.length === 0 ? <Empty>No sales in this shift.</Empty> : (
              <div className={TABLE_WRAP}>
                <table className="min-w-full divide-y divide-gray-100">
                  <thead className="bg-gray-50">
                    <tr><th className={TH}>No.</th><th className={TH}>Time</th><th className={TH}>PT</th><th className={TH}>Payment</th><th className={TH}>Items</th><th className={TH}>Discount</th><th className={TH}>Total</th><th className={TH}>Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.sales.map((s) => (
                      <tr key={s.id} className={s.voided_at ? 'bg-gray-50 text-gray-400' : ''}>
                        <td className={TD + ' tabular-nums'}>#{s.sale_no}</td>
                        <td className={TD}>{fmtTime(s.created_at)}{s.offline && <span className="ml-1 text-[10px] text-amber-600">offline</span>}</td>
                        <td className={TD}>{s.staff_name}</td>
                        <td className={TD}>{METHOD[s.payment_method] ?? s.payment_method}</td>
                        <td className={TD}>{s.items.map((i) => `${i.sku}×${i.qty}`).join(', ')}</td>
                        <td className={TD}>{s.discount_label ? `${s.discount_label} (${rm(-s.discount_amount)})` : '—'}</td>
                        <td className={TD + ' tabular-nums'}>{rm(s.total)}</td>
                        <td className={TD}>
                          {s.voided_at ? <Badge tone="bad">Voided</Badge> : <Badge tone="ok">Sold</Badge>}
                          {s.voided_at && (
                            <span className="block text-[11px] text-gray-500 whitespace-normal max-w-xs">
                              {s.void_reason} · {s.void_staff_name} · {fmtTime(s.voided_at)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`Refills (${data.refills.length})`}>
            {data.refills.length === 0 ? <Empty>No refills in this shift.</Empty> : (
              <div className={TABLE_WRAP}>
                <table className="min-w-full divide-y divide-gray-100">
                  <thead className="bg-gray-50">
                    <tr><th className={TH}>Time</th><th className={TH}>PT</th><th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Qty</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.refills.map((r) => (
                      <tr key={r.id}>
                        <td className={TD}>{fmtTime(r.created_at)}</td>
                        <td className={TD}>{r.staff_name}</td>
                        <td className={TD + ' font-medium'}>{r.sku}</td>
                        <td className={TD}>{r.name}</td>
                        <td className={TD + ' tabular-nums'}>{r.qty}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {data.flags.length > 0 && (
            <Card title="Flags from this shift's sales">
              <ul className="text-sm space-y-1">
                {data.flags.map((f) => (
                  <li key={f.id}>
                    Sale #{f.sale_no ?? '?'}: {f.sku} short by {f.shortfall}
                    {f.resolved_at ? <span className="text-gray-400"> · resolved {fmtTime(f.resolved_at)}</span> : <span className="text-red-600"> · open</span>}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  )
}

function CountTable({ rows, withClass }: {
  rows: { product_id: string; sku: string; name: string; expected: number; counted: number; variance: number; classification?: Cls; paired_with?: string | null }[]
  withClass: boolean
}) {
  if (rows.length === 0) return <Empty>No counts for this shift.</Empty>
  return (
    <div className={TABLE_WRAP}>
      <table className="min-w-full divide-y divide-gray-100">
        <thead className="bg-gray-50">
          <tr>
            <th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Expected</th>
            <th className={TH}>Counted</th><th className={TH}>Variance</th>
            {withClass && <th className={TH}>Classification</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((r) => (
            <tr key={r.product_id}>
              <td className={TD + ' font-medium'}>{r.sku}</td>
              <td className={TD}>{r.name}</td>
              <td className={TD + ' tabular-nums'}>{r.expected}</td>
              <td className={TD + ' tabular-nums'}>{r.counted}</td>
              <td className={TD + ' tabular-nums ' + (r.variance < 0 ? 'text-red-600 font-medium' : r.variance > 0 ? 'text-amber-700' : 'text-gray-400')}>{signed(r.variance)}</td>
              {withClass && (
                <td className={TD}>
                  {r.classification && r.classification !== 'ok' ? (
                    <span className="flex items-center gap-2">
                      <Badge tone={CLASS_LABEL[r.classification].tone}>{CLASS_LABEL[r.classification].text}</Badge>
                      {r.paired_with && <span className="text-[11px] text-gray-500">with {r.paired_with}</span>}
                    </span>
                  ) : <span className="text-gray-400 text-xs">—</span>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
