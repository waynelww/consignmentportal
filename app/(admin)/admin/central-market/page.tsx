'use client'

import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { TillLinkCard } from '@/components/admin/central-market/till-link-card'
import {
  Card, CmNav, CsvLink, Empty, ErrorBanner, Stat, TABLE_WRAP, TD, TH, fmtDay, fmtTime, rm, useCmData, KLink } from '@/components/admin/central-market/ui'
import { ResponsiveTable } from '@/components/shared/mobile'

interface Overview {
  live: boolean
  baseline_at: string | null
  /** While not live: the PT opening count on the till (SKUs counted / on the list). */
  opening?: { counted: number; total: number } | null
  business_day: string
  on_shift: { id: string; staff_name: string; opening_float: number; started_at: string } | null
  today: { business_day: string; sales_count: number; total: number; cash: number; card: number; qr: number; voided_count: number; card_voucher_count: number; card_voucher_total: number; gift_sets?: number; gift_set_total?: number }
  gift_set_enabled?: boolean
  below_par: { product_id: string; sku: string; name: string; display: number; par: number; need: number; back: number }[]
  flags_open: number
  /** Parked sync items waiting for the admin (Parked sync tab). */
  parked_open?: number
}

export default function CentralMarketOverviewPage() {
  const { data, error, loading, reload } = useCmData<Overview>('/api/admin/cm/overview')

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <CmNav />
        <button onClick={reload} className="text-xs text-gray-500 hover:text-gray-800">Refresh</button>
      </div>

      <ErrorBanner message={error} />

      <TillLinkCard />

      {data && (data.parked_open ?? 0) > 0 && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">{data.parked_open} parked sync item{data.parked_open === 1 ? '' : 's'} need{data.parked_open === 1 ? 's' : ''} you.</p>
            <p className="mt-1">A phone could not send {data.parked_open === 1 ? 'it' : 'them'} to {data.parked_open === 1 ? 'its' : 'their'} shift (it had closed, or the PT had left it).{' '}
              <KLink href="/admin/central-market/parked" className="font-semibold underline">Apply or discard</KLink></p>
          </div>
        </div>
      )}

      {data && !data.live && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-medium" data-testid="overview-not-live">
              Till not live — opening count in progress{data.opening ? ` (${data.opening.counted}/${data.opening.total})` : ''}
            </p>
            <p className="mt-1">PTs cannot sell until the opening count is confirmed on the till (or here).{' '}
              <KLink href="/admin/central-market/settings?tab=opening" className="underline font-medium">Go to Settings → Go-live opening count</KLink>
            </p>
          </div>
        </div>
      )}

      {loading && !data && <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-24 bg-gray-100 animate-pulse rounded-xl" />)}</div>}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="On shift now"
              value={data.on_shift ? data.on_shift.staff_name : 'No one'}
              sub={data.on_shift ? `Since ${fmtTime(data.on_shift.started_at)} · float ${rm(data.on_shift.opening_float)}` : 'No shift is open'} />
            <Stat label={`Sales today (${fmtDay(data.business_day)})`} value={data.today.sales_count}
              sub={`${data.today.voided_count} voided`} />
            <Stat label="Takings today" value={rm(data.today.total)} sub="Excludes voided sales" />
            <Stat label="Xocks Card today" value={rm(data.today.card_voucher_total)}
              sub={`${data.today.card_voucher_count} sale${data.today.card_voucher_count === 1 ? '' : 's'} · discount given`} />
            {(data.gift_set_enabled || (data.today.gift_sets ?? 0) > 0) && (
              <Stat label="Gift sets sold today" value={`${data.today.gift_sets ?? 0} · ${rm(data.today.gift_set_total ?? 0)}`}
                sub="Sets × price after 3-for, not voided" />
            )}
            <Stat label="Open flags" value={data.flags_open}
              tone={data.flags_open > 0 ? 'bad' : undefined}
              sub={<KLink href="/admin/central-market/settings?tab=flags" className="underline tap">Review offline shortfalls</KLink>} />
          </div>

          <Card title="Takings today by payment method">
            <div className="grid grid-cols-3 gap-4">
              <Stat label="Cash" value={rm(data.today.cash)} />
              <Stat label="Card" value={rm(data.today.card)} />
              <Stat label="QR" value={rm(data.today.qr)} />
            </div>
          </Card>

          <Card title="Display below par" action={<CsvLink href="/api/admin/cm/overview?format=csv" />}>
            {data.below_par.length === 0 ? (
              <Empty>Every listed SKU is at or above its par.</Empty>
            ) : (
              <div className={TABLE_WRAP}>
                <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className={TH}>SKU</th><th className={TH}>Name</th>
                      <th className={TH}>Display</th><th className={TH}>Par</th>
                      <th className={TH}>Need</th><th className={TH}>Back</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.below_par.map((r) => (
                      <tr key={r.product_id}>
                        <td className={TD + ' font-medium'}>{r.sku}</td>
                        <td className={TD}>{r.name}</td>
                        <td className={TD + ' tabular-nums'}>{r.display}</td>
                        <td className={TD + ' tabular-nums'}>{r.par}</td>
                        <td className={TD + ' tabular-nums font-semibold text-red-600'}>{r.need}</td>
                        <td className={TD + ' tabular-nums'}>{r.back}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></ResponsiveTable>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
