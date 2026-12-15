'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { cn, formatMYDate } from '@/lib/utils'
import type { AdminLayoutView } from '@/lib/layout/view-types'
import { LayoutBuilder } from '@/components/layout/LayoutBuilder'
import { LayoutOutputs } from '@/components/layout/LayoutOutputs'
import { LayoutHistory, ChangedAfterFinalBanner } from '@/components/layout/LayoutHistory'
import { ShareLinkCard } from '@/components/layout/ShareLinkCard'
import { FinalMarkCard } from '@/components/layout/FinalMarkCard'
import { View3D } from '@/components/layout/View3D'
import { LayoutChecklist } from '@/components/layout/LayoutChecklist'

type Tab = 'plan' | 'view3d' | 'outputs' | 'checklist' | 'history'
const TABS: { key: Tab; label: string }[] = [
  { key: 'plan', label: 'Plan' },
  { key: 'view3d', label: '3D view' },
  { key: 'outputs', label: 'Fixtures & stock' },
  { key: 'checklist', label: 'Checklist' },
  { key: 'history', label: 'History' },
]

export default function EventLayoutPage() {
  const { eventId } = useParams<{ eventId: string }>()
  const [view, setView] = useState<AdminLayoutView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('plan')
  // Plan keeps its unsaved edits when another tab is open; the 3D view notes them.
  const [planDirty, setPlanDirty] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/events/${eventId}/layout`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setError(body.error ?? 'Could not load the layout'); return }
      setError(null)
      setView(body as AdminLayoutView)
    } catch {
      setError('Could not reach the server. Check the connection and reload.')
    }
  }, [eventId])

  useEffect(() => { void load() }, [load])

  if (error) {
    return (
      <div className="max-w-xl">
        <Link href={`/admin/events/${eventId}`} className="tap text-xs font-semibold text-gray-600 hover:underline"><ArrowLeft size={12} className="inline" /> Back to event</Link>
        <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>
      </div>
    )
  }
  if (!view) {
    return <div className="flex items-center gap-2 py-12 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" /> Loading layout…</div>
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href={`/admin/events/${eventId}`} className="tap text-xs font-semibold text-gray-600 hover:underline"><ArrowLeft size={12} className="inline" /> Back to event</Link>
          <h2 className="mt-1 text-lg font-bold text-gray-900">{view.event.name} · layout</h2>
          <p className="text-xs text-gray-500">
            {formatMYDate(view.event.start_date)}{view.event.end_date && view.event.end_date !== view.event.start_date ? ` – ${formatMYDate(view.event.end_date)}` : ''}
            {' · '}{view.outputs.formula.event_days} day{view.outputs.formula.event_days === 1 ? '' : 's'}
          </p>
        </div>
        <span className={cn('rounded-full px-3 py-1 text-xs font-semibold', view.status === 'final' ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-700')}>
          {view.status === 'final' ? 'Final' : 'Draft'}
        </span>
      </div>

      <FinalMarkCard view={view} eventId={eventId} planDirty={planDirty} onChanged={load} />
      <ChangedAfterFinalBanner view={view} />
      <ShareLinkCard eventId={eventId} token={view.share.token} onChanged={load} />

      <div className="flex gap-1 border-b border-gray-200 print:hidden max-lg:overflow-x-auto max-lg:scrollbar-none">
        {TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)}
            className={cn('shrink-0 whitespace-nowrap px-4 max-sm:px-3 py-2 text-sm font-semibold border-b-2 -mb-px', tab === t.key ? 'border-[#0A0A0A] text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800')}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Kept mounted (hidden on other tabs) so unsaved Plan edits survive a tab switch. */}
      <div className={tab === 'plan' ? undefined : 'hidden'}>
        <LayoutBuilder view={view} eventId={eventId} onSaved={load} onDirtyChange={setPlanDirty} />
      </div>
      {tab === 'view3d' && (
        <View3D
          content={view.layout.content}
          fixtures={view.fixtures}
          colours={view.colours}
          eventName={view.event.name}
          photos="phone-off"
          parts={view.parts}
          hookPairs={view.hook_pairs}
          note={planDirty ? '3D shows the last saved version. The Plan has unsaved changes, which are not in this picture.' : null}
        />
      )}
      {tab === 'outputs' && <LayoutOutputs view={view} />}
      {tab === 'checklist' && <LayoutChecklist view={view} eventId={eventId} onChanged={load} planDirty={planDirty} />}
      {tab === 'history' && <LayoutHistory view={view} eventId={eventId} onChanged={load} />}
    </div>
  )
}
