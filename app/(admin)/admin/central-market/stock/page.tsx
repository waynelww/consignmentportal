'use client'

import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import {
  BTN_DARK, Card, CmNav, CsvLink, DateRange, Empty, ErrorBanner, INPUT, TABLE_WRAP, TD, TH, cmFetch, fmtTime,
  qs, useAdminKiosk, useCmData,
} from '@/components/admin/central-market/ui'
import { CmStockMove } from '@/components/admin/central-market/stock-move'
import { cmBusinessDay } from '@/lib/cm/day'
import { cn } from '@/lib/utils'
import { ResponsiveTable } from '@/components/shared/mobile'

interface StockRow {
  product_id: string; sku: string; name: string; category: string; on_list: boolean
  display: number; back: number; location_total: number; reconciles: boolean
  par: number; below_par_qty: number | null
}
interface Refill { id: string; date: string; created_at: string; staff: string; sku: string; name: string; qty: number }
interface Added { id: string; date: string; type: 'office' | 'added' | 'removed'; sku: string; name: string; qty: number; reason: string }

const addedTypeLabel = (t: Added['type'], short: string) =>
  t === 'office' ? `Office → ${short}` : t === 'added' ? `${short} added` : `${short} removed`

export default function CmStockPage() {
  const kiosk = useAdminKiosk()
  const stock = useCmData<{ live: boolean; rows: StockRow[] }>('/api/admin/cm/stock')
  const rows = stock.data?.rows ?? []
  const listed = rows.filter((r) => r.on_list)

  return (
    <div className="space-y-6">
      <CmNav />
      <ErrorBanner message={stock.error} />

      <Card title="Stock by SKU"
        action={<CsvLink href="/api/admin/cm/stock?format=csv" />}>
        <p className="text-xs text-gray-500 mb-4">
          Display is what PTs sell from. Back is the store room. Location total is Display + Back and should always match.
          Below par means Display is under the par for that SKU.
        </p>
        <ParBulk onDone={stock.reload} />
        {stock.loading && !stock.data ? (
          <div className="h-40 bg-gray-100 animate-pulse rounded-lg mt-4" />
        ) : rows.length === 0 ? (
          <Empty>No SKUs on the {kiosk.name} list yet.</Empty>
        ) : (
          <div className={cn(TABLE_WRAP, 'mt-4')}>
            <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
              <thead className="bg-gray-50">
                <tr>
                  <th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Category</th>
                  <th className={TH}>Display</th><th className={TH}>Back</th><th className={TH}>Location total</th>
                  <th className={TH}>Par</th><th className={TH}>Below par</th><th className={TH}>On list</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <StockTableRow key={r.product_id} row={r} onSaved={stock.reload} />
                ))}
              </tbody>
            </table></ResponsiveTable>
          </div>
        )}
      </Card>

      <CmStockMove
        products={listed.map((r) => ({ id: r.product_id, sku: r.sku, name: r.name, back: r.back }))}
        onDone={stock.reload} />

      <AdjustForm products={listed} onDone={stock.reload} />

      <RefillHistory />
      <StockAdded />
    </div>
  )
}

function StockTableRow({ row, onSaved }: { row: StockRow; onSaved: () => void }) {
  const [par, setPar] = useState(String(row.par))
  const [saving, setSaving] = useState(false)
  const dirty = par !== String(row.par)
  const belowPar = row.on_list && row.display < row.par

  async function save() {
    const n = Number(par)
    if (!Number.isInteger(n) || n < 0 || n > 999) { toast.error('Par must be a whole number from 0 to 999'); return }
    setSaving(true)
    try {
      await cmFetch('/api/admin/cm/stock', { method: 'PATCH', body: JSON.stringify({ product_id: row.product_id, par: n }) })
      toast.success(`Par for ${row.sku} saved`)
      onSaved()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <tr className={cn(belowPar && 'bg-red-50', !row.on_list && 'text-gray-400')}>
      <td className={TD + ' font-medium'}>{row.sku}</td>
      <td className={TD}>{row.name}</td>
      <td className={TD}>{row.category || '—'}</td>
      <td className={TD + ' tabular-nums'}>{row.display}</td>
      <td className={TD + ' tabular-nums'}>{row.back}</td>
      <td className={TD + ' tabular-nums'}>
        {row.location_total}
        {!row.reconciles && <span className="ml-2 text-[11px] font-medium text-red-600" title="Display + Back does not equal the location total">does not reconcile</span>}
      </td>
      <td className={TD}>
        <div className="flex items-center gap-1.5">
          <input type="number" min={0} max={999} value={par} disabled={!row.on_list}
            onChange={(e) => setPar(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && dirty) save() }}
            className={cn(INPUT, 'w-20 tabular-nums')} />
          {dirty && (
            <button onClick={save} disabled={saving} className={BTN_DARK}>{saving ? 'Saving…' : 'Save'}</button>
          )}
        </div>
      </td>
      <td className={TD + ' tabular-nums ' + (belowPar ? 'font-semibold text-red-600' : '')}>
        {row.below_par_qty == null ? '—' : row.below_par_qty}
      </td>
      <td className={TD}>{row.on_list ? 'Yes' : 'No'}</td>
    </tr>
  )
}

function ParBulk({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)

  async function setAll() {
    const n = Number(value)
    if (value === '' || !Number.isInteger(n) || n < 0 || n > 999) { toast.error('Enter a par from 0 to 999'); return }
    if (!window.confirm(`Set the par of every listed SKU to ${n}?`)) return
    setBusy(true)
    try {
      const res = await cmFetch<{ updated: number }>('/api/admin/cm/stock', { method: 'PATCH', body: JSON.stringify({ all: true, par: n }) })
      toast.success(`Par set to ${n} for ${res.updated} SKUs`)
      setValue('')
      onDone()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-end gap-2 flex-wrap">
      <label className="text-xs text-gray-500">Set every listed SKU to par
        <input type="number" min={0} max={999} value={value} onChange={(e) => setValue(e.target.value)}
          className={cn(INPUT, 'block mt-1 w-24 tabular-nums')} />
      </label>
      <button onClick={setAll} disabled={busy || value === ''} className={BTN_DARK}>Set all to {value || 'N'}</button>
    </div>
  )
}

function AdjustForm({ products, onDone }: { products: StockRow[]; onDone: () => void }) {
  const [productId, setProductId] = useState('')
  const [zone, setZone] = useState<'display' | 'back'>('display')
  const [delta, setDelta] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const n = Number(delta)
    if (!productId) { toast.error('Pick a SKU'); return }
    if (!Number.isInteger(n) || n === 0) { toast.error('Quantity change must be a whole number, not 0'); return }
    if (reason.trim() === '') { toast.error('A reason is required'); return }
    setBusy(true)
    try {
      await cmFetch('/api/admin/cm/stock', {
        method: 'POST',
        body: JSON.stringify({ product_id: productId, zone, delta: n, reason: reason.trim() }),
      })
      toast.success('Stock adjusted')
      setDelta(''); setReason('')
      onDone()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title="Manual stock adjustment">
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-[2fr_1fr_1fr_3fr_auto] items-end">
        <label className="text-xs text-gray-500">SKU
          <select value={productId} onChange={(e) => setProductId(e.target.value)} className={cn(INPUT, 'block mt-1 w-full')}>
            <option value="">Choose a SKU</option>
            {products.map((p) => <option key={p.product_id} value={p.product_id}>{p.sku} · {p.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-gray-500">Zone
          <select value={zone} onChange={(e) => setZone(e.target.value as 'display' | 'back')} className={cn(INPUT, 'block mt-1 w-full')}>
            <option value="display">Display</option>
            <option value="back">Back</option>
          </select>
        </label>
        <label className="text-xs text-gray-500">Change (±)
          <input type="number" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="e.g. -2"
            className={cn(INPUT, 'block mt-1 w-full tabular-nums')} />
        </label>
        <label className="text-xs text-gray-500">Reason (required)
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200}
            className={cn(INPUT, 'block mt-1 w-full')} placeholder="e.g. damaged in wash" />
        </label>
        <button type="submit" disabled={busy} className={BTN_DARK}>{busy ? 'Saving…' : 'Adjust'}</button>
      </form>
      <p className="text-xs text-gray-500 mt-3">Changes Display or Back and the location total by the same amount. A change that would take a zone below 0 is refused.</p>
    </Card>
  )
}

function RefillHistory() {
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const { data, error, loading } = useCmData<{ rows: Refill[] }>(`/api/admin/cm/stock/refills${qs(range)}`)
  return (
    <Card title="Refill history (Back → Display)" action={<CsvLink href={`/api/admin/cm/stock/refills${qs({ ...range, format: 'csv' })}`} />}>
      <div className="mb-4"><DateRange from={range.from} to={range.to} onChange={setRange} /></div>
      <ErrorBanner message={error} />
      {loading && !data ? <div className="h-24 bg-gray-100 animate-pulse rounded-lg" /> :
        !data || data.rows.length === 0 ? <Empty>No refills in this range.</Empty> : (
          <div className={TABLE_WRAP}>
            <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
              <thead className="bg-gray-50"><tr>
                <th className={TH}>Time</th><th className={TH}>PT</th><th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Qty</th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className={TD}>{fmtTime(r.created_at)}</td>
                    <td className={TD}>{r.staff}</td>
                    <td className={TD + ' font-medium'}>{r.sku}</td>
                    <td className={TD}>{r.name}</td>
                    <td className={TD + ' tabular-nums'}>{r.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table></ResponsiveTable>
          </div>
        )}
    </Card>
  )
}

function StockAdded() {
  const kiosk = useAdminKiosk()
  const today = cmBusinessDay()
  const [range, setRange] = useState({ from: today, to: today })
  const { data, error, loading } = useCmData<{ rows: Added[] }>(`/api/admin/cm/stock/received${qs(range)}`)
  return (
    <Card title="Stock added" action={<CsvLink href={`/api/admin/cm/stock/received${qs({ ...range, format: 'csv' })}`} />}>
      <p className="text-xs text-gray-500 mb-4">
        Pairs added to or removed from the {kiosk.name} location in this range, plus the old Office → {kiosk.short} transfers for history.
      </p>
      <div className="mb-4"><DateRange from={range.from} to={range.to} onChange={setRange} /></div>
      <ErrorBanner message={error} />
      {loading && !data ? <div className="h-24 bg-gray-100 animate-pulse rounded-lg" /> :
        !data || data.rows.length === 0 ? <Empty>Nothing was added or removed in this range.</Empty> : (
          <div className={TABLE_WRAP}>
            <ResponsiveTable stickyFirstColumn><table className="min-w-full divide-y divide-gray-100">
              <thead className="bg-gray-50"><tr>
                <th className={TH}>Date</th><th className={TH}>Type</th><th className={TH}>SKU</th><th className={TH}>Name</th><th className={TH}>Qty</th><th className={TH}>Reason</th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className={TD}>{r.date}</td>
                    <td className={TD}>{addedTypeLabel(r.type, kiosk.short)}</td>
                    <td className={TD + ' font-medium'}>{r.sku}</td>
                    <td className={TD}>{r.name}</td>
                    <td className={TD + ' tabular-nums'}>{r.qty}</td>
                    <td className={TD}>{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table></ResponsiveTable>
          </div>
        )}
    </Card>
  )
}
