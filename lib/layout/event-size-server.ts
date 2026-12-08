// Event size — server side: the size settings, the past-event history for the
// backup estimate, the one write path for a size, and its log.
// Uses the service-role client; every caller must check access first
// (requireEventsAccess for admin routes; the share route never changes a size).

import { createServiceClient } from '@/lib/supabase/server'
import { isLayoutColour } from './validate'
import { sizeChangeLine, sizeSettingsFromRows, isEventSize, SIZE_SETTING_KEYS, type EventSize, type PastEvent, type SizeSettings } from './event-size'
import type { ChangeLine } from './view-types'

type Svc = Awaited<ReturnType<typeof createServiceClient>>

export class EventSizeError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

const SIZE_SETTING_KEY_LIST = [...Object.values(SIZE_SETTING_KEYS.multipliers), SIZE_SETTING_KEYS.min_history_events]

/** The four size settings, with code defaults for anything missing or unusable. */
export async function loadSizeSettings(svc: Svc): Promise<SizeSettings> {
  const { data, error } = await svc.from('settings').select('key, value').in('key', SIZE_SETTING_KEY_LIST)
  if (error) throw new Error(error.message)
  const rows: Record<string, unknown> = {}
  for (const r of (data ?? []) as { key: string; value: unknown }[]) rows[r.key] = r.value
  return sizeSettingsFromRows(rows)
}

/**
 * Past events that used the POS (closed, or ended before today MYT, not the
 * event being planned), with their size, days and pairs per colour. Only
 * colours (isLayoutColour) count towards the pairs; every past event counts.
 */
export async function loadPastEvents(svc: Svc, excludeEventId: string): Promise<PastEvent[]> {
  const { data, error } = await svc.rpc('event_layout_pos_history_by_event', { p_exclude_event: excludeEventId })
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as {
    event_id: string; event_size: string; event_days: number; product_id: string | null
    sku: string | null; name: string | null; category: string | null; pairs: number
  }[]
  const byEvent = new Map<string, PastEvent>()
  for (const r of rows) {
    let e = byEvent.get(r.event_id)
    if (!e) {
      const size = isEventSize(r.event_size) ? r.event_size : 'medium'
      e = { event_id: r.event_id, size, days: Number(r.event_days), pairs: {} }
      byEvent.set(r.event_id, e)
    }
    if (r.product_id && Number(r.pairs) > 0 && isLayoutColour({ sku: r.sku ?? '', name: r.name ?? '', category: r.category, is_active: true })) {
      e.pairs[r.product_id] = (e.pairs[r.product_id] ?? 0) + Number(r.pairs)
    }
  }
  return [...byEvent.values()]
}

/**
 * Changes the event's size in one transaction (event_set_size: row lock, the
 * change, and one log row). Setting the size it already has writes nothing.
 */
export async function setEventSize(svc: Svc, input: { eventId: string; size: string; userId: string }): Promise<{ changed: boolean; from_size: EventSize; to_size: EventSize }> {
  if (!isEventSize(input.size)) throw new EventSizeError(400, 'Choose Small, Medium or Big.')
  const { data, error } = await svc.rpc('event_set_size', { p_event_id: input.eventId, p_size: input.size, p_user: input.userId })
  if (error) {
    if (error.message.includes('event_not_found')) throw new EventSizeError(404, 'Event not found')
    if (error.message.includes('event_size_invalid')) throw new EventSizeError(400, 'Choose Small, Medium or Big.')
    throw new EventSizeError(500, `Could not change the event size: ${error.message}`)
  }
  const r = data as { changed: boolean; from_size: string; to_size: string }
  if (!isEventSize(r.from_size) || !isEventSize(r.to_size)) throw new EventSizeError(500, 'Could not change the event size.')
  return { changed: r.changed, from_size: r.from_size, to_size: r.to_size }
}

/**
 * Size changes as layout history lines (no version: the layout itself did not
 * change). after_final is set when the layout was Final at the time, so the
 * "Changed after final" list picks them up. No reason is asked for.
 */
export async function loadSizeChanges(svc: Svc, eventId: string, limit: number): Promise<ChangeLine[]> {
  const { data, error } = await svc.from('event_size_changes')
    .select('from_size, to_size, after_final, changed_at, changed_by')
    .eq('event_id', eventId)
    .order('changed_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as { from_size: string; to_size: string; after_final: boolean; changed_at: string; changed_by: string | null }[]
  const ids = [...new Set(rows.map((r) => r.changed_by).filter((x): x is string => !!x))]
  const names = new Map<string, string>()
  if (ids.length) {
    const { data: profiles, error: pe } = await svc.from('profiles').select('id, full_name').in('id', ids)
    if (pe) throw new Error(pe.message)
    for (const p of (profiles ?? []) as { id: string; full_name: string | null }[]) {
      const n = p.full_name?.trim()
      if (n) names.set(p.id, n)
    }
  }
  return rows
    .filter((r) => isEventSize(r.from_size) && isEventSize(r.to_size))
    .map((r) => ({
      version_no: null,
      description: sizeChangeLine(r.from_size as EventSize, r.to_size as EventSize),
      after_final: r.after_final,
      reason: null,
      changed_at: r.changed_at,
      changed_by_name: r.changed_by ? names.get(r.changed_by) ?? null : null,
    }))
}
