'use client'

// Test event controls on the event page. The switch is for admins and ops managers.
// Reset test data is for super admins only. The server checks both again.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

export function TestEventControls({ eventId, eventName, isTest, onChanged }: {
  eventId: string
  eventName: string
  isTest: boolean
  onChanged: () => void
}) {
  const [isSuper, setIsSuper] = useState(false)
  const [busy, setBusy] = useState(false)
  // Set when the server says a real event with sales needs a typed reason.
  const [soldCount, setSoldCount] = useState<number | null>(null)
  const [reason, setReason] = useState('')

  useEffect(() => {
    let alive = true
    const supabase = createClient()
    supabase.auth.getUser().then(async (res: { data: { user: { id: string } | null } }) => {
      const user = res.data.user
      if (!user) { if (alive) setIsSuper(false); return }
      const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single() as { data: { role?: string } | null }
      if (alive) setIsSuper(profile?.role === 'super_admin')
    }).catch(() => { if (alive) setIsSuper(false) })
    return () => { alive = false }
  }, [])

  async function switchTo(next: boolean) {
    const question = next
      ? `Make "${eventName}" a test event?\n\nIts sales, stock and figures leave history, reports, totals and Shopify. Its own till and stock still work.`
      : `Make "${eventName}" a real event?\n\nIts sales and figures count in history, reports and totals again.`
    if (!window.confirm(question)) return
    setBusy(true)
    try {
      const res = await fetch(`/api/events/${eventId}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_test: next, reason: reason.trim() || null }),
      })
      const body = await res.json().catch(() => ({}))
      if (res.status === 400 && body.code === 'REASON_REQUIRED') {
        setSoldCount(Number(body.sold_count ?? 0))
        toast.error(body.error ?? 'Type a reason first')
        return
      }
      if (!res.ok) { toast.error(body.error ?? 'Could not change the event'); return }
      toast.success(next ? 'Now a test event' : 'Now a real event')
      setSoldCount(null)
      setReason('')
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  async function resetTestData() {
    const question = `Reset test data for "${eventName}"?\n\nThis deletes its sales, sale items, sale audit rows, part-timer sign-ins, write-offs, pack checklist entries and its own stock. Real events and Office stock are not touched. This cannot be undone.`
    if (!window.confirm(question)) return
    setBusy(true)
    try {
      const res = await fetch(`/api/events/${eventId}/reset-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESET TEST DATA' }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Reset failed'); return }
      toast.success('Test data reset')
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">Test event</h3>
          <p className="text-xs text-gray-500">
            {isTest
              ? 'On. Works like a real event but never counts in history, reports, totals, layout colours or Shopify.'
              : 'Off. This is a real event.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isTest}
          aria-label="Test event"
          disabled={busy}
          onClick={() => switchTo(!isTest)}
          className="shrink-0 inline-flex items-center justify-center rounded-full disabled:opacity-50 max-lg:min-h-10 max-lg:min-w-12"
        >
          <span className={cn(
            'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors',
            isTest ? 'bg-red-600' : 'bg-gray-300'
          )}>
            <span className={cn('inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform', isTest ? 'translate-x-5' : 'translate-x-0.5')} />
          </span>
        </button>
      </div>

      {!isTest && soldCount !== null && (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs text-amber-900">
            This event has {soldCount} sale{soldCount === 1 ? '' : 's'}. They will stop counting. Type why it is becoming a test event, then turn the switch on again.
          </p>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason (at least 3 letters)"
            className="w-full px-3 py-2 text-sm border border-amber-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#FFD700]"
          />
        </div>
      )}

      {isTest && isSuper && (
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 border-t border-gray-100 pt-3">
          <p className="text-xs text-gray-500">Super admin: removes this test event&apos;s sales, sign-ins, write-offs, checklist entries and its own stock. Nothing else is touched.</p>
          <button
            type="button"
            disabled={busy}
            onClick={resetTestData}
            className="shrink-0 px-3 py-2 border border-red-200 text-red-700 rounded-lg text-sm font-medium hover:bg-red-50 disabled:opacity-50"
          >
            Reset test data
          </button>
        </div>
      )}
    </div>
  )
}
