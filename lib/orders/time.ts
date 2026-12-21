// Time helpers for the order tracker. Malaysia time (MYT) is UTC+8 with no DST, so a fixed
// offset is correct. Sunday is the only non-working day (no packing, no J&T collection);
// Saturday counts.

const MYT_MS = 8 * 3600_000
const DAY_MS = 86400_000

const toMs = (d: Date | string | number) => (d instanceof Date ? d.getTime() : new Date(d).getTime())

/** Day of week in MYT, 0 = Sunday. */
export function mytDow(d: Date | string | number): number {
  return new Date(toMs(d) + MYT_MS).getUTCDay()
}

/** Start (00:00 MYT) of the MYT day holding `d`, as epoch ms. */
export function mytDayStart(d: Date | string | number): number {
  const shifted = toMs(d) + MYT_MS
  return shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS) - MYT_MS
}

/** Add working hours, skipping Sunday (MYT) entirely. Time that falls on a Sunday does not count. */
export function addHoursSkippingSundays(start: Date | string | number, hours: number): Date {
  let cursor = toMs(start)
  let remaining = Math.max(0, hours) * 3600_000
  for (let guard = 0; guard < 400; guard++) {
    const dayStart = mytDayStart(cursor)
    if (mytDow(cursor) === 0) {
      cursor = dayStart + DAY_MS // jump to Monday 00:00 MYT
      continue
    }
    if (remaining <= 0) break
    const dayEnd = dayStart + DAY_MS
    const chunk = Math.min(remaining, dayEnd - cursor)
    cursor += chunk
    remaining -= chunk
    if (remaining <= 0) break
  }
  return new Date(cursor)
}

/** Dispatch hours: Mon–Sat 09:00–19:00 MYT. */
export const DISPATCH_FROM_H = 9
export const DISPATCH_TO_H = 19

/** Hours between `from` and `to` that fall in dispatch hours (Mon–Sat 09:00–19:00 MYT). */
export function dispatchHoursBetween(from: Date | string | number, to: Date | string | number): number {
  const a = toMs(from)
  const b = toMs(to)
  if (!(b > a)) return 0
  let total = 0
  for (let day = mytDayStart(a), guard = 0; day < b && guard < 400; day += DAY_MS, guard++) {
    if (mytDow(day) === 0) continue
    const open = Math.max(a, day + DISPATCH_FROM_H * 3600_000)
    const close = Math.min(b, day + DISPATCH_TO_H * 3600_000)
    if (close > open) total += close - open
  }
  return total / 3600_000
}

/** The last moment (23:59:59.999 MYT) of the MYT day `days` after the day holding `d`. */
export function endOfMytDayPlus(d: Date | string | number, days: number): Date {
  return new Date(mytDayStart(d) + (days + 1) * DAY_MS - 1)
}

/** Parse "HH:MM" list ("14:00,18:00") into sorted valid "HH:MM" strings. */
export function parseBatches(raw: string | null | undefined): string[] {
  const out = new Set<string>()
  for (const part of String(raw ?? '').split(',')) {
    const m = part.trim().match(/^(\d{1,2}):(\d{2})$/)
    if (!m) continue
    const h = Number(m[1])
    const min = Number(m[2])
    if (h > 23 || min > 59) continue
    out.add(`${String(h).padStart(2, '0')}:${m[2]}`)
  }
  return [...out].sort()
}

/** The next J&T collection batch at or after `from` (never on Sunday). Null when there are no batches. */
export function nextBatch(from: Date | string | number, batches: string[]): Date | null {
  if (!batches.length) return null
  const fromMs = toMs(from)
  const day0 = mytDayStart(fromMs)
  for (let i = 0; i < 9; i++) {
    const day = day0 + i * DAY_MS
    if (mytDow(day) === 0) continue
    for (const b of batches) {
      const [h, m] = b.split(':').map(Number)
      const t = day + (h * 60 + m) * 60_000
      if (t >= fromMs) return new Date(t)
    }
  }
  return null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "16 Dec" in MYT. */
export function fmtDay(d: Date | string | number): string {
  const x = new Date(toMs(d) + MYT_MS)
  return `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`
}

/** "2pm" / "6:30pm" in MYT. */
export function fmtTime(d: Date | string | number): string {
  const x = new Date(toMs(d) + MYT_MS)
  const h = x.getUTCHours()
  const m = x.getUTCMinutes()
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
}

/** "16 Dec, 2pm" in MYT. */
export function fmtDayTime(d: Date | string | number): string {
  return `${fmtDay(d)}, ${fmtTime(d)}`
}

/** "3 h" / "2 days" / "1 day 4 h" for a duration in ms. */
export function fmtDuration(ms: number): string {
  const hours = Math.max(0, Math.round(ms / 3600_000))
  if (hours < 24) return `${hours} h`
  const days = Math.floor(hours / 24)
  const rest = hours % 24
  return `${days} day${days === 1 ? '' : 's'}${rest ? ` ${rest} h` : ''}`
}

/** "YYYY-MM-DD HH:MM[:SS]" written in MYT -> ISO string (UTC). Null when it does not parse. */
export function mytTextToIso(text: string): string | null {
  const m = text.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)) - MYT_MS
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

/** "DD/MM/YYYY" or "YYYY-MM-DD" (MYT, no time) -> ISO of 00:00 MYT that day. */
export function mytDateTextToIso(text: string): string | null {
  const t = text.trim()
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - MYT_MS).toISOString()
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]) - MYT_MS).toISOString()
  return mytTextToIso(t)
}
