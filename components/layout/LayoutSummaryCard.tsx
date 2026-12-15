'use client'

// The "Layout" section on the event page: status at a glance, and the way
// into the layout builder. The builder itself lives on its own page.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { LayoutGrid } from 'lucide-react'
import { cn } from '@/lib/utils'

interface Summary {
  status: 'draft' | 'final'
  final: { at: string; by_name: string | null } | null
  final_reminder: 'tomorrow' | 'started' | null
  layout: { version: number; updated_at: string | null }
  changes_after_final: unknown[]
  outputs: { totals: { total: number }; fixtures: { used: number }[] }
  checklist?: {
    stages: { stage: string; label: string; done: number; total: number }[]
    losses: { outstanding_lines: number; outstanding_qty: number }
  }
  photo_counts?: { out: number; back: number }
}

export function LayoutSummaryCard({ eventId }: { eventId: string }) {
  const [s, setS] = useState<Summary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    fetch(`/api/events/${eventId}/layout`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('load'))))
      .then((body) => { if (alive) setS(body as Summary) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [eventId])

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><LayoutGrid size={15} /> Layout</h3>
          <p className="text-[11px] text-gray-500">Plan the booth before the event. Shows the fixtures and stock to bring.</p>
        </div>
        <Link href={`/admin/events/${eventId}/layout`} className="rounded-lg bg-[#0A0A0A] px-3 py-2 text-xs font-semibold text-[#FFD700] hover:opacity-90">Open layout builder</Link>
      </div>
      {failed && <p className="mt-2 text-xs text-red-600">Could not load the layout summary.</p>}
      {s && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className={cn('rounded-full px-2.5 py-1 font-semibold', s.status === 'final' ? 'bg-[#0A0A0A] text-[#FFD700]' : 'bg-gray-100 text-gray-700')}>
            {s.status === 'final' ? 'Final' : 'Draft'}
          </span>
          {s.final && (
            <span className="text-gray-500">marked {new Date(s.final.at).toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric' })}{s.final.by_name ? ` by ${s.final.by_name}` : ''} ·</span>
          )}
          <span className="text-gray-500">version {s.layout.version} · {s.outputs.fixtures.reduce((n, f) => n + f.used, 0)} fixtures placed · {s.outputs.totals.total} pairs to bring</span>
          {s.changes_after_final.length > 0 && (
            <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">{s.changes_after_final.length} changed after final</span>
          )}
          {s.final_reminder && (
            <span className="w-full rounded bg-yellow-50 border border-yellow-300 px-2 py-1 text-yellow-900">
              {s.final_reminder === 'tomorrow' ? 'Event starts tomorrow — mark the layout as final when it\u2019s agreed.' : 'Event has started — mark the layout as final when it\u2019s agreed.'}
            </span>
          )}
        </div>
      )}
      {s?.checklist && (
        <div className="mt-3 border-t border-gray-100 pt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Packing checklist</p>
          <div className="mt-1.5 flex flex-wrap gap-2 text-xs">
            {s.checklist.stages.map((st) => (
              <span key={st.stage} className={cn('rounded-full px-2.5 py-1 font-medium', st.total > 0 && st.done === st.total ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700')}>
                {st.label} <strong className="tabular-nums">{st.done}/{st.total}</strong>
              </span>
            ))}
            {s.checklist.losses.outstanding_lines > 0 && (
              <span className="rounded-full bg-amber-100 px-2.5 py-1 font-semibold text-amber-900">
                Confirm losses: {s.checklist.losses.outstanding_lines} line{s.checklist.losses.outstanding_lines === 1 ? '' : 's'}, {s.checklist.losses.outstanding_qty} outstanding
              </span>
            )}
          </div>
          {s.photo_counts && (
            <p className="mt-1.5 text-xs font-semibold tabular-nums text-gray-700" data-testid="photo-count-line">
              Photos: {s.photo_counts.out} out · {s.photo_counts.back} back
            </p>
          )}
        </div>
      )}
    </div>
  )
}
