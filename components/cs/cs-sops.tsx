'use client'

// /admin/cs/sops — the SOPs the AI drafts from (one per topic). Saves are logged in cs_events.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtDayTime } from '@/lib/orders/time'
import type { CsSop } from '@/lib/cs/types'
import { api, btnDark, btnLight, input } from './shared'

export function CsSopsPage() {
  const [sops, setSops] = useState<CsSop[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [form, setForm] = useState<{ title: string; when_to_use: string; steps: string; promises: string; needs_person: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const r = await api<{ sops: CsSop[] }>('/api/cs/sops')
    if (!r.ok) { setError(r.data.error ?? 'Could not load'); return }
    setError(null); setSops(r.data.sops)
  }, [])
  useEffect(() => { void load() }, [load])

  const edit = (s: CsSop) => {
    setOpen(s.key)
    setForm({ title: s.title, when_to_use: s.when_to_use, steps: s.steps, promises: s.allowed_promises.join('\n'), needs_person: s.needs_person })
  }
  const save = async () => {
    if (!open || !form) return
    setBusy(true)
    const r = await api<{ ok: boolean; message?: string }>('/api/cs/sops', { method: 'POST', body: JSON.stringify({
      key: open, title: form.title, when_to_use: form.when_to_use, steps: form.steps, needs_person: form.needs_person,
      allowed_promises: form.promises.split('\n').map((x) => x.trim()).filter(Boolean),
    }) })
    setBusy(false)
    if (!r.ok) { toast.error(r.data.error ?? 'Not saved'); return }
    toast.success(r.data.message ?? 'SOP saved')
    setOpen(null); setForm(null); await load()
  }

  return (
    <div className="p-3 sm:p-4 lg:p-6 max-w-4xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/admin/cs" className={btnLight} data-testid="cs-back"><ArrowLeft className="h-4 w-4" /> Inbox</Link>
        <h1 className="text-lg font-bold">SOPs</h1>
      </div>
      <p className="text-sm text-gray-600">The AI writes ONLY from these steps and promises. A promise not listed here is blocked by the checker. Per-topic stats and Auto are in <Link className="inline-flex min-h-10 items-center font-medium underline" href="/admin/cs/settings">Settings</Link>.</p>
      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button className="underline min-h-10" onClick={load}>Try again</button></div>}
      {!sops && !error && <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>}
      <ul className="space-y-2">
        {sops?.map((s) => (
          <li key={s.key} className="rounded-xl border bg-white p-3" data-testid={`cs-sop-${s.key}`}>
            {open === s.key && form ? (
              <div className="space-y-2">
                <label className="block text-sm">Title<input data-testid="cs-sop-title" className={cn(input, 'mt-1')} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
                <label className="block text-sm">When to use<textarea className={cn(input, 'mt-1 min-h-16')} value={form.when_to_use} onChange={(e) => setForm({ ...form, when_to_use: e.target.value })} /></label>
                <label className="block text-sm">Steps<textarea data-testid="cs-sop-steps" className={cn(input, 'mt-1 min-h-40')} value={form.steps} onChange={(e) => setForm({ ...form, steps: e.target.value })} /></label>
                <label className="block text-sm">Allowed promises (one per line)<textarea className={cn(input, 'mt-1 min-h-24')} value={form.promises} onChange={(e) => setForm({ ...form, promises: e.target.value })} /></label>
                <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={form.needs_person} onChange={(e) => setForm({ ...form, needs_person: e.target.checked })} /> Always needs a person (AI writes a holding reply only)</label>
                <div className="flex flex-wrap gap-2">
                  <button data-testid="cs-sop-save" className={btnDark} disabled={busy} onClick={save}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Save</button>
                  <button data-testid="cs-sop-cancel" className={btnLight} onClick={() => { setOpen(null); setForm(null) }}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{s.title} {s.needs_person && <span className="text-xs font-normal text-gray-500">(needs a person)</span>} {s.auto_send && <span className="text-xs font-semibold text-blue-700">Auto</span>}</p>
                  <p className="text-sm text-gray-600 break-words">{s.when_to_use}</p>
                  <p className="text-xs text-gray-400">Updated {fmtDayTime(s.updated_at)}</p>
                </div>
                <button data-testid={`cs-sop-edit-${s.key}`} className={btnLight} onClick={() => edit(s)}>Edit</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
