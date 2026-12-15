// Event Layout Builder — checklist amount overrides ("Bring N" per part for one event). Pure.
//
// A line's amount is its recipe amount unless an override is set for that part. An override
// is stored in the layout content (pack_overrides, keyed by part id), so it is versioned and
// every save writes a history line. It can lower the amount (0 = not bringing), never raise it.
// The server stamps who and when on save (stampOverrides); the browser sends only qty and reason.
import type { LayoutContent, PackOverride } from './types'

/** A reason needs at least this many letters. */
export const MIN_REASON_LETTERS = 3

/** Letters in a reason (not digits or spaces), so "12" or "  ok " do not count. */
export function reasonLetters(reason: string): number {
  return (reason.match(/\p{L}/gu) ?? []).length
}

export function reasonOk(reason: string): boolean {
  return reasonLetters(reason) >= MIN_REASON_LETTERS
}

/** The amount a line is packed to: the override (never above the recipe amount), else the recipe amount. */
export function effectiveNeeded(recipe: number, override: Pick<PackOverride, 'qty'> | null | undefined): number {
  if (!override) return recipe
  return Math.max(0, Math.min(override.qty, recipe))
}

/** A copy of the overrides with one part set. Returns undefined when nothing is left (an unedited layout has no key). */
export function setPackOverride(
  overrides: Record<string, PackOverride> | undefined,
  partId: string,
  qty: number,
  reason: string,
): Record<string, PackOverride> {
  return { ...(overrides ?? {}), [partId]: { qty, reason: reason.trim(), by: null, at: null } }
}

/** A copy of the overrides with one part reset to its recipe amount. Undefined when nothing is left. */
export function clearPackOverride(overrides: Record<string, PackOverride> | undefined, partId: string): Record<string, PackOverride> | undefined {
  const out = { ...(overrides ?? {}) }
  delete out[partId]
  return Object.keys(out).length > 0 ? out : undefined
}

export type StampResult =
  | { ok: true; overrides: Record<string, PackOverride> | undefined }
  | { ok: false; error: string }

/**
 * Server side, on save. Keeps who and when for an override that did not change. A new or changed
 * override is checked (whole number 0..recipe amount, reason at least 3 letters) and stamped
 * with `by` and `at`. An override for a part that is not on the layout can only be kept, not set.
 */
export function stampOverrides(args: {
  prev: Record<string, PackOverride> | undefined
  next: Record<string, PackOverride> | undefined
  /** Recipe amount of the part on this layout, or undefined when the part is not on the layout. */
  recipeOf: (partId: string) => number | undefined
  /** Name for messages. */
  nameOf: (partId: string) => string
  by: string
  at: string
}): StampResult {
  const { prev, next, recipeOf, nameOf, by, at } = args
  const out: Record<string, PackOverride> = {}
  for (const [partId, raw] of Object.entries(next ?? {})) {
    const reason = raw.reason.trim()
    const before = prev?.[partId]
    if (before && before.qty === raw.qty && before.reason.trim() === reason) {
      out[partId] = { qty: before.qty, reason: before.reason.trim(), by: before.by, at: before.at }
      continue
    }
    const recipe = recipeOf(partId)
    const name = nameOf(partId)
    if (recipe === undefined || recipe <= 0) {
      return { ok: false, error: `${name} is not on this layout, so it has no amount to change. Remove the change and save again.` }
    }
    if (!Number.isInteger(raw.qty) || raw.qty < 0 || raw.qty > recipe) {
      return { ok: false, error: `${name}: bring 0 to ${recipe} (the recipe amount).` }
    }
    if (!reasonOk(reason)) {
      return { ok: false, error: `Say briefly why ${name} changes (at least ${MIN_REASON_LETTERS} letters).` }
    }
    out[partId] = { qty: raw.qty, reason, by, at }
  }
  return { ok: true, overrides: Object.keys(out).length > 0 ? out : undefined }
}

/** Overrides on a content object, or an empty map. */
export function overridesOf(content: Pick<LayoutContent, 'pack_overrides'>): Record<string, PackOverride> {
  return content.pack_overrides ?? {}
}
