// Order tracker targets, kept in the settings table (same place as Settings → General).
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseBatches } from './time'
import type { Targets } from './types'

export const TARGET_KEYS = {
  labelHours: 'order_label_hours',
  pickupHours: 'order_pickup_hours',
  scanGapHours: 'order_scan_gap_hours',
  deliveryDaysPeninsula: 'order_delivery_days_peninsula',
  deliveryDaysEast: 'order_delivery_days_east',
  checkinDays: 'order_checkin_days',
  checkinWindowDays: 'order_checkin_window_days',
  dispatchBatches: 'dispatch_batches',
} as const

export const EMAILS_KEY = 'order_tracker_emails'

export const DEFAULT_TARGETS: Targets = {
  labelHours: 24,
  pickupHours: 24,
  scanGapHours: 48,
  deliveryDaysPeninsula: 4,
  deliveryDaysEast: 10,
  checkinDays: 3,
  checkinWindowDays: 7,
  dispatchBatches: ['14:00', '18:00'],
}

/** Bounds for the editable numbers (inclusive). */
export const TARGET_BOUNDS: Record<Exclude<keyof Targets, 'dispatchBatches'>, [number, number]> = {
  labelHours: [1, 240],
  pickupHours: [1, 240],
  scanGapHours: [6, 480],
  deliveryDaysPeninsula: [1, 60],
  deliveryDaysEast: [1, 60],
  checkinDays: [1, 60],
  checkinWindowDays: [1, 30],
}

/**
 * The value a target key has when there is no settings row (its default), as stored text. A save
 * compares against this, so an untouched target with no row is not written or logged as a change.
 */
export function defaultSettingValue(key: string): string | null {
  if (key === TARGET_KEYS.dispatchBatches) return DEFAULT_TARGETS.dispatchBatches.join(',')
  const k = (Object.keys(TARGET_BOUNDS) as (keyof typeof TARGET_BOUNDS)[]).find((x) => TARGET_KEYS[x] === key)
  return k ? String(DEFAULT_TARGETS[k]) : null
}

export function targetsFromSettings(rows: { key: string; value: string | null }[]): Targets {
  const map = new Map(rows.map((r) => [r.key, r.value ?? '']))
  const num = (k: keyof typeof TARGET_BOUNDS) => {
    const n = Number(map.get(TARGET_KEYS[k]))
    const [lo, hi] = TARGET_BOUNDS[k]
    return Number.isFinite(n) && n >= lo && n <= hi ? n : DEFAULT_TARGETS[k]
  }
  const batches = parseBatches(map.get(TARGET_KEYS.dispatchBatches))
  return {
    labelHours: num('labelHours'),
    pickupHours: num('pickupHours'),
    scanGapHours: num('scanGapHours'),
    deliveryDaysPeninsula: num('deliveryDaysPeninsula'),
    deliveryDaysEast: num('deliveryDaysEast'),
    checkinDays: num('checkinDays'),
    checkinWindowDays: num('checkinWindowDays'),
    dispatchBatches: batches.length ? batches : DEFAULT_TARGETS.dispatchBatches,
  }
}

export async function loadTargets(db: SupabaseClient): Promise<Targets> {
  const { data } = await db.from('settings').select('key, value').in('key', Object.values(TARGET_KEYS))
  return targetsFromSettings((data ?? []) as { key: string; value: string | null }[])
}

/** Comma-separated team emails, trimmed and checked. */
export function parseEmails(raw: string | null | undefined): string[] {
  return String(raw ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s))
}

export async function loadTeamEmails(db: SupabaseClient): Promise<string[]> {
  const { data } = await db.from('settings').select('value').eq('key', EMAILS_KEY).maybeSingle()
  return parseEmails((data as { value?: string } | null)?.value)
}

/**
 * Validates an edit of the targets panel. Returns the settings rows to save (string values) or
 * the first error.
 */
export function validateTargetEdit(input: Record<string, unknown>): { ok: true; rows: { key: string; value: string }[] } | { ok: false; error: string } {
  const rows: { key: string; value: string }[] = []
  for (const k of Object.keys(TARGET_BOUNDS) as (keyof typeof TARGET_BOUNDS)[]) {
    if (!(k in input)) continue
    const n = Number(input[k])
    const [lo, hi] = TARGET_BOUNDS[k]
    if (!Number.isFinite(n) || n < lo || n > hi || Math.round(n) !== n) {
      return { ok: false, error: `${k} must be a whole number from ${lo} to ${hi}` }
    }
    rows.push({ key: TARGET_KEYS[k], value: String(n) })
  }
  if ('dispatchBatches' in input) {
    const raw = Array.isArray(input.dispatchBatches) ? input.dispatchBatches.join(',') : String(input.dispatchBatches ?? '')
    const parsed = parseBatches(raw)
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean)
    if (!parsed.length || parsed.length !== parts.length) return { ok: false, error: 'Collection times must look like 14:00,18:00' }
    rows.push({ key: TARGET_KEYS.dispatchBatches, value: parsed.join(',') })
  }
  if ('emails' in input) {
    const raw = String(input.emails ?? '')
    const parts = raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)
    const good = parseEmails(raw)
    if (good.length !== parts.length) return { ok: false, error: 'Team emails must be valid addresses, separated by commas' }
    rows.push({ key: EMAILS_KEY, value: good.join(',') })
  }
  if (!rows.length) return { ok: false, error: 'Nothing to save' }
  return { ok: true, rows }
}
