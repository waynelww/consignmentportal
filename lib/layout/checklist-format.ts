// Event Layout Builder — packing checklist helpers for the browser: times in
// Malaysia time, the parts list CSV, and a fetch wrapper that never throws on a
// bad response. Pure (no server imports), so client components may use it.
import { PART_VARIANT_LABELS } from './parts'
import { csvLines } from './format'
import type { PartsList } from './parts-list'

const MY_DAY_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
const MY_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric' })

/** "8 Dec, 14:05" in Malaysia time. */
export function checklistWhen(iso: string): string {
  return MY_DAY_TIME.format(new Date(iso))
}

/** "8 Dec 2026" in Malaysia time. */
export function checklistDay(iso: string): string {
  return MY_DAY.format(new Date(iso))
}

/** Parts list as CSV: name, size, needed, owned, short. */
export function partsListCsv(list: PartsList): string {
  const rows: (string | number)[][] = [['Name', 'Size', 'Needed', 'Owned', 'Short']]
  for (const l of list.lines) rows.push([l.name, PART_VARIANT_LABELS[l.size_variant], l.needed, l.owned, l.short])
  return csvLines(rows)
}

export type ApiResult = { ok: true } | { ok: false; status: number; error: string }

/** POST JSON and return a message the page can show. Never throws; never shows raw JSON. */
export async function postJson(url: string, body: unknown): Promise<ApiResult> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    })
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null
    if (res.ok) return { ok: true }
    const fallback =
      res.status === 429 ? 'Too many updates in a short time. Slow down a little and try again.'
        : res.status === 403 ? 'You do not have permission to do this.'
          : res.status === 409 ? 'That part is no longer on the layout. Reloading.'
            : `Could not save (error ${res.status}).`
    return { ok: false, status: res.status, error: typeof data?.error === 'string' && data.error ? data.error : fallback }
  } catch {
    return { ok: false, status: 0, error: 'Could not reach the server. Check the connection and try again.' }
  }
}

/** GET JSON. Returns null on any failure. */
export async function getJson<T>(url: string): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { cache: 'no-store' })
    const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null
    if (!res.ok || !data) return { ok: false, error: typeof data?.error === 'string' ? data.error : `Could not load (error ${res.status}).` }
    return { ok: true, data }
  } catch {
    return { ok: false, error: 'Could not reach the server. Check the connection and reload.' }
  }
}
