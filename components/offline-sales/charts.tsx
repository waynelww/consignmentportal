'use client'

// Offline sales charts: plain HTML bars, made for a 390 px phone. Every bar is a button; its value
// shows in a line of text, never in the bar's colour alone.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import type { Bucket } from '@/lib/offline-sales/summary'
import type { PlaceGroup } from '@/lib/offline-sales/facts'

// Three series, fixed order (blue, orange, aqua): checked for colour-blind separation.
export const GROUPS: { key: PlaceGroup; label: string; colour: string }[] = [
  { key: 'counter', label: 'Counters', colour: '#257de0' },
  { key: 'event', label: 'Events', colour: '#f47230' },
  { key: 'store', label: 'Stores', colour: '#00b894' },
]
export const groupColour = (g: PlaceGroup) => GROUPS.find((x) => x.key === g)!.colour

/** RM with no sen: "RM1,234". Lists and totals use rm2 for the exact figure. */
export const rm0 = (n: number) => `RM${Math.round(n).toLocaleString('en-MY')}`
export const rm2 = (n: number) => `RM${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const D = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o })
export const dayShort = (day: string) => D(day, { day: 'numeric', month: 'short' })
export const dayLong = (day: string) => D(day, { weekday: 'short', day: 'numeric', month: 'short' })
export const rangeLabel = (a: string, b: string) => (a === b ? dayLong(a) : `${dayShort(a)} to ${dayShort(b)}`)
export const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`

/** A round axis top: 1, 2, 2.5 or 5 times a power of ten. */
function niceTop(max: number): number {
  if (max <= 0) return 100
  const p = 10 ** Math.floor(Math.log10(max))
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((v) => v >= max) ?? max
}

function Frame({ top, children, label }: { top: number; children: React.ReactNode; label: string }) {
  return (
    <div className="relative h-44 pl-10" role="group" aria-label={label}>
      {[1, 0.5, 0].map((f) => (
        <div key={f} className="absolute left-0 right-0 flex items-center" style={{ bottom: `${f * 100}%`, transform: 'translateY(50%)' }}>
          <span className="w-9 pr-1.5 text-right text-[10px] text-gray-500 tabular-nums">{Math.round(top * f).toLocaleString('en-MY')}</span>
          <span className="flex-1 h-px bg-gray-200" />
        </div>
      ))}
      <div className="relative h-full flex items-end">{children}</div>
    </div>
  )
}

/** Sales over time, stacked by group. Tap a bar to read it; "Open" shows only that day. */
export function TimeChart({ data, bucket, onOpen }: { data: Bucket[]; bucket: 'day' | 'week' | 'month'; onOpen: (from: string, to: string) => void }) {
  const [picked, setPicked] = useState<number | null>(null)
  const totals = data.map((b) => b.counter + b.event + b.store)
  const top = niceTop(Math.max(0, ...totals))
  const groups = GROUPS.filter((g) => data.some((b) => b[g.key] > 0))
  const p = picked != null && picked < data.length ? picked : null
  const every = Math.max(1, Math.ceil(data.length / 6))
  const best = totals.indexOf(Math.max(...totals))
  return (
    <div>
      <div className="min-h-10 mb-3 flex items-center justify-between gap-2 text-sm" aria-live="polite">
        {p == null ? (
          <span className="text-gray-600">{totals[best] > 0 ? <>Best {bucket}: <b className="text-gray-900">{rangeLabel(data[best].from, data[best].to)}</b>, {rm0(totals[best])}</> : 'No sales in these dates'}</span>
        ) : (
          <>
            <span className="text-gray-700"><b className="text-gray-900">{rangeLabel(data[p].from, data[p].to)}</b> {rm0(totals[p])}</span>
            <button type="button" onClick={() => onOpen(data[p].from, data[p].to)} className="shrink-0 rounded-lg bg-[#0A0A0A] px-3 text-xs font-medium text-white">Open this {bucket}</button>
          </>
        )}
      </div>
      <Frame top={top} label="Sales over time">
        {data.map((b, i) => (
          <button key={b.from} type="button" aria-label={`${rangeLabel(b.from, b.to)}: ${rm0(totals[i])}`} aria-pressed={p === i}
            onClick={() => setPicked(p === i ? null : i)}
            className="touch-exempt group relative flex h-full min-w-0 flex-1 items-end justify-center px-px">
            <span className={cn('flex w-full max-w-6 flex-col-reverse gap-0.5 transition-opacity', p != null && p !== i && 'opacity-40')} style={{ height: `${(totals[i] / top) * 100}%` }}>
              {GROUPS.filter((g) => b[g.key] > 0).map((g, k, list) => (
                <span key={g.key} className={cn('block w-full', k === list.length - 1 && 'rounded-t-[4px]')} style={{ background: g.colour, flexGrow: b[g.key], flexBasis: 0, minHeight: 1 }} />
              ))}
            </span>
          </button>
        ))}
      </Frame>
      <div className="mt-1.5 flex pl-10 text-[10px] text-gray-500">
        {data.map((b, i) => (
          <span key={b.from} className="relative h-4 min-w-0 flex-1">
            {i % every === 0 && <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{bucket === 'month' ? D(b.from, { month: 'short' }) : dayShort(b.from)}</span>}
          </span>
        ))}
      </div>
      {groups.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600">
          {groups.map((g) => <span key={g.key} className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: g.colour }} />{g.label}</span>)}
        </div>
      )}
    </div>
  )
}

/** Sales by hour of the day (Malaysia time). */
export function HourChart({ hours }: { hours: { hour: number; rm: number; sales: number }[] }) {
  const [picked, setPicked] = useState<number | null>(null)
  if (!hours.length) return <p className="py-4 text-sm text-gray-500">No sales with a time in these dates.</p>
  const lo = Math.min(10, hours[0].hour), hi = Math.max(21, hours[hours.length - 1].hour)
  const by = new Map(hours.map((h) => [h.hour, h]))
  const all = Array.from({ length: hi - lo + 1 }, (_, i) => by.get(lo + i) ?? { hour: lo + i, rm: 0, sales: 0 })
  const top = niceTop(Math.max(...all.map((h) => h.rm)))
  const best = all.reduce((a, b) => (b.rm > a.rm ? b : a))
  const show = all.find((h) => h.hour === picked) ?? best
  return (
    <div>
      <p className="mb-3 text-sm text-gray-600" aria-live="polite">{picked == null ? 'Busiest hour: ' : ''}<b className="text-gray-900">{hourLabel(show.hour)} to {hourLabel((show.hour + 1) % 24)}</b>, {rm0(show.rm)} from {show.sales} sale{show.sales === 1 ? '' : 's'}</p>
      <Frame top={top} label="Sales by hour">
        {all.map((h) => (
          <button key={h.hour} type="button" aria-label={`${hourLabel(h.hour)}: ${rm0(h.rm)}, ${h.sales} sales`} aria-pressed={picked === h.hour}
            onClick={() => setPicked(picked === h.hour ? null : h.hour)} className="touch-exempt flex h-full min-w-0 flex-1 items-end justify-center px-px">
            <span className={cn('block w-full max-w-6 rounded-t-[4px] bg-[#257de0]', picked != null && picked !== h.hour && 'opacity-40')} style={{ height: `${(h.rm / top) * 100}%` }} />
          </button>
        ))}
      </Frame>
      <div className="mt-1.5 flex pl-10 text-[10px] text-gray-500">
        {all.map((h, i) => <span key={h.hour} className="relative h-4 min-w-0 flex-1">{i % 3 === 0 && <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{hourLabel(h.hour)}</span>}</span>)}
      </div>
    </div>
  )
}

/** One horizontal bar under a row's text. `mark` draws the target line. */
export function Bar({ value, max, colour, mark }: { value: number; max: number; colour: string; mark?: number }) {
  const pct = (v: number) => `${max > 0 ? Math.min(100, (v / max) * 100) : 0}%`
  return (
    <span className="relative mt-1.5 block h-2 rounded-[4px] bg-gray-100">
      <span className="block h-2 rounded-r-[4px]" style={{ width: pct(value), background: colour }} />
      {mark ? <span className="absolute -top-0.5 h-3 w-0.5 bg-gray-700" style={{ left: `calc(${pct(mark)} - 2px)` }} /> : null}
    </span>
  )
}

const PAY = [
  { key: 'card', label: 'Card', colour: '#257de0' },
  { key: 'qr', label: 'QR', colour: '#f47230' },
  { key: 'cash', label: 'Cash', colour: '#00b894' },
  { key: 'other', label: 'Mixed or other', colour: '#6b7280' },
  { key: 'unknown', label: 'Not recorded', colour: '#d1d5db' },
] as const

export function PaymentSplit({ payments }: { payments: Record<(typeof PAY)[number]['key'], number> }) {
  const rows = PAY.map((p) => ({ ...p, rm: payments[p.key] })).filter((p) => p.rm > 0)
  const total = rows.reduce((a, r) => a + r.rm, 0)
  if (!total) return <p className="py-4 text-sm text-gray-500">No sales in these dates.</p>
  return (
    <div>
      <div className="flex h-5 gap-0.5" aria-hidden>
        {rows.map((r, i) => <span key={r.key} className={cn('block', i === rows.length - 1 && 'rounded-r-[4px]')} style={{ flexGrow: r.rm, flexBasis: 0, minWidth: 2, background: r.colour }} />)}
      </div>
      <ul className="mt-3 space-y-1.5 text-sm">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-2">
            <i className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: r.colour }} />
            <span className="flex-1 text-gray-700">{r.label}</span>
            <span className="tabular-nums text-gray-500">{Math.round((r.rm / total) * 100)}%</span>
            <span className="w-24 text-right font-medium tabular-nums text-gray-900">{rm0(r.rm)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
