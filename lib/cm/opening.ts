// Go-live opening count on the till (/cm): the PT on duty counts every SKU on the CM list
// into DISPLAY and BACK. Pure helpers shared by the routes, the till screen and the tests.
//
// BLIND COUNT: nothing here carries XCMS's quantity, an expected figure, a difference, a cost
// or a value. A PT line holds only what PTs typed, who typed it and when.

import { seriesOf } from '@/lib/pos/catalog'

/** The groups on the count screen, in screen order (by length, then the special ranges). */
export const OPENING_GROUPS = ['Ankle', 'Half', 'Crew', 'Kids', 'No Show', 'Raya', 'Special Patches', 'Other'] as const
export type OpeningGroup = (typeof OPENING_GROUPS)[number]

const BY_CATEGORY: Record<string, OpeningGroup> = {
  ankle: 'Ankle', half: 'Half', crew: 'Crew', kids: 'Kids', no_show: 'No Show', noshow: 'No Show', design: 'Raya',
}

/** Which group a SKU is counted under. Series wins over category for Raya and Special Patches. */
export function openingGroupOf(name: string, category: string | null | undefined): OpeningGroup {
  const series = seriesOf(name ?? '')
  if (/^special patches series$/i.test(series)) return 'Special Patches'
  if (/raya/i.test(series)) return 'Raya'
  return BY_CATEGORY[(category ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')] ?? 'Other'
}

/** "Black · Ankle" from "Plain Series - Black - Ankle": the colour/length part of the name. */
export function openingDetailOf(name: string): string {
  const parts = (name ?? '').split(' - ').map((p) => p.trim()).filter(Boolean)
  return parts.length > 1 ? parts.slice(1).join(' · ') : (parts[0] ?? '')
}

/** One SKU on the till's count screen. No quantity from XCMS, ever. */
export interface OpeningPtLine {
  product_id: string
  sku: string
  name: string
  detail: string
  group: OpeningGroup
  /** What a PT typed; null = the box is still empty. Never an XCMS figure. */
  typed_display: number | null
  typed_back: number | null
  counted_by_name: string | null
  counted_at: string | null
}

export interface OpeningPtView {
  mode: 'real' | 'test'
  /** Set once the count is confirmed (real: go-live; test: the practice). */
  confirmed: { at: string; by_name: string } | null
  lines: OpeningPtLine[]
  /** SKUs on the list, and how many have both boxes filled. */
  total_skus: number
  counted_skus: number
  /** The newest save on the server: "your count is saved up to …". */
  saved_at: string | null
}

/** A line is counted only when both boxes are filled (0 typed on purpose counts). */
export function isLineCounted(l: { display: number | null; back: number | null }): boolean {
  return isCount(l.display) && isCount(l.back)
}

export function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 999_999
}

/** What a box's text becomes: '' → null (empty), digits → a whole number, anything else → undefined (refuse). */
export function parseCountInput(text: string): number | null | undefined {
  const t = text.trim()
  if (t === '') return null
  if (!/^\d{1,6}$/.test(t)) return undefined
  return Number(t)
}

export function countedOf(lines: { display: number | null; back: number | null }[]): number {
  return lines.filter(isLineCounted).length
}

/** A PT line in the shape the counting helpers take. */
export function typedOf(l: OpeningPtLine): { display: number | null; back: number | null } {
  return { display: l.typed_display, back: l.typed_back }
}

/** The review screen: per-group totals of the PTs' own numbers, and the SKUs still empty. */
export function openingReview(lines: OpeningPtLine[]) {
  const groups = OPENING_GROUPS
    .map((g) => {
      const ls = lines.filter((l) => l.group === g)
      return {
        group: g,
        skus: ls.length,
        counted: countedOf(ls.map(typedOf)),
        display: ls.reduce((s, l) => s + (l.typed_display ?? 0), 0),
        back: ls.reduce((s, l) => s + (l.typed_back ?? 0), 0),
      }
    })
    .filter((g) => g.skus > 0)
  const missing = lines.filter((l) => !isLineCounted(typedOf(l)))
  return { groups, missing }
}

/**
 * The rows the confirm sends to the RPC: one per SKU on the list, both boxes filled.
 * `missing` lists the SKUs on the list that are not ready (the confirm is refused).
 */
export function openingRowsForConfirm(
  activeIds: string[],
  draft: { product_id: string; display: number | null; back: number | null }[],
): { rows: { product_id: string; display: number; back: number }[]; missing: string[] } {
  const byId = new Map(draft.map((d) => [d.product_id, d]))
  const rows: { product_id: string; display: number; back: number }[] = []
  const missing: string[] = []
  for (const id of activeIds) {
    const d = byId.get(id)
    if (d && isLineCounted(d)) rows.push({ product_id: id, display: d.display as number, back: d.back as number })
    else missing.push(id)
  }
  return { rows, missing }
}

/** Group, then SKU: the order of the count screen and the admin view. */
export function sortOpeningLines<T extends { group: OpeningGroup; sku: string }>(lines: T[]): T[] {
  return [...lines].sort((a, b) =>
    OPENING_GROUPS.indexOf(a.group) - OPENING_GROUPS.indexOf(b.group) || a.sku.localeCompare(b.sku))
}

/** The answer to a second confirm. */
export function alreadyDoneMessage(byName: string, atLabel: string): string {
  return `Already done by ${byName} at ${atLabel}.`
}
