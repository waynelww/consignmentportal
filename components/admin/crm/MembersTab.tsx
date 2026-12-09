'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, useAction, input, btn, btnLine, Banner, fmtDate, fmtDay } from './shared'

interface Member {
  id: string; first_name: string; whatsapp: string; email: string; birthday_month: number | string; store: string; src: string
  lucky_draw: boolean; joined: string; anonymised: boolean; code_masked: string; valid_until: string; status: string
}
interface Detail {
  member: { id: string; first_name: string; whatsapp: string | null; email: string | null; birthday_month: number | null; source_store_id: string | null; store: string; signup_src: string | null; lucky_draw_opt_in: boolean; created_at: string; anonymised_at: string | null; privacy_notice_version: string; privacy_consented_at: string }
  voucher: { code: string; code_masked: string; percent: number; min_spend: number; valid_until: string; redeemed_at: string | null; redeemed_channel: string | null; redeemed_order_number: string | null; cm_total: number | null; shopify_status: string; expired_at: string | null } | null
  consents: { kind: string; granted: boolean; notice_version: string; lang: string | null; recorded_at: string }[]
  draws: { id: string; position: number; gift_handed_at: string | null; contacted_at: string | null; crm_draws: { draw_month: string; attempt: number; superseded_at: string | null } | null }[]
}
interface Store { id: string; name: string }

export function MembersTab({ stores }: { stores: Store[] }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Member[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const { error, notice, run, setError } = useAction()

  const search = useCallback(async (term: string) => {
    try {
      const json = await api<{ members: Member[] }>(`/api/admin/crm/members?q=${encodeURIComponent(term)}`)
      setRows(json.members)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load') }
  }, [setError])

  useEffect(() => { search('') }, [search])

  return (
    <div className="space-y-4">
      <Banner error={error} notice={notice} />
      <div className="flex gap-2 flex-wrap items-center">
        <form onSubmit={(e) => { e.preventDefault(); search(q.trim()) }} className="flex gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, WhatsApp or email" className={`${input} max-w-sm`} />
          <button className={btnLine}>Search</button>
        </form>
        <a href="/api/admin/crm/members?format=csv" className={btnLine}>Download CSV</a>
      </div>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs text-gray-500">
            <tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">WhatsApp</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Card</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Where</th><th className="px-3 py-2">Draw</th><th className="px-3 py-2">Joined</th></tr>
          </thead>
          <tbody>
            {(rows ?? []).map((m) => (
              <tr key={m.id} onClick={() => setOpenId(m.id)} className="border-t border-gray-100 cursor-pointer hover:bg-gray-50">
                <td className="px-3 py-2">{m.first_name}{m.anonymised && <span className="ml-2 text-xs text-gray-400">anonymised</span>}</td>
                <td className="px-3 py-2 font-mono">{m.whatsapp || '—'}</td>
                <td className="px-3 py-2">{m.email || '—'}</td>
                <td className="px-3 py-2 font-mono">{m.code_masked || '—'}</td>
                <td className="px-3 py-2">{m.status}</td>
                <td className="px-3 py-2">{m.store}</td>
                <td className="px-3 py-2">{m.lucky_draw ? 'yes' : 'no'}</td>
                <td className="px-3 py-2 text-gray-500">{fmtDay(m.joined)}</td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-gray-500">No members found.</td></tr>}
          </tbody>
        </table>
      </div>
      {openId && (
        <MemberDetail id={openId} stores={stores} onClose={() => setOpenId(null)}
          onChanged={() => { search(q.trim()) }}
          onAnonymise={async () => {
            if (!window.confirm('Anonymise this member? Their name, WhatsApp, email and birthday are removed for good. Their card and counts stay. They leave future draws. This cannot be undone.')) return
            const ok = await run('anon', () => api(`/api/admin/crm/members/${openId}/anonymise`, { method: 'POST' }), 'Member anonymised.')
            if (ok !== undefined) { setOpenId(null); search(q.trim()) }
          }}
          run={run} />
      )}
    </div>
  )
}

function MemberDetail({ id, stores, onClose, onChanged, onAnonymise, run }: {
  id: string; stores: Store[]; onClose: () => void; onChanged: () => void; onAnonymise: () => void
  run: ReturnType<typeof useAction>['run']
}) {
  const [d, setD] = useState<Detail | null>(null)
  const [edit, setEdit] = useState(false)
  const [form, setForm] = useState({ first_name: '', whatsapp: '', email: '', birthday_month: '', store_id: '' })
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const json = await api<Detail>(`/api/admin/crm/members/${id}`)
      setD(json)
      setForm({
        first_name: json.member.first_name, whatsapp: json.member.whatsapp ?? '', email: json.member.email ?? '',
        birthday_month: json.member.birthday_month ? String(json.member.birthday_month) : '', store_id: json.member.source_store_id ?? '',
      })
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not load') }
  }, [id])
  useEffect(() => { load() }, [load])

  async function save() {
    const body = {
      first_name: form.first_name, whatsapp: form.whatsapp, email: form.email,
      birthday_month: form.birthday_month ? Number(form.birthday_month) : null,
      store_id: form.store_id || null,
    }
    const ok = await run('save', () => api(`/api/admin/crm/members/${id}`, { method: 'PATCH', body }), 'Saved.')
    if (ok !== undefined) { setEdit(false); await load(); onChanged() }
  }

  const anon = Boolean(d?.member.anonymised_at)
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex justify-end" onClick={onClose}>
      <div className="w-full max-w-lg h-full overflow-y-auto bg-white p-6 space-y-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-start">
          <h2 className="text-lg font-bold">Member</h2>
          <button onClick={onClose} className="text-sm text-gray-500">Close</button>
        </div>
        {err && <p className="text-sm text-red-700">{err}</p>}
        {!d ? <p className="text-sm text-gray-500">Loading…</p> : (
          <>
            {anon && <p className="rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-700">Anonymised on {fmtDate(d.member.anonymised_at)}. Personal details are removed.</p>}
            {!edit ? (
              <dl className="grid grid-cols-3 gap-y-2 text-sm">
                <dt className="text-gray-500">Name</dt><dd className="col-span-2">{d.member.first_name}</dd>
                <dt className="text-gray-500">WhatsApp</dt><dd className="col-span-2 font-mono">{d.member.whatsapp ?? '—'}</dd>
                <dt className="text-gray-500">Email</dt><dd className="col-span-2">{d.member.email ?? '—'}</dd>
                <dt className="text-gray-500">Birthday month</dt><dd className="col-span-2">{d.member.birthday_month ?? '—'}</dd>
                <dt className="text-gray-500">Picked up at</dt><dd className="col-span-2">{d.member.store || '—'}</dd>
                <dt className="text-gray-500">Lucky draw</dt><dd className="col-span-2">{d.member.lucky_draw_opt_in ? 'Opted in' : 'Not opted in'}</dd>
                <dt className="text-gray-500">Joined</dt><dd className="col-span-2">{fmtDate(d.member.created_at)}</dd>
                <dt className="text-gray-500">Privacy notice</dt><dd className="col-span-2">{d.member.privacy_notice_version} · {fmtDate(d.member.privacy_consented_at)}</dd>
              </dl>
            ) : (
              <div className="space-y-3 text-sm">
                <label className="block">First name<input className={input} value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></label>
                <label className="block">WhatsApp<input className={input} value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} /></label>
                <label className="block">Email<input className={input} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
                <label className="block">Birthday month
                  <select className={input} value={form.birthday_month} onChange={(e) => setForm({ ...form, birthday_month: e.target.value })}>
                    <option value="">—</option>{Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
                  </select></label>
                <label className="block">Picked up at
                  <select className={input} value={form.store_id} onChange={(e) => setForm({ ...form, store_id: e.target.value })}>
                    <option value="">—</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select></label>
                <div className="flex gap-2">
                  <button onClick={save} className={btn}>Save</button>
                  <button onClick={() => setEdit(false)} className={btnLine}>Cancel</button>
                </div>
              </div>
            )}

            {!anon && !edit && <button onClick={() => setEdit(true)} className={btnLine}>Edit details</button>}

            <section>
              <h3 className="font-semibold text-sm mb-1">Card</h3>
              {d.voucher ? (
                <p className="text-sm"><span className="font-mono">{d.voucher.code}</span> · {d.voucher.percent}% · min {rm(d.voucher.min_spend)} · valid until {fmtDay(d.voucher.valid_until)}
                  <span className="block text-gray-600">
                    {d.voucher.redeemed_at ? `Used ${d.voucher.redeemed_channel === 'cm' ? 'at Central Market' : d.voucher.redeemed_channel === 'online' ? `online${d.voucher.redeemed_order_number ? ` (order ${d.voucher.redeemed_order_number})` : ''}` : `(${d.voucher.redeemed_channel})`} on ${fmtDate(d.voucher.redeemed_at)}`
                      : d.voucher.expired_at ? `Expired ${fmtDay(d.voucher.expired_at)}` : `Shopify: ${d.voucher.shopify_status}`}
                  </span></p>
              ) : <p className="text-sm text-gray-500">No card.</p>}
            </section>

            <section>
              <h3 className="font-semibold text-sm mb-1">Consents</h3>
              <ul className="text-sm space-y-0.5">
                {d.consents.map((c, i) => <li key={i}>{c.kind === 'privacy' ? 'Privacy notice' : 'Lucky draw'}: {c.granted ? 'given' : 'not given'} · {c.notice_version} · {fmtDate(c.recorded_at)}</li>)}
              </ul>
            </section>

            <section>
              <h3 className="font-semibold text-sm mb-1">Draw wins</h3>
              {d.draws.length === 0 ? <p className="text-sm text-gray-500">None.</p> : (
                <ul className="text-sm space-y-0.5">
                  {d.draws.map((w) => <li key={w.id}>{w.crm_draws?.draw_month} · attempt {w.crm_draws?.attempt}{w.crm_draws?.superseded_at ? ' (superseded)' : ''} · {w.gift_handed_at ? 'gift handed over' : 'gift not yet handed over'}</li>)}
                </ul>
              )}
            </section>

            {!anon && (
              <section className="border-t border-gray-200 pt-4">
                <button onClick={onAnonymise} className="rounded-full border border-red-400 text-red-700 px-4 py-2 text-sm">Anonymise member</button>
                <p className="text-xs text-gray-500 mt-2">Removes name, WhatsApp, email and birthday. Keeps counts and voucher state. Leaves future draws.</p>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function rm(n: number) { return `RM${Number(n).toFixed(2)}` }
