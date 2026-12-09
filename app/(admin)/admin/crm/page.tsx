'use client'

import { useCallback, useEffect, useState } from 'react'

interface Overview {
  totals: { members: number; active: number; expired: number; pending: number; redeemed: { online: number; cm: number; shopify_other: number }; scans_30d: number }
  scans_by_day: { day: string; count: number }[]
  flags: { id: string; kind: string; detail: string; created_at: string }[]
  deactivate_failed: { id: string; code: string; deactivate_attempts: number; deactivate_error: string | null; cm_sale_id: string | null }[]
  stores: { id: string; name: string; active: boolean; sort: number }[]
  errors: string[]
}
interface Member { id: string; first_name: string; whatsapp: string; email: string; birthday_month: number; store: string; src: string; lucky_draw: boolean; joined: string; code_masked: string; valid_until: string; status: string }

type Tab = 'overview' | 'members' | 'stores' | 'flags'
const TABS: { key: Tab; label: string }[] = [
  { key: 'overview', label: 'Overview' }, { key: 'members', label: 'Members' }, { key: 'stores', label: 'Card points' }, { key: 'flags', label: 'Needs attention' },
]

export default function XocksCardAdminPage() {
  const [tab, setTab] = useState<Tab>('overview')
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/crm/overview', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load')
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function act(key: string, url: string, method: 'POST' | 'PATCH', body?: unknown) {
    setBusy(key)
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Failed')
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
            className={`px-4 py-2 text-sm -mb-px border-b-2 ${tab === t.key ? 'border-black font-semibold' : 'border-transparent text-gray-500'}`}>
            {t.label}{t.key === 'flags' && attention > 0 ? ` (${attention})` : ''}
          </button>
        ))}
        <button onClick={load} className="ml-auto text-xs text-gray-500 hover:text-gray-800 px-2">Refresh</button>
      </div>

      {error && <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}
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
            <Stat label="Scans, last 30 days" value={data.totals.scans_30d} />
            <Stat label="Needs attention" value={attention} />
          </div>
          <section>
            <h2 className="font-semibold mb-2">Scans per day (MYT, last 30 days)</h2>
            {data.scans_by_day.length === 0 ? <p className="text-sm text-gray-500">No scans yet.</p> : (
              <table className="text-sm"><tbody>
                {data.scans_by_day.map((d) => <tr key={d.day}><td className="pr-6 py-0.5 text-gray-600">{d.day}</td><td className="font-mono">{d.count}</td></tr>)}
              </tbody></table>
            )}
          </section>
          <a href="/api/admin/crm/members?format=csv" className="inline-block rounded-full bg-black text-white px-4 py-2 text-sm">Download members (CSV)</a>
        </div>
      )}

      {tab === 'members' && <MembersTab />}

      {tab === 'stores' && data && (
        <StoresTab stores={data.stores} busy={busy} onAdd={(name) => act('add-store', '/api/admin/crm/stores', 'POST', { name })}
          onToggle={(id, active) => act(`store-${id}`, '/api/admin/crm/stores', 'PATCH', { id, active })} />
      )}

      {tab === 'flags' && data && (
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
                    <span><span className="font-semibold">{f.kind.replace(/_/g, ' ')}</span> · {f.detail} <span className="text-gray-500">({new Date(f.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })})</span></span>
                    <button disabled={busy === f.id} onClick={() => act(f.id, `/api/admin/crm/flags/${f.id}`, 'PATCH')}
                      className="rounded-full border border-gray-400 px-3 py-1.5 text-xs disabled:opacity-50">Mark resolved</button>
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

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-2xl font-black tabular-nums">{value}</p>
    </div>
  )
}

function StoresTab({ stores, busy, onAdd, onToggle }: {
  stores: Overview['stores']; busy: string | null; onAdd: (name: string) => void; onToggle: (id: string, active: boolean) => void
}) {
  const [name, setName] = useState('')
  return (
    <div className="space-y-4 max-w-xl">
      <p className="text-sm text-gray-500">The places a customer can say they got the card. Only active ones are offered on /card. Retired ones keep their history.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onAdd(name.trim()); setName('') } }} className="flex gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="New place, e.g. Central Market"
          className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm" />
        <button disabled={busy === 'add-store'} className="rounded-full bg-black text-white px-4 text-sm disabled:opacity-50">Add</button>
      </form>
      <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
        {stores.map((s) => (
          <li key={s.id} className="flex items-center justify-between px-4 py-3 text-sm">
            <span className={s.active ? '' : 'text-gray-400 line-through'}>{s.name}</span>
            <button disabled={busy === `store-${s.id}`} onClick={() => onToggle(s.id, !s.active)} className="text-xs underline text-gray-600 disabled:opacity-50">
              {s.active ? 'Retire' : 'Restore'}
            </button>
          </li>
        ))}
        {stores.length === 0 && <li className="px-4 py-3 text-sm text-gray-500">No places yet. Add one before the card goes live, or /card cannot register anyone.</li>}
      </ul>
    </div>
  )
}

function MembersTab() {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Member[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const search = useCallback(async (term: string) => {
    try {
      const res = await fetch(`/api/admin/crm/members?q=${encodeURIComponent(term)}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load')
      setRows(json.members)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load')
    }
  }, [])

  useEffect(() => { search('') }, [search])

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); search(q.trim()) }} className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, WhatsApp or email" className="flex-1 max-w-sm rounded-lg border border-gray-300 px-3 py-2 text-sm" />
        <button className="rounded-full border border-gray-400 px-4 text-sm">Search</button>
      </form>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs text-gray-500">
            <tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">WhatsApp</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Card</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Where</th><th className="px-3 py-2">Draw</th><th className="px-3 py-2">Joined</th></tr>
          </thead>
          <tbody>
            {(rows ?? []).map((m) => (
              <tr key={m.id} className="border-t border-gray-100">
                <td className="px-3 py-2">{m.first_name}</td>
                <td className="px-3 py-2 font-mono">{m.whatsapp}</td>
                <td className="px-3 py-2">{m.email}</td>
                <td className="px-3 py-2 font-mono">{m.code_masked}</td>
                <td className="px-3 py-2">{m.status}</td>
                <td className="px-3 py-2">{m.store}</td>
                <td className="px-3 py-2">{m.lucky_draw ? 'yes' : 'no'}</td>
                <td className="px-3 py-2 text-gray-500">{new Date(m.joined).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })}</td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-gray-500">No members found.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
