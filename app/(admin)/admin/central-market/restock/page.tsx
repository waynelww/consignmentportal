'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Badge, Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, Stat, TABLE_WRAP, TD, TH, fmtDay, fmtTime, qs, useCmData, KLink, useAdminKiosk } from '@/components/admin/central-market/ui'
import { PhotoThumb, VoidButton } from '@/components/admin/central-market/writeoff-views'
import { ResponsiveTable } from '@/components/shared/mobile'
import { whatsappUrl } from '@/lib/cm/share'
import { lineName } from '@/lib/cm/incoming'
import { cmBusinessDay } from '@/lib/cm/day'
import { cn } from '@/lib/utils'

interface RestockRow {
  id: string; created_at: string; business_day: string; shift_id: string; staff_id: string; staff: string
  source: 'event' | 'office' | 'other'; event_name: string | null; note: string | null; from_label: string
  total_pairs: number; items: { product_id: string; sku: string; name: string; qty: number }[]
  photo_url: string | null; voided_at: string | null; void_reason: string | null; voided_by: string | null; message: string
}
interface RestockData {
  rows: RestockRow[]
  totals: { pairs: number; records: number; voided: number; by_source: { key: string; records: number; pairs: number }[] }
}

// Restock counts: deliveries the PT on shift counted straight into CM BACK stock.
// "From Office / an event" is a label only: no Office or event stock was moved.
export default function CmRestockPage() {
  const kiosk = useAdminKiosk()
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const [test, setTest] = useState(false)
  const scope = test ? 'test' : undefined
  const { data, error, loading, reload } = useCmData<RestockData>(`/api/admin/cm/incoming${qs({ ...range, scope })}`)

  return (
    <div className="space-y-6">
      <CmNav />
      {test && (
        <div role="status" className="rounded-xl border border-orange-300 bg-orange-50 px-5 py-3 text-sm text-orange-900">
          <span className="font-semibold">TEST DATA — not real.</span> Test PTs&apos; restock counts from the sandbox. Cleared by Reset test data.
        </div>
      )}
      <Card title="Restock counts" action={<CsvLink href={`/api/admin/cm/incoming${qs({ ...range, scope, format: 'csv' })}`} />}>
        <div className="flex flex-wrap items-end justify-between gap-4 mb-4">
          <DateRange from={range.from} to={range.to} onChange={setRange} />
          <button onClick={() => setTest((t) => !t)}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-medium', test ? 'bg-orange-500 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>
            {test ? 'Showing test data' : 'Show test data'}
          </button>
        </div>
        <p className="text-xs text-gray-500 mb-4">
          Socks the PT on shift counted in when a delivery arrived. Each line was added to {kiosk.name} <b>back</b> stock from nothing
          (like Add stock), logged in the stock ledger. &quot;From&quot; is a label only: Office and event stock were not touched.
          Voiding takes the pairs off back stock again, and is refused if back stock no longer holds them.
        </p>
        <ErrorBanner message={error} />
        {loading && !data ? <div className="h-32 bg-gray-100 animate-pulse rounded-lg" /> : data && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Stat label="Pairs received" value={data.totals.pairs} />
              <Stat label="Restock counts" value={data.totals.records} sub={`${data.totals.voided} voided`} />
              {data.totals.by_source.map((s) => <Stat key={s.key} label={`From ${s.key}`} value={s.pairs} sub={`${s.records} count${s.records === 1 ? '' : 's'}`} />)}
            </div>
            <RestockTable rows={data.rows} onChanged={reload} />
          </div>
        )}
      </Card>
    </div>
  )
}

function RestockTable({ rows, onChanged }: { rows: RestockRow[]; onChanged: () => void }) {
  if (rows.length === 0) return <Empty>No restock counts.</Empty>
  return (
    <div className={TABLE_WRAP}>
      <ResponsiveTable stickyFirstColumn><table className="w-full">
        <thead className="bg-gray-50">
          <tr>
            <th className={TH}>When</th><th className={TH}>PT</th><th className={TH}>Shift</th><th className={TH}>From</th>
            <th className={TH}>Socks (pairs)</th><th className={TH}>Total</th><th className={TH}>Photo</th><th className={TH}></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`border-t border-gray-100 align-top ${r.voided_at ? 'opacity-60' : ''}`}>
              <td className={TD}>{fmtTime(r.created_at)}</td>
              <td className={TD}>{r.staff}</td>
              <td className={TD}><KLink className="underline text-xs" href={`/admin/central-market/shifts/${r.shift_id}`}>{fmtDay(r.business_day)}</KLink></td>
              <td className={`${TD} whitespace-normal min-w-[140px]`}>{r.from_label}</td>
              <td className={`${TD} whitespace-normal min-w-[220px]`}>
                <ul className="space-y-0.5">
                  {r.items.map((i) => (
                    <li key={i.product_id}>{lineName(i.name)} <span className="font-mono text-[11px] text-gray-400">{i.sku}</span> — <b>{i.qty}</b></li>
                  ))}
                </ul>
              </td>
              <td className={`${TD} font-semibold`}>{r.total_pairs}</td>
              <td className={TD}><PhotoThumb url={r.photo_url} /></td>
              <td className={TD}>
                <div className="flex flex-col items-start gap-1.5">
                  <button type="button" className="text-xs text-gray-700 hover:underline"
                    onClick={() => { navigator.clipboard.writeText(r.message).then(() => toast.success('Restock message copied')).catch(() => toast.error('Could not copy')) }}>
                    Copy message
                  </button>
                  <a className="text-xs text-emerald-700 hover:underline" href={whatsappUrl(r.message)} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                  {r.voided_at ? (
                    <span className="whitespace-normal max-w-[220px]">
                      <Badge tone="neutral">Voided</Badge>
                      <span className="block text-[11px] text-gray-500 mt-0.5">{fmtTime(r.voided_at)}{r.voided_by ? ` · ${r.voided_by}` : ''}: {r.void_reason}</span>
                    </span>
                  ) : (
                    <VoidButton url={`/api/admin/cm/incoming/${r.id}/void`} what="Restock count" onDone={onChanged}
                      doneText="Restock count voided. The pairs were taken off back stock."
                      help="Takes every line off back stock again (logged). Refused if back stock no longer holds them." />
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table></ResponsiveTable>
    </div>
  )
}
