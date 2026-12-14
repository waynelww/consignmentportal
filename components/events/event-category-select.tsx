'use client'
import { useState } from 'react'
import { toast } from 'sonner'
import { CATEGORIES, type EventCategory } from '@/lib/event-history/rules'

// Event category for history and suggestions. Admin/ops only.
export function EventCategorySelect({ eventId, initial }: { eventId: string; initial: EventCategory }) {
  const [value, setValue] = useState<EventCategory>(initial)
  const [saving, setSaving] = useState(false)

  async function change(next: EventCategory) {
    const prev = value
    setValue(next)
    setSaving(true)
    const res = await fetch(`/api/events/${eventId}/category`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: next }),
    })
    setSaving(false)
    if (!res.ok) {
      setValue(prev)
      toast.error((await res.json().catch(() => ({}))).error ?? 'Could not save category')
    }
  }

  return (
    <label className="flex items-center gap-2 text-xs text-gray-600">
      Category
      <select value={value} disabled={saving} onChange={(e) => change(e.target.value as EventCategory)}
        className="border border-gray-200 rounded-lg px-2 py-1 text-sm bg-white capitalize">
        {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  )
}
