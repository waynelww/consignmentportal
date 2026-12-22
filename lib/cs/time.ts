// Firm times for customer replies (MYT). Working hours for a person's follow-up are Mon–Sat
// 09:00–19:00 (the dispatch hours); Sunday is skipped. J&T batches are 2pm / 6pm (settings).
import { DISPATCH_FROM_H, DISPATCH_TO_H, mytDayStart, mytDow, nextBatch } from '@/lib/orders/time'

const HOUR = 3600_000
const DAY = 86400_000

/** `hours` working hours after `from` (Mon–Sat 09–19 MYT), rounded up to the next full hour. */
export function addWorkingHours(from: Date | number, hours: number): Date {
  let cursor = from instanceof Date ? from.getTime() : from
  let left = Math.max(0, hours) * HOUR
  for (let guard = 0; guard < 60; guard++) {
    const day = mytDayStart(cursor)
    if (mytDow(cursor) === 0) {
      cursor = day + DAY + DISPATCH_FROM_H * HOUR
      continue
    }
    const open = day + DISPATCH_FROM_H * HOUR
    const close = day + DISPATCH_TO_H * HOUR
    if (cursor < open) cursor = open
    if (cursor >= close) {
      cursor = day + DAY + DISPATCH_FROM_H * HOUR
      continue
    }
    const chunk = Math.min(left, close - cursor)
    cursor += chunk
    left -= chunk
    if (left <= 0) break
  }
  // Round up to a full hour (a firm time reads "3pm", not "2:47pm").
  const r = Math.ceil(cursor / HOUR) * HOUR
  return new Date(r)
}

/** The firm update time a holding reply promises: the next working slot within N working hours. */
export function firmUpdateTime(now: Date, firstReplyHours: number): Date {
  return addWorkingHours(now, firstReplyHours)
}

/** The next few J&T batches after now (never Sunday). */
export function nextBatches(now: Date, batches: string[], count = 3): Date[] {
  const out: Date[] = []
  let from = now.getTime() + 60_000
  for (let i = 0; i < count; i++) {
    const b = nextBatch(from, batches)
    if (!b) break
    out.push(b)
    from = b.getTime() + 60_000
  }
  return out
}
