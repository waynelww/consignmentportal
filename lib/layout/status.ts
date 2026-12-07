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

/** The layout is Final from one day before the event start date. */
export function finalFrom(startDate: string): string {
  return addDays(startDate, -1)
}

export function layoutStatus(startDate: string, today: string): 'draft' | 'final' {
  return today >= finalFrom(startDate) ? 'final' : 'draft'
}

/** Event days for backup stock: end − start + 1, and 1 when there is no end date. */
export function eventDays(startDate: string, endDate: string | null | undefined): number {
  const end = endDate && endDate >= startDate ? endDate : startDate
  return diffDays(startDate, end) + 1
}
