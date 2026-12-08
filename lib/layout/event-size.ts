// Event Layout Builder — event size (Small / Medium / Big) and the backup
// estimate by size. Pure: no React, no I/O.
//
// Backup pairs per colour come from past POS sales (closed or ended events).
//   • Same-size history: if at least `min_history_events` past events have the
//     SAME size as the target, the rate is that colour's pairs per day at those
//     events only (sum of pairs ÷ sum of event days).
//   • Otherwise every past event is turned into a "medium equivalent":
//     (pairs per day ÷ its size multiplier). Those are averaged over all past
//     events, then multiplied by the target's size multiplier.
// Display and rack stock never change with size. Only backup does.
// The sizes and multipliers are settings rows (keys below); code defaults apply
// until someone saves them.

export const EVENT_SIZES = ['small', 'medium', 'big'] as const
export type EventSize = (typeof EVENT_SIZES)[number]

export const EVENT_SIZE_LABELS: Record<EventSize, string> = { small: 'Small', medium: 'Medium', big: 'Big' }

export function isEventSize(v: unknown): v is EventSize {
  return typeof v === 'string' && (EVENT_SIZES as readonly string[]).includes(v)
}

export interface SizeSettings {
  multipliers: Record<EventSize, number>
  /** Past events of the same size needed before only their history is used. */
  min_history_events: number
}

export const DEFAULT_SIZE_SETTINGS: SizeSettings = {
  multipliers: { small: 0.4, medium: 1, big: 2.8 },
  min_history_events: 2,
}

export const SIZE_SETTING_KEYS = {
  multipliers: { small: 'event_size_mult_small', medium: 'event_size_mult_medium', big: 'event_size_mult_big' } as Record<EventSize, string>,
  min_history_events: 'event_size_min_history_events',
}

/**
 * Reads the four settings rows. A missing, empty or unusable value keeps its
 * default. A multiplier must be above 0 and at most 20; the minimum count is a
 * whole number from 1 to 20.
 */
export function sizeSettingsFromRows(rows: Record<string, unknown>): SizeSettings {
  const num = (raw: unknown): number => typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  const out: SizeSettings = { multipliers: { ...DEFAULT_SIZE_SETTINGS.multipliers }, min_history_events: DEFAULT_SIZE_SETTINGS.min_history_events }
  for (const s of EVENT_SIZES) {
    const n = num(rows[SIZE_SETTING_KEYS.multipliers[s]])
    if (Number.isFinite(n) && n > 0 && n <= 20) out.multipliers[s] = n
  }
  const min = num(rows[SIZE_SETTING_KEYS.min_history_events])
  if (Number.isInteger(min) && min >= 1 && min <= 20) out.min_history_events = min
  return out
}

/** The history line written when the size changes. */
export function sizeChangeLine(from: EventSize, to: EventSize): string {
  return `Event size changed ${EVENT_SIZE_LABELS[from]} → ${EVENT_SIZE_LABELS[to]} (backup recalculated)`
}

/** One past event: its size, its days, and pairs per product id (only products that sold). */
export interface PastEvent {
  event_id: string
  size: EventSize
  days: number
  pairs: Record<string, number>
}

export type SizeMethod =
  | { kind: 'none'; text: string }
  | { kind: 'same_size'; size: EventSize; count: number; text: string }
  | { kind: 'scaled'; target: EventSize; target_multiplier: number; count: number; text: string }

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function multiplierText(n: number): string {
  return String(Number(n.toFixed(2)))
}

/**
 * Per-colour pairs per day for the target size, with the method used.
 * A product is in `rates` only when it sold at some past event (its own
 * history). Products not in `rates` get the type average in outputs.ts.
 */
export function estimateSizeRates(
  past: PastEvent[],
  target: EventSize,
  settings: SizeSettings,
): { method: SizeMethod; rates: Map<string, number> } {
  const rates = new Map<string, number>()
  const soldIds = new Set<string>()
  for (const e of past) for (const [pid, n] of Object.entries(e.pairs)) if (n > 0) soldIds.add(pid)

  if (past.length === 0 || soldIds.size === 0) {
    return { method: { kind: 'none', text: 'No past POS sales yet' }, rates }
  }

  const same = past.filter((e) => e.size === target)
  const needed = Math.max(1, settings.min_history_events)
  if (same.length > 0 && same.length >= needed) {
    const days = same.reduce((s, e) => s + e.days, 0)
    for (const pid of soldIds) {
      const pairs = same.reduce((s, e) => s + (e.pairs[pid] ?? 0), 0)
      rates.set(pid, pairs / days)
    }
    return {
      method: { kind: 'same_size', size: target, count: same.length, text: `Based on ${plural(same.length, `past ${EVENT_SIZE_LABELS[target]} event`)}` },
      rates,
    }
  }

  // Fallback: medium equivalent per event, averaged over every past event.
  const targetMult = settings.multipliers[target]
  for (const pid of soldIds) {
    const sum = past.reduce((s, e) => s + ((e.pairs[pid] ?? 0) / e.days) / settings.multipliers[e.size], 0)
    rates.set(pid, (sum / past.length) * targetMult)
  }
  const counts = EVENT_SIZES.map((s) => ({ size: s, n: past.filter((e) => e.size === s).length })).filter((c) => c.n > 0)
  const listing = counts.length === 1
    ? plural(counts[0].n, `${EVENT_SIZE_LABELS[counts[0].size]} event`)
    : `${plural(past.length, 'past event')} (${counts.map((c) => `${c.n} ${EVENT_SIZE_LABELS[c.size]}`).join(', ')})`
  return {
    method: {
      kind: 'scaled',
      target,
      target_multiplier: targetMult,
      count: past.length,
      text: `Estimated from ${listing} × ${EVENT_SIZE_LABELS[target]} multiplier (${multiplierText(targetMult)})`,
    },
    rates,
  }
}
