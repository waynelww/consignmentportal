// Offline sales: the period shown and the period it is compared with. PURE. All days are MYT.
import { addDays } from '../cm/range'

const lastOfMonth = (day: string): string => addDays(`${nextMonth(day)}-01`, -1)
function nextMonth(day: string): string { const [y, m] = day.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}` }
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000)

export const isMonthStart = (from: string, to: string): boolean => from.endsWith('-01') && from.slice(0, 7) === to.slice(0, 7)

/**
 * What a period is compared with:
 *  - one day: the same weekday a week earlier (offline sales follow the weekday);
 *  - a month so far (starts on the 1st): the same number of days of the month before, and a
 *    full month against the full month before;
 *  - anything else: the same number of days straight before it.
 */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  if (from === to) return { from: addDays(from, -7), to: addDays(to, -7) }
  if (isMonthStart(from, to)) {
    const prevEnd = addDays(from, -1)
    const prevStart = `${prevEnd.slice(0, 7)}-01`
    if (to === lastOfMonth(from)) return { from: prevStart, to: prevEnd }
    const end = addDays(prevStart, daysBetween(from, to))
    return { from: prevStart, to: end > prevEnd ? prevEnd : end }
  }
  const n = daysBetween(from, to) + 1
  return { from: addDays(from, -n), to: addDays(from, -1) }
}

export const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: '7 days' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'custom', label: 'Dates' },
] as const
export type Preset = (typeof PRESETS)[number]['key']

export function presetRange(preset: Exclude<Preset, 'custom'>, today: string): { from: string; to: string } {
  switch (preset) {
    case 'today': return { from: today, to: today }
    case 'yesterday': return { from: addDays(today, -1), to: addDays(today, -1) }
    case 'month': return { from: `${today.slice(0, 7)}-01`, to: today }
    case 'last_month': { const end = addDays(`${today.slice(0, 7)}-01`, -1); return { from: `${end.slice(0, 7)}-01`, to: end } }
    default: return { from: addDays(today, -6), to: today }
  }
}
