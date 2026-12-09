'use client'

import { useEffect, useState } from 'react'
import { api, Banner, useAction } from './shared'

interface Row { registrations: number; codes: number; redeemed_online: number; redeemed_cm: number; expired: number }
interface Funnel {
  months: ({ month: string; scans: number } & Row)[]
  stores: ({ store: string } & Row)[]
}

function Table({ head, rows }: { head: string; rows: { key: string; label: string; scans?: number; r: Row }[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 text-left text-xs text-gray-500">
          <tr><th className="px-3 py-2">{head}</th><th className="px-3 py-2 text-right">Scans</th><th className="px-3 py-2 text-right">Registrations</th><th className="px-3 py-2 text-right">Codes</th><th className="px-3 py-2 text-right">Redeemed online</th><th className="px-3 py-2 text-right">Redeemed CM</th><th className="px-3 py-2 text-right">Expired</th></tr>
        </thead>
        <tbody>
          {rows.map((x) => (
            <tr key={x.key} className="border-t border-gray-100">
              <td className="px-3 py-2">{x.label}</td>
              <td className="px-3 py-2 text-right tabular-nums">{x.scans ?? '—'}</td>
              <td className="px-3 py-2 text-right tabular-nums">{x.r.registrations}</td>
              <td className="px-3 py-2 text-right tabular-nums">{x.r.codes}</td>
              <td className="px-3 py-2 text-right tabular-nums">{x.r.redeemed_online}</td>
              <td className="px-3 py-2 text-right tabular-nums">{x.r.redeemed_cm}</td>
              <td className="px-3 py-2 text-right tabular-nums">{x.r.expired}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-500">No data yet.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}

export function FunnelTab() {
  const [f, setF] = useState<Funnel | null>(null)
  const { error, setError } = useAction()
  useEffect(() => {
    api<Funnel>('/api/admin/crm/funnel').then(setF).catch((e) => setError(e instanceof Error ? e.message : 'Could not load'))
  }, [setError])
  return (
    <div className="space-y-6">
      <Banner error={error} />
      <p className="text-xs text-gray-500 max-w-2xl">Last 12 months. Months are Malaysian calendar months. Registrations, codes, redemptions and expiry are counted by the month the member registered. Scans are counted by the month they happened. A voucher is never counted as both redeemed and expired.</p>
      {!f ? <p className="text-sm text-gray-500">Loading…</p> : (
        <>
          <section className="space-y-2">
            <h2 className="font-semibold text-sm">By month</h2>
            <Table head="Month" rows={f.months.map((m) => ({ key: m.month, label: m.month, scans: m.scans, r: m }))} />
          </section>
          <section className="space-y-2">
            <h2 className="font-semibold text-sm">By place picked up</h2>
            <Table head="Place" rows={f.stores.map((s, i) => ({ key: String(i), label: s.store, r: s }))} />
          </section>
        </>
      )}
    </div>
  )
}
