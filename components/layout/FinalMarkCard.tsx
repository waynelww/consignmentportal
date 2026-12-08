'use client'

// Event Layout Builder — Draft / Final by hand. "Mark as final" (with a
// confirm) and "Unmark final" (reason required). Both are logged in the change
// log. From one day before the event start, a Draft layout gets a yellow
// reminder; nothing is locked automatically.

import { useState } from 'react'
import { toast } from 'sonner'
import { Lock, Unlock, AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { AdminLayoutView } from '@/lib/layout/view-types'

export function finalWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })
}

export function FinalMarkCard({ view, eventId, planDirty, onChanged }: { view: AdminLayoutView; eventId: string; planDirty: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [unmarkOpen, setUnmarkOpen] = useState(false)
  const [reason, setReason] = useState('')
  const isFinal = view.status === 'final'
  const version = view.layout.version

  async function send(final: boolean, why: string | null) {
    setBusy(true)
    try {
      const res = await fetch(`/api/events/${eventId}/layout/final`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ final, base_version: version, reason: why }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not change the final mark'); return }
      toast.success(final ? `Version ${version} marked as final` : 'Layout is a draft again')
      setUnmarkOpen(false)
      setReason('')
      onChanged()
    } catch {
      toast.error('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  function markFinal() {
    if (planDirty) { toast.error('The Plan has unsaved changes. Save or discard them first, then mark as final.'); return }
    if (!window.confirm(`Mark version ${version} as final?\n\nAfter this, every save needs a reason and is listed under "Changed after final" (also on the share link).`)) return
    void send(true, null)
  }

  return (
    <div className="space-y-2">
      {view.final_reminder && (
        <div className="flex items-start gap-2 rounded-xl border border-yellow-300 bg-yellow-50 p-3 text-xs text-yellow-900">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <p>
            {view.final_reminder === 'tomorrow'
              ? 'Event starts tomorrow — mark the layout as final when it’s agreed.'
              : 'Event has started — mark the layout as final when it’s agreed.'}
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-100 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={cn('rounded-full px-2.5 py-1 font-semibold', isFinal ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-700')}>
            {isFinal ? 'Final' : 'Draft'}
          </span>
          <span className="text-gray-600">
            {isFinal && view.final
              ? `Marked final ${finalWhen(view.final.at)}${view.final.by_name ? ` by ${view.final.by_name}` : ''}. Saves now need a reason.`
              : version === 0
                ? 'Save the layout first. Mark it as final when it is agreed.'
                : 'Saves are normal while it is a draft. Mark it as final when it is agreed.'}
          </span>
        </div>
        {isFinal ? (
          <button type="button" disabled={busy || unmarkOpen} onClick={() => setUnmarkOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40">
            <Unlock size={13} /> Unmark final
          </button>
        ) : (
          <button type="button" disabled={busy || version === 0} onClick={markFinal}
            className="flex items-center gap-1.5 rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] hover:opacity-90 disabled:opacity-40">
            <Lock size={13} /> {busy ? 'Marking…' : 'Mark as final'}
          </button>
        )}
      </div>
      {unmarkOpen && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
          <p className="text-xs font-semibold text-amber-900">Why is the layout no longer final? This goes in the history.</p>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus
            placeholder="e.g. Organiser changed the booth size"
            className="w-full px-3 py-2 text-sm border border-amber-300 rounded-lg bg-white" />
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => { setUnmarkOpen(false); setReason('') }} className="px-3 py-2 text-xs font-semibold text-gray-600">Cancel</button>
            <button type="button" disabled={busy || reason.trim().length < 3} onClick={() => send(false, reason.trim())}
              className="px-3 py-2 text-xs font-semibold rounded-lg bg-[#0A0A0A] text-[#FFD700] disabled:opacity-40">{busy ? 'Saving…' : 'Unmark final'}</button>
          </div>
        </div>
      )}
    </div>
  )
}
