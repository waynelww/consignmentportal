'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, input, btnLine, fmtDate, fmtDay, Banner, useAction } from './shared'

interface V {
  id: string; code: string; percent: number; min_spend: number; valid_until: string; shopify_status: string
  redeemed_at: string | null; redeemed_channel: string | null; redeemed_order_number: string | null; cm_total: number | null
  deactivate_status: string | null; expired_at: string | null; member: string; whatsapp: string; email: string
  status: string; anonymised: boolean
}

const STATUS_LABEL: Record<string, string> = {
  active: 'Active', redeemed_online: 'Redeemed online', redeemed_cm: 'Redeemed at CM', redeemed_other: 'Redeemed (other)',
  expired: 'Expired', shopify_pending: 'Shopify pending', shopify_failed: 'Shopify failed',
}
const FILTERS = Object.keys(STATUS_LABEL)

export function VouchersTab() {
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<V[]>([])
  const [total, setTotal] = useState(0)
  const { busy, error, notice, run, setError } = useAction()

  const load = useCallback(async (s: string, term: string) => {
    try {
      const params = new URLSearchParams()
      if (s) params.set('status', s)
      if (term) params.set('q', term)
      const json = await api<{ vouchers: V[]; total: number }>(`/api/admin/crm/vouchers?${params}`)
      setRows(json.vouchers); setTotal(json.total)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load') }
  }, [setError])

  useEffect(() => { load('', '') }, [load])

  const csvHref = `/api/admin/crm/vouchers?format=csv${status ? `&status=${status}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`

  return (
    <div className="space-y-4">
      <Banner error={error} notice={notice} />
      <div className="flex flex-wrap gap-2 items-center">
        <select value={status} onChange={(e) => { setStatus(e.target.value); load(e.target.value, q) }} className={`${input} max-w-[200px]`}>
          <option value="">All statuses</option>
          {FILTERS.map((f) => <option key={f} value={f}>{STATUS_LABEL[f]}</option>)}
        </select>
        <form onSubmit={(e) => { e.preventDefault(); load(status, q.trim()) }} className="flex gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Code (XCARD-…)" className={`${input} max-w-[220px] font-mono`} />
          <button className={btnLine}>Find</button>
        </form>
        <a href={csvHref} className={btnLine}>Download CSV</a>
        <span className="text-xs text-gray-500 ml-auto">{total} voucher{total === 1 ? '' : 's'}{total > 500 ? ' (first 500 shown)' : ''}</span>
      </div>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs text-gray-500">
            <tr><th className="px-3 py-2">Code</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Member</th><th className="px-3 py-2">Offer</th><th className="px-3 py-2">Valid until</th><th className="px-3 py-2">Used</th><th className="px-3 py-2"></th></tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} className="border-t border-gray-100">
                <td className="px-3 py-2 font-mono">{v.code}</td>
                <td className="px-3 py-2">
                  <span className={v.status === 'shopify_failed' || (v.status === 'redeemed_cm' && v.deactivate_status === 'failed') ? 'text-red-700 font-semibold' : ''}>
                    {STATUS_LABEL[v.status] ?? v.status}
                  </span>
                  {v.status === 'redeemed_cm' && v.deactivate_status === 'failed' && <span className="block text-xs text-red-700">Shopify code still on</span>}
                </td>
                <td className="px-3 py-2">{v.anonymised ? <span className="text-gray-400">anonymised</span> : <>{v.member}<span className="block text-xs text-gray-500 font-mono">{v.whatsapp}</span></>}</td>
                <td className="px-3 py-2">{v.percent}% · min RM{Number(v.min_spend).toFixed(0)}</td>
                <td className="px-3 py-2">{fmtDay(v.valid_until)}</td>
                <td className="px-3 py-2 text-xs text-gray-600">
                  {v.redeemed_at ? `${fmtDate(v.redeemed_at)} · ${v.redeemed_channel === 'cm' ? `Central Market${v.cm_total != null ? ` · RM${Number(v.cm_total).toFixed(2)}` : ''}` : v.redeemed_channel === 'online' ? `online${v.redeemed_order_number ? ` #${v.redeemed_order_number}` : ''}` : v.redeemed_channel}` : '—'}
                </td>
                <td className="px-3 py-2">
                  {v.redeemed_channel === 'cm' && v.deactivate_status !== 'done' && (
                    <button disabled={busy === v.id} onClick={() => run(v.id, () => api(`/api/admin/crm/vouchers/${v.id}/deactivate`, { method: 'POST' }), 'Shopify code switched off.').then(() => load(status, q))}
                      className={btnLine}>Retry switch-off</button>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-500">No vouchers match.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

