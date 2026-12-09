'use client'

import { useEffect, useState } from 'react'
import { api, input, btn, Banner, useAction } from './shared'

interface Rule { min: number; max: number; int: boolean; label: string }
interface Values { crm_offer_percent: number; crm_min_spend: number; crm_valid_days: number; crm_draw_winners: number; crm_draw_pairs: number }

const KEYS: { key: keyof Values; label: string }[] = [
  { key: 'crm_offer_percent', label: 'Offer percent off the whole order' },
  { key: 'crm_min_spend', label: 'Minimum spend (RM)' },
  { key: 'crm_valid_days', label: 'Valid for (days from registration)' },
  { key: 'crm_draw_winners', label: 'Lucky draw winners per month' },
  { key: 'crm_draw_pairs', label: 'Pairs of plain socks per winner' },
]

export function SettingsTab() {
  const [values, setValues] = useState<Values | null>(null)
  const [rules, setRules] = useState<Record<string, Rule> | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const { error, notice, busy, run } = useAction()

  useEffect(() => {
    api<{ values: Values; rules: Record<string, Rule> }>('/api/admin/crm/settings').then((j) => {
      setValues(j.values); setRules(j.rules)
      setForm(Object.fromEntries(KEYS.map((k) => [k.key, String(j.values[k.key])])))
    }).catch(() => undefined)
  }, [])

  async function save() {
    const ok = await run('save', () => api<{ values: Values }>('/api/admin/crm/settings', { method: 'PATCH', body: Object.fromEntries(KEYS.map((k) => [k.key, Number(form[k.key])])) }), 'Saved. Card settings apply to new vouchers only; the draw settings apply from the next draw.')
    if (ok) setValues(ok.values)
  }

  return (
    <div className="space-y-4 max-w-xl">
      <Banner error={error} notice={notice} />
      <p className="text-sm text-gray-600">New values apply to new vouchers only. Vouchers already issued keep their own offer and end date. Draw values apply to the next draw run.</p>
      {!values || !rules ? <p className="text-sm text-gray-500">Loading…</p> : (
        <div className="space-y-3">
          {KEYS.map((k) => (
            <label key={k.key} className="block text-sm">
              <span className="block mb-1">{k.label} <span className="text-xs text-gray-400">({rules[k.key].min}–{rules[k.key].max}{rules[k.key].int ? ', whole number' : ''})</span></span>
              <input type="number" step={rules[k.key].int ? 1 : 0.01} min={rules[k.key].min} max={rules[k.key].max}
                value={form[k.key] ?? ''} onChange={(e) => setForm({ ...form, [k.key]: e.target.value })} className={input} />
            </label>
          ))}
          <button onClick={save} disabled={busy === 'save'} className={btn}>{busy === 'save' ? 'Saving…' : 'Save settings'}</button>
        </div>
      )}
    </div>
  )
}
