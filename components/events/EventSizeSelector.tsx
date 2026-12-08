'use client'

// Event size selector (admin / ops). Saves straight away; each change is logged
// on the layout's history. The backup estimate on the layout uses this size.

import { useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_SIZES, EVENT_SIZE_LABELS, type EventSize } from '@/lib/layout/event-size'

export function EventSizeSelector({ eventId, size, onChanged }: { eventId: string; size: EventSize; onChanged: (size: EventSize) => void }) {
  const [saving, setSaving] = useState(false)

  async function choose(next: EventSize) {
    if (next === size || saving) return
    setSaving(true)
    try {
      const res = await fetch(`/api/events/${eventId}/size`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size: next }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not change the event size'); return }
      onChanged(next)
      toast.success(`Event size set to ${EVENT_SIZE_LABELS[next]}. Backup stock on the layout is recalculated.`)
    } catch {
      toast.error('Could not reach the server. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex items-center gap-2 mt-3">
      <span className="text-xs font-medium text-gray-500">Event size</span>
      <div role="radiogroup" aria-label="Event size" className="inline-flex rounded-lg border border-gray-200 p-0.5">
        {EVENT_SIZES.map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={size === s}
            disabled={saving}
            onClick={() => void choose(s)}
            className={cn(
              'px-3 py-1 rounded-md text-xs font-semibold transition-colors disabled:opacity-60',
              size === s ? 'bg-[#0A0A0A] text-white' : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {EVENT_SIZE_LABELS[s]}
          </button>
        ))}
      </div>
      {saving && <Loader2 size={14} className="animate-spin text-gray-400" />}
    </div>
  )
}
