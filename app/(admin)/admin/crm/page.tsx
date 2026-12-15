'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, Banner, Stat, btnLine, fmtDate } from '@/components/admin/crm/shared'
import { MembersTab } from '@/components/admin/crm/MembersTab'
import { VouchersTab } from '@/components/admin/crm/VouchersTab'
import { DrawTab } from '@/components/admin/crm/DrawTab'
import { SettingsTab } from '@/components/admin/crm/SettingsTab'
import { FunnelTab } from '@/components/admin/crm/FunnelTab'
import { PointsTab, type Point } from '@/components/admin/crm/PointsTab'
import { ResponsiveTable } from '@/components/shared/mobile'

interface Overview {
  totals: {
    members: number; active: number; expired: number; pending: number; shopify_failed: number
    redeemed: { online: number; cm: number; other: number }; scans_30d: number
  }
  scans_by_day: { day: string; count: number }[]
  flags: { id: string; kind: string; detail: string; created_at: string }[]
  deactivate_failed: { id: string; code: string; deactivate_attempts: number; deactivate_error: string | null }[]
  stores: Point[]
  errors: string[]
}

type Tab = 'overview' | 'funnel' | 'members' | 'vouchers' | 'draw' | 'points' | 'settings' | 'attention'
const TABS: { key: Tab; label: string }[] = [
  { key: 'overview', label: 'Overview' }, { key: 'funnel', label: 'Funnel' }, { key: 'members', label: 'Members' },
  { key: 'vouchers', label: 'Vouchers' }, { key: 'draw', label: 'Lucky draw' }, { key: 'points', label: 'Locations' },
  { key: 'settings', label: 'Settings' }, { key: 'attention', label: 'Needs attention' },
]

export default function XocksCardAdminPage() {
  const [tab, setTab] = useState<Tab>('overview')
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await api<Overview>('/api/admin/crm/overview'))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load')
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function act(key: string, url: string, method: 'POST' | 'PATCH') {
    setBusy(key)
    try {
      await api(url, { method })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed')
    } finally {
      setBusy(null)
    }
  }

  const attention = (data?.flags.length ?? 0) + (data?.deactivate_failed.length ?? 0)

  return (
    <div className="space-y-6 max-w-6xl">
      <div>
        <h1 className="text-2xl font-black tracking-tight">Xocks Card</h1>
        <p className="text-sm text-gray-500">Voucher cards from /card. Separate from Xocks Gang. Only admins see this page.</p>
      </div>

      <div className="flex gap-2 flex-wrap border-b border-gray-200">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-3 py-2 text-sm -mb-px border-b-2 ${tab === t.key ? 'border-black font-semibold' : 'border-transparent text-gray-500'}`}>
            {t.label}{t.key === 'attention' && attention > 0 ? ` (${attention})` : ''}
          </button>
        ))}
        <button onClick={load} className="ml-auto text-xs text-gray-500 hover:text-gray-800 px-2">Refresh</button>
      </div>

      <Banner error={error} />
      {data?.errors.length ? <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">Some figures did not load: {data.errors.join('; ')}</div> : null}

      {tab === 'overview' && data && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Members" value={data.totals.members} />
            <Stat label="Active cards" value={data.totals.active} />
            <Stat label="Used online" value={data.totals.redeemed.online} />
            <Stat label="Used at Central Market" value={data.totals.redeemed.cm} />
            <Stat label="Expired" value={data.totals.expired} />
            <Stat label="Still being created" value={data.totals.pending} />
            <Stat label="Shopify failed" value={data.totals.shopify_failed} />
            <Stat label="Scans, last 30 days" value={data.totals.scans_30d} />
          </div>
          <section>
            <h2 className="font-semibold mb-2">Scans per day (MYT, last 30 days)</h2>
            {data.scans_by_day.length === 0 ? <p className="text-sm text-gray-500">No scans yet.</p> : (
              <ResponsiveTable stickyFirstColumn><table className="text-sm"><tbody>
                {data.scans_by_day.map((d) => <tr key={d.day}><td className="pr-6 py-0.5 text-gray-600">{d.day}</td><td className="font-mono">{d.count}</td></tr>)}
              </tbody></table></ResponsiveTable>
            )}
          </section>
          <a href="/api/admin/crm/members?format=csv" className={`${btnLine} tap`}>Download members (CSV)</a>
        </div>
      )}

      {tab === 'funnel' && <FunnelTab />}
      {tab === 'members' && data && <MembersTab stores={data.stores.filter((s) => s.active)} />}
      {tab === 'vouchers' && <VouchersTab />}
      {tab === 'draw' && <DrawTab />}
      {tab === 'points' && data && <PointsTab points={data.stores} onChanged={load} />}
      {tab === 'settings' && <SettingsTab />}

      {tab === 'attention' && data && (
        <div className="space-y-6">
          <section>
            <h2 className="font-semibold mb-2">Shopify code still on (Central Market sale)</h2>
            <p className="text-sm text-gray-500 mb-2">These were used at the till but the Shopify code could not be switched off. Retry until it shows done.</p>
            {data.deactivate_failed.length === 0 ? <p className="text-sm text-gray-500">None.</p> : (
              <ul className="space-y-2">
                {data.deactivate_failed.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm">
                    <span><span className="font-mono">{v.code}</span> · {v.deactivate_attempts} attempts · {v.deactivate_error ?? 'unknown error'}</span>
                    <button disabled={busy === v.id} onClick={() => act(v.id, `/api/admin/crm/vouchers/${v.id}/deactivate`, 'POST')}
                      className="rounded-full bg-black text-white px-3 py-1.5 text-xs disabled:opacity-50">{busy === v.id ? 'Retrying…' : 'Retry'}</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h2 className="font-semibold mb-2">Flags</h2>
            {data.flags.length === 0 ? <p className="text-sm text-gray-500">Nothing open.</p> : (
              <ul className="space-y-2">
                {data.flags.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
                    <span><span className="font-semibold">{f.kind.replace(/_/g, ' ')}</span> · {f.detail} <span className="text-gray-500">({fmtDate(f.created_at)})</span></span>
                    <button disabled={busy === f.id} onClick={() => act(f.id, `/api/admin/crm/flags/${f.id}`, 'PATCH')} className={btnLine}>Mark resolved</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
