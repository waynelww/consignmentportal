'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

export function HistoryEditForm({ id, source, field, initial }: { id: string; source: 'sheet' | 'xcms'; field: string; initial: string }) {
  const router = useRouter()
  const [value, setValue] = useState(initial)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const numeric = !['category', 'notes'].includes(field)

  async function save() {
    setSaving(true)
    const res = await fetch(`/api/event-history/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field, value: numeric ? Number(value) : value, reason }),
    })
    setSaving(false)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(j.error ?? 'Could not save')
    toast.success('Saved and logged')
    setReason('')
    router.refresh()
  }

  return (
    <div className="flex flex-wrap items-end gap-2 text-sm">
      <label className="flex flex-col gap-1 text-xs text-gray-500 capitalize">{field.replace('_', ' ')}
        <input value={value} onChange={(e) => setValue(e.target.value)} disabled={source !== 'sheet' && numeric}
          className="border border-gray-200 rounded-lg px-2 py-1 text-sm text-gray-900 w-44" />
      </label>
      <label className="flex flex-col gap-1 text-xs text-gray-500">Reason
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this changed"
          className="border border-gray-200 rounded-lg px-2 py-1 text-sm text-gray-900 w-64" />
      </label>
      <button onClick={save} disabled={saving || reason.trim().length < 3}
        className="bg-[#0A0A0A] text-white rounded-lg px-3 py-1.5 text-sm disabled:opacity-40">Save</button>
    </div>
  )
}
