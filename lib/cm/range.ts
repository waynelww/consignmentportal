// Date-range query parsing for the CM admin reports. Business days are Kuala Lumpur
// calendar days (UTC+8, no DST), so day boundaries are written with a +08:00 offset.
import { cmBusinessDay } from './day'

export const CM_MAX_RANGE_DAYS = 400

/** Adds n calendar days to a YYYY-MM-DD string. */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** True for a real calendar date in YYYY-MM-DD form (rejects 2026-02-30). */
export function isYmd(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s
}

/** Start of a KL day as an ISO timestamp, for created_at filters. */
export const klDayStart = (ymd: string): string => `${ymd}T00:00:00+08:00`
/** Start of the day after, i.e. the exclusive end of ymd. */
export const klDayEnd = (ymd: string): string => klDayStart(addDays(ymd, 1))

/** ?from=&to= (YYYY-MM-DD, inclusive). Both default to today (KL). */
export function parseRange(sp: URLSearchParams): { from: string; to: string } | { error: string } {
  const today = cmBusinessDay()
  const from = sp.get('from') ?? today
  const to = sp.get('to') ?? today
  if (!isYmd(from) || !isYmd(to)) return { error: 'from and to must be dates as YYYY-MM-DD' }
  if (from > to) return { error: 'from must be on or before to' }
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1
  if (span > CM_MAX_RANGE_DAYS) return { error: `Pick a range of ${CM_MAX_RANGE_DAYS} days or less` }
  return { from, to }
}
