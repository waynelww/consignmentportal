'use client'
import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { buildSimilarView } from '@/lib/event-history/card'

type View = ReturnType<typeof buildSimilarView>
const fmt = (n: number) => 'RM' + Math.round(n).toLocaleString('en-US')

// Admin/ops only: part-timers never see this card.
export function SimilarEventsCard({ eventId }: { eventId: string }) {
  const [view, setView] = useState<View | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [testEvent, setTestEvent] = useState(false)

  useEffect(() => {
    fetch(`/api/event-history/similar?eventId=${eventId}`)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json().catch(() => ({}))).error ?? 'Failed'))))
      .then((j: { view: View | null; test_event?: boolean }) => { setTestEvent(!!j.test_event); setView(j.view) })
      .catch((e: Error) => setError(e.message))
  }, [eventId])

  if (error) return <div className="bg-white border border-gray-200 rounded-xl p-5 text-sm text-red-600">Similar events: {error}</div>
  if (testEvent) return <div className="bg-white border border-gray-200 rounded-xl p-5 text-sm text-gray-500">Test event: not compared with past events.</div>
  if (!view) return <div className="bg-white border border-gray-200 rounded-xl p-5 text-sm text-gray-500">Checking past events…</div>
  if (view.empty) return (
    <div className="bg-white border border-gray-200 rounded-xl p-5"><h3 className="text-sm font-semibold">Similar past events</h3>
      <p className="text-sm text-gray-500 mt-1">No past events to compare with yet.</p></div>
  )

  const scope = view.tier === 'category_days' ? `${view.count} similar events (same category, ±1 day)`
    : view.tier === 'category' ? `${view.count} events in this category (not enough with the same length)`
    : `${view.count} past events (not enough in this category)`

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-gray-900">Similar past events</h3>
        <p className="text-xs text-gray-500 mt-0.5">{scope}</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
        <div>
          <p className="text-xs text-gray-500">Expected sales (25th–75th percentile)</p>
          <p className="text-lg font-bold tabular-nums">{fmt(view.range.low)} – {fmt(view.range.high)}</p>
          <p className="text-xs text-gray-500">median {fmt(view.range.mid)}</p>
        </div>
        <div className="space-y-1">
          <p><span className="font-semibold">{view.cover.reached} of {view.cover.of}</span> similar events covered their costs ({fmt(view.cover.line)})</p>
          <p><span className="font-semibold">{view.unlock.reached} of {view.unlock.of}</span> similar events unlocked bonuses ({fmt(view.unlock.line)})</p>
        </div>
      </div>

      <div className={view.crew.amber ? 'rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900 flex gap-2' : 'rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700'}>
        {view.crew.amber && <AlertTriangle size={16} className="shrink-0 mt-0.5" />}
        <span>{view.crew.text}</span>
      </div>

      <div>
        <p className="text-xs text-gray-500 mb-1">Bonus tiers</p>
        <ul className="text-sm space-y-0.5">
          {view.tiers.map((t) => (
            <li key={t.label}>{t.label} {fmt(t.amount)}: <span className="font-semibold">{t.reached} of {t.of}</span> similar events reached this</li>
          ))}
        </ul>
      </div>

      <div>
        <p className="text-xs text-gray-500 mb-1">Closest events</p>
        <ul className="text-sm divide-y divide-gray-100">
          {view.closest.map((c) => (
            <li key={c.name} className="flex justify-between py-1"><span>{c.name} <span className="text-gray-400">· {c.days}d · {c.category}</span></span><span className="tabular-nums">{fmt(c.sales)}</span></li>
          ))}
        </ul>
      </div>
    </div>
  )
}
