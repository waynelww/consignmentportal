'use client'

// Event Layout Builder — history: every saved version (view or restore), the
// change log (who, when, what), and the "Changed after final" list.

import { useState } from 'react'
import { toast } from 'sonner'
import { History, Eye, RotateCcw, Loader2 } from 'lucide-react'
import { cn, formatMYDate } from '@/lib/utils'
import { LayoutCanvas, canvasDataFor } from './LayoutCanvas'
import type { AdminLayoutView } from '@/lib/layout/view-types'
import type { LayoutContent } from '@/lib/layout/types'
import { buildDefs } from './defs'

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' })
}

export function ChangedAfterFinalBanner({ view }: { view: AdminLayoutView }) {
  if (view.changes_after_final.length === 0) return null
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
      <p className="text-sm font-semibold text-amber-900">Changed after final</p>
      <p className="text-[11px] text-amber-800 mb-2">These changes were made after the layout was marked final. Each one has the reason given.</p>
      <ul className="space-y-1.5 text-xs text-amber-950">
        {view.changes_after_final.map((c, i) => (
          <li key={`${c.changed_at}-${i}`} className="flex flex-wrap gap-x-2">
            <span className="font-semibold">{when(c.changed_at)}</span>
            <span>{c.description}</span>
            {c.reason && <span className="italic text-amber-800">Reason: {c.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function LayoutHistory({ view, eventId, onChanged }: { view: AdminLayoutView; eventId: string; onChanged: () => void }) {
  const [viewing, setViewing] = useState<{ version_no: number; content: LayoutContent } | null>(null)
  const [loadingVersion, setLoadingVersion] = useState<number | null>(null)
  const [restoreReason, setRestoreReason] = useState('')
  const [restoring, setRestoring] = useState(false)
  const defs = buildDefs(view.fixtures)

  async function open(n: number) {
    setLoadingVersion(n)
    try {
      const res = await fetch(`/api/events/${eventId}/layout/versions/${n}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not open that version'); return }
      setViewing({ version_no: n, content: body.version.content })
    } finally {
      setLoadingVersion(null)
    }
  }

  async function restore(n: number) {
    const finalNow = view.status === 'final'
    if (finalNow && restoreReason.trim().length < 3) {
      toast.error('This layout is Final. Say briefly why you are restoring (at least 3 letters).')
      return
    }
    if (!window.confirm(`Restore version ${n}? It becomes a new version; nothing is deleted.`)) return
    setRestoring(true)
    try {
      const res = await fetch(`/api/events/${eventId}/layout/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version_no: n, base_version: view.layout.version, reason: restoreReason.trim() || null }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error ?? 'Could not restore'); return }
      toast.success(body.changed ? `Restored version ${n} as version ${body.version}` : 'That version is already the current one')
      setViewing(null)
      setRestoreReason('')
      onChanged()
    } finally {
      setRestoring(false)
    }
  }

  const colourCategory = new Map(view.colours.map((c) => [c.id, c.category ?? 'other']))
  const viewingData = viewing ? canvasDataFor(viewing.content, defs, null, view.hook_pairs, (pid) => colourCategory.get(pid) ?? 'other') : null

  return (
    <div className="space-y-4">
      <ChangedAfterFinalBanner view={view} />

      <section className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><History size={15} /> Saved versions</h3>
        <p className="text-[11px] text-gray-500 mb-3">Every save is kept. View any version, or restore it: restoring adds a new version on top.</p>
        {view.versions.length === 0 ? (
          <p className="text-xs text-gray-400 py-4">No saved versions yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-xs text-gray-500">
                  <th className="text-left py-2 font-semibold">Version</th>
                  <th className="text-left py-2 font-semibold">Saved</th>
                  <th className="text-left py-2 font-semibold">By</th>
                  <th className="text-center py-2 font-semibold">Changes</th>
                  <th className="text-left py-2 font-semibold">Note</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {view.versions.map((v) => (
                  <tr key={v.version_no} className="border-b border-gray-50">
                    <td className="py-2 font-semibold">v{v.version_no}{v.version_no === view.layout.version && <span className="ml-1.5 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold">current</span>}</td>
                    <td className="py-2 text-xs text-gray-600">{when(v.created_at)}</td>
                    <td className="py-2 text-xs">{v.created_by_name ?? '—'}</td>
                    <td className="py-2 text-center text-xs">{v.change_count}</td>
                    <td className="py-2 text-xs">
                      {v.after_final && <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">Last-minute</span>}
                      {v.reason ?? ''}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button type="button" onClick={() => open(v.version_no)} className="inline-flex items-center gap-1 text-xs font-semibold text-gray-700 hover:underline mr-3">
                        {loadingVersion === v.version_no ? <Loader2 size={12} className="animate-spin" /> : <Eye size={12} />} View
                      </button>
                      {v.version_no !== view.layout.version && (
                        <button type="button" onClick={() => void open(v.version_no)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#B45309] hover:underline">
                          <RotateCcw size={12} /> Restore
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {viewing && viewingData && (
          <div className="mt-4 rounded-xl border border-gray-200 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <p className="text-sm font-semibold">Version {viewing.version_no} (read only)</p>
              <button type="button" onClick={() => setViewing(null)} className="text-xs text-gray-500 hover:underline">Close</button>
            </div>
            <div className="overflow-auto rounded-lg bg-gray-50 p-3">
              <LayoutCanvas grid={viewingData.grid} cell={22} items={viewingData.items} zones={viewingData.zones} ghost={null} readOnly />
            </div>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="flex-1 min-w-[200px] text-xs text-gray-600">
                {view.status === 'final' ? 'Reason for restoring (required: the layout is Final)' : 'Note (optional)'}
                <input value={restoreReason} onChange={(e) => setRestoreReason(e.target.value)} maxLength={300}
                  className="mt-1 w-full px-3 py-2 text-sm border border-gray-200 rounded-lg" />
              </label>
              <button type="button" disabled={restoring || viewing.version_no === view.layout.version} onClick={() => restore(viewing.version_no)}
                className={cn('px-4 py-2 text-xs font-semibold rounded-lg bg-[#0A0A0A] text-[#FFD700] disabled:opacity-40')}>
                Restore version {viewing.version_no}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
        <h3 className="text-sm font-semibold text-gray-900">Change log</h3>
        <p className="text-[11px] text-gray-500 mb-3">Who changed what, and when. Last-minute changes (saved while the layout was final) are marked.</p>
        {view.changes.length === 0 ? (
          <p className="text-xs text-gray-400 py-4">No changes yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100 max-h-96 overflow-y-auto">
            {view.changes.map((c, i) => (
              <li key={`${c.changed_at}-${i}`} className="py-2 text-xs flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-gray-500 whitespace-nowrap">{when(c.changed_at)}</span>
                <span className="font-medium whitespace-nowrap">{c.changed_by_name ?? 'Someone'}</span>
                <span className="flex-1 text-gray-800">{c.description}</span>
                {c.after_final && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">Last-minute{c.reason ? `: ${c.reason}` : ''}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[10px] text-gray-400">
          {view.final ? `Marked final ${when(view.final.at)}${view.final.by_name ? ` by ${view.final.by_name}` : ''} (Malaysia time).` : 'Draft: not marked final.'}
          {' '}Marking and unmarking final are listed here too.
        </p>
      </section>
    </div>
  )
}
