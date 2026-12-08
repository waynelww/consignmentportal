// Event Layout Builder — Draft / Final status and event days. Pure.
// All dates are plain YYYY-MM-DD strings in Malaysia time (MYT).

const MYT = 'Asia/Kuala_Lumpur'

/** Today's date in Malaysia time, as YYYY-MM-DD. */
export function mytToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: MYT, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Adds n days to a YYYY-MM-DD date (UTC arithmetic, so no time-zone drift). */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const t = Date.UTC(y, m - 1, d) + n * 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

/** Whole days from a to b (b − a). */
export function diffDays(a: string, b: string): number {
  const ms = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) }
  return Math.round((ms(b) - ms(a)) / 86_400_000)
}

/**
 * Draft or Final. A layout is Final only when someone marked it final
 * (event_layouts.final_at); there is no automatic switch by date.
 */
export function layoutStatus(finalAt: string | null | undefined): 'draft' | 'final' {
  return finalAt ? 'final' : 'draft'
}

/** The day the "mark it final" reminder starts: one day before the event start (MYT). */
export function finalReminderFrom(startDate: string): string {
  return addDays(startDate, -1)
}

/**
 * Yellow reminder on a layout that is not final yet: 'tomorrow' on the day
 * before the start, 'started' from the start to the last event day, else null.
 * It never locks anything.
 */
export function finalReminder(
  startDate: string,
  endDate: string | null | undefined,
  today: string,
  finalAt: string | null | undefined,
): 'tomorrow' | 'started' | null {
  if (finalAt) return null
  const end = endDate && endDate >= startDate ? endDate : startDate
  if (today < finalReminderFrom(startDate) || today > end) return null
  return today < startDate ? 'tomorrow' : 'started'
}

/**
 * The "Changed after final" list: last-minute changes made since the CURRENT
 * final mark. Empty while the layout is Draft. Older last-minute lines (from
 * before an unmark) stay in the change log, marked last-minute.
 */
export function changesSinceFinal<T extends { after_final: boolean; changed_at: string }>(changes: T[], finalAt: string | null | undefined): T[] {
  if (!finalAt) return []
  const from = Date.parse(finalAt)
  return changes.filter((c) => c.after_final && Date.parse(c.changed_at) >= from)
}

/** Event days for backup stock: end − start + 1, and 1 when there is no end date. */
export function eventDays(startDate: string, endDate: string | null | undefined): number {
  const end = endDate && endDate >= startDate ? endDate : startDate
  return diffDays(startDate, end) + 1
}
