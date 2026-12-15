'use client'

// End-of-day summaries on the admin event page. Two texts for one day, each
// with Copy and Open WhatsApp: the Crew summary (safe for the group) and the
// Management summary (for Wayne). Nothing is sent by the app: no WhatsApp API yet.
// Admin/ops only; the part-timer screens never show this.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { BellRing, Megaphone } from 'lucide-react'
import { CopySendButtons } from '@/components/events/copy-send-buttons'
import { buildCrewSummary, buildManagementSummary, type DaySummaryInput, type ManagementExtras } from '@/lib/events/day-summary'

type SimilarView = { empty?: boolean; count?: number; range?: { low: number; high: number; mid: number } }
interface DayPayload {
  input: DaySummaryInput
  extra: Omit<ManagementExtras, 'similar' | 'similarNote'>
  has_target: boolean
  event_days: string[]
}

const MYT = { timeZone: 'Asia/Kuala_Lumpur' } as const
const todayMYT = () => new Intl.DateTimeFormat('en-CA', MYT).format(new Date())
const hourMYT = () => Number(new Intl.DateTimeFormat('en-GB', { ...MYT, hour: '2-digit', hour12: false }).format(new Date()).slice(0, 2))
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

export interface EndOfDaySummaryProps {
  eventId: string
  startDate: string
  endDate: string | null
  isActive: boolean
  isTest: boolean
}

export function EndOfDaySummary({ eventId, startDate, endDate, isActive, isTest }: EndOfDaySummaryProps) {
  const lastDay = endDate && endDate > startDate ? endDate : startDate
  const today = todayMYT()
  const inEventNow = today >= startDate && today <= lastDay
  const [day, setDay] = useState<string>(() => (inEventNow ? today : today < startDate ? startDate : lastDay))
  const [data, setData] = useState<DayPayload | null>(null)
  const [similar, setSimilar] = useState<SimilarView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => ({ hour: hourMYT(), today: todayMYT() }))

  // 9 pm MYT reminder on event days. Re-check each minute.
  useEffect(() => {
    const t = setInterval(() => setNow({ hour: hourMYT(), today: todayMYT() }), 60_000)
    return () => clearInterval(t)
  }, [])
  const reminder = isActive && now.today >= startDate && now.today <= lastDay && now.hour >= 21

  const days = useMemo(() => {
    const out: string[] = []
    for (let t = Date.parse(`${startDate}T00:00:00Z`); t <= Date.parse(`${lastDay}T00:00:00Z`) && out.length < 31; t += 86400000) {
      out.push(new Date(t).toISOString().slice(0, 10))
    }
    return out
  }, [startDate, lastDay])

  const load = useCallback(async (d: string) => {
    setError(null)
    const res = await fetch(`/api/events/${eventId}/day-summary?day=${d}`)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { setData(null); setError(body.error || `Could not load (${res.status})`); return }
    setData(body as DayPayload)
  }, [eventId])

  useEffect(() => { load(day) }, [load, day])

  // Similar past events: not for a test event (its own rule, see lib/event-history).
  useEffect(() => {
    if (isTest) return
    fetch(`/api/event-history/similar?eventId=${eventId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { view?: SimilarView | null } | null) => setSimilar(j?.view ?? null))
      .catch(() => setSimilar(null))
  }, [eventId, isTest])

  const crew = useMemo(() => (data ? buildCrewSummary(data.input) : ''), [data])
  const mgmt = useMemo(() => {
    if (!data) return ''
    const sim = similar && !similar.empty && similar.range
      ? { count: similar.count ?? 0, low: similar.range.low, high: similar.range.high, median: similar.range.mid }
      : null
    return buildManagementSummary(data.input, {
      ...data.extra,
      similar: sim,
      similarNote: isTest ? 'Test event: not compared with past events' : null,
    })
  }, [data, similar, isTest])

  return (
    <div id="end-of-day-summary" className="bg-white rounded-xl shadow-sm border border-gray-100 p-5 space-y-4 scroll-mt-4">
      {reminder && (
        <a href="#end-of-day-summary" className="flex items-center gap-2 rounded-lg bg-[#FFD700] px-4 py-3 text-sm font-semibold text-gray-900">
          <BellRing className="w-4 h-4 shrink-0" /> 9 pm — Send today&apos;s summary (reminder only; copy it into WhatsApp yourself)
        </a>
      )}

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2"><Megaphone className="w-4 h-4 text-[#B8860B]" /> End-of-day summary</h3>
          <p className="text-xs text-gray-500 mt-0.5">Copy or open WhatsApp for the chosen day. Nothing is sent automatically.</p>
        </div>
        <label className="text-xs text-gray-500 flex items-center gap-2">
          Day
          <select value={day} onChange={(e) => setDay(e.target.value)}
            className="rounded-lg border border-gray-200 px-2 py-1.5 text-sm text-gray-900 bg-white">
            {days.map((d) => (
              <option key={d} value={d}>{fmtDay(d)}{d === todayMYT() ? ' (today)' : ''}</option>
            ))}
          </select>
        </label>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {!data && !error && <p className="text-sm text-gray-400">Loading the day…</p>}

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="rounded-xl border border-gray-200 p-4 space-y-3">
            <div>
              <h4 className="text-sm font-semibold text-gray-900">Crew summary</h4>
              <p className="text-xs text-gray-500">Safe for the crew group: sales and tiers only. No profit, costs or MVP.</p>
            </div>
            <CopySendButtons text={crew} label="Crew summary" />
            <textarea readOnly value={crew} aria-label="Crew summary text"
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs leading-relaxed min-h-[220px]" />
          </section>

          <section className="rounded-xl border border-gray-200 p-4 space-y-3">
            <div>
              <h4 className="text-sm font-semibold text-gray-900">Management summary</h4>
              <p className="text-xs text-gray-500">For Wayne only. Keep it out of the crew group.</p>
            </div>
            <CopySendButtons text={mgmt} label="Management summary" />
            <textarea readOnly value={mgmt} aria-label="Management summary text"
              className="w-full rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs leading-relaxed min-h-[220px]" />
          </section>
        </div>
      )}
      {data && !data.has_target && (
        <p className="text-xs text-orange-700">No targets saved for this event: bonuses and costs are off, so the summaries show sales only.</p>
      )}
    </div>
  )
}
