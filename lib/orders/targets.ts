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
  checkinEnabled: 'order_checkin_enabled',
} as const

export const EMAILS_KEY = 'order_tracker_emails'

export const DEFAULT_TARGETS: Targets = {
  labelHours: 24,
  pickupHours: 24,
  scanGapHours: 48,
  deliveryDaysPeninsula: 4,
  deliveryDaysEast: 10,
  checkinEnabled: false,
  checkinDays: 3,
  checkinWindowDays: 7,
  dispatchBatches: ['14:00', '18:00'],
}

/** Bounds for the editable numbers (inclusive). */
export const TARGET_BOUNDS: Record<Exclude<keyof Targets, 'dispatchBatches' | 'checkinEnabled'>, [number, number]> = {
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
  if (key === TARGET_KEYS.checkinEnabled) return String(DEFAULT_TARGETS.checkinEnabled)
  const chase = Object.entries(CHASE_KEYS).find(([, v]) => v === key)
  if (chase) return chaseSettingText(chase[0] as keyof typeof CHASE_KEYS)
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
    checkinEnabled: parseBool(map.get(TARGET_KEYS.checkinEnabled), DEFAULT_TARGETS.checkinEnabled),
    checkinDays: num('checkinDays'),
    checkinWindowDays: num('checkinWindowDays'),
    dispatchBatches: batches.length ? batches : DEFAULT_TARGETS.dispatchBatches,
  }
}

/** "true"/"false" (also on/off, yes/no, 1/0); anything else = the default. */
export function parseBool(raw: string | null | undefined, dflt: boolean): boolean {
  const v = String(raw ?? '').trim().toLowerCase()
  if (['true', 'on', 'yes', '1'].includes(v)) return true
  if (['false', 'off', 'no', '0'].includes(v)) return false
  return dflt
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
  if ('checkinEnabled' in input) {
    if (typeof input.checkinEnabled !== 'boolean') return { ok: false, error: 'checkinEnabled must be true or false' }
    rows.push({ key: TARGET_KEYS.checkinEnabled, value: String(input.checkinEnabled) })
  }
  if ('chaseWhatsapp' in input) {
    const raw = String(input.chaseWhatsapp ?? '').trim()
    if (!chaseNumberValid(raw)) return { ok: false, error: 'Flexship WhatsApp number must be a phone number, e.g. +60 11-3255 9998' }
    rows.push({ key: CHASE_KEYS.whatsapp, value: raw })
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

// ── Flexship chase settings (handbook "Chasing Flexship") ─────────────────────────────────────
// Rows are added by the migration with "insert … on conflict do nothing" (never overwritten).
// order_chase_send is only switched on by Vaernand, in the settings table; it is not on the
// Targets panel.

export interface ChaseSettings {
  /** Chase messages are made (drafts at least). */
  enabled: boolean
  /** Messages are really sent on WhatsApp. false = TEST MODE: drafts only, nothing is sent. */
  send: boolean
  /** Flexship's WhatsApp number, as written ("+60 11-3255 9998"). */
  whatsapp: string
  /** Working hours, MYT, Monday–Saturday: [start, end) in minutes after midnight. */
  hoursFrom: number
  hoursTo: number
  /** Chase an order this many hours after it was placed. */
  afterHours: number
}

export const CHASE_KEYS = {
  enabled: 'order_chase_enabled',
  send: 'order_chase_send',
  whatsapp: 'order_chase_whatsapp',
  hours: 'order_chase_hours',
  afterHours: 'order_chase_after_hours',
} as const

export const DEFAULT_CHASE: ChaseSettings = {
  enabled: true,
  send: false,
  whatsapp: '+60 11-3255 9998',
  hoursFrom: 9 * 60,
  hoursTo: 19 * 60,
  afterHours: 24,
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

function chaseSettingText(k: keyof typeof CHASE_KEYS): string {
  if (k === 'hours') return `${hhmm(DEFAULT_CHASE.hoursFrom)}-${hhmm(DEFAULT_CHASE.hoursTo)}`
  return String(DEFAULT_CHASE[k])
}

/** A phone number with 9–13 digits (spaces, dashes, + and brackets allowed). */
export function chaseNumberValid(raw: string): boolean {
  if (!/^[+\d\s()-]+$/.test(raw)) return false
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 9 && digits.length <= 13
}

/** "09:00-19:00" → [540, 1140]; null when it does not parse or is empty/backwards. */
export function parseChaseHours(raw: string | null | undefined): [number, number] | null {
  const m = String(raw ?? '').trim().match(/^(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const a = Number(m[1]) * 60 + Number(m[2])
  const b = Number(m[3]) * 60 + Number(m[4])
  if (Number(m[1]) > 23 || Number(m[3]) > 24 || Number(m[2]) > 59 || Number(m[4]) > 59 || b > 24 * 60 || a >= b) return null
  return [a, b]
}

export function chaseFromSettings(rows: { key: string; value: string | null }[]): ChaseSettings {
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const hours = parseChaseHours(map.get(CHASE_KEYS.hours)) ?? [DEFAULT_CHASE.hoursFrom, DEFAULT_CHASE.hoursTo]
  const after = Number(map.get(CHASE_KEYS.afterHours))
  const number = String(map.get(CHASE_KEYS.whatsapp) ?? '').trim()
  return {
    enabled: parseBool(map.get(CHASE_KEYS.enabled), DEFAULT_CHASE.enabled),
    send: parseBool(map.get(CHASE_KEYS.send), DEFAULT_CHASE.send),
    whatsapp: number && chaseNumberValid(number) ? number : DEFAULT_CHASE.whatsapp,
    hoursFrom: hours[0],
    hoursTo: hours[1],
    afterHours: Number.isFinite(after) && after >= 1 && after <= 240 ? after : DEFAULT_CHASE.afterHours,
  }
}

export async function loadChaseSettings(db: SupabaseClient): Promise<ChaseSettings> {
  const { data } = await db.from('settings').select('key, value').in('key', Object.values(CHASE_KEYS))
  return chaseFromSettings((data ?? []) as { key: string; value: string | null }[])
}
