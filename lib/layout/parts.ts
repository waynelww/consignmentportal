// Event Layout Builder — parts library (display equipment). Pure: no React, no I/O.
//
// Parts are display equipment only (stands, pegboard panels, bulbs, hooks, …).
// They are kept apart from products, location stock, Office (HQ) stock and
// event stock: nothing here reads or changes those.
import { z } from 'zod'
import type { HookType } from './types'

export const PART_VARIANTS = ['none', 'regular', 'wide'] as const
export type PartVariant = (typeof PART_VARIANTS)[number]

export const PART_VARIANT_LABELS: Record<PartVariant, string> = {
  none: 'No size',
  regular: 'Regular',
  wide: 'Wide',
}

/** Equipment comes back and losses are confirmed. Consumables are used up at events and never count as a loss. */
export const PART_KINDS = ['equipment', 'consumable'] as const
export type PartKind = (typeof PART_KINDS)[number]

export const PART_KIND_LABELS: Record<PartKind, string> = {
  equipment: 'Equipment',
  consumable: 'Consumable',
}

export interface PartDef {
  id: string
  name: string
  size_variant: PartVariant
  kind: PartKind
  /** Owned quantity. Changed only through the adjustment log (layout_part_adjust). */
  qty_owned: number
  photo_url: string | null
  notes: string | null
  active: boolean
}

/** Create / edit a part. Owned quantity is not in here: it changes only by an adjustment with a reason. */
export const PartInputSchema = z.object({
  name: z.string().trim().min(1, 'Name is needed').max(120),
  size_variant: z.enum(PART_VARIANTS),
  kind: z.enum(PART_KINDS).default('equipment'),
  photo_url: z.string().regex(/^https:\/\//, 'Photo must be a secure link').nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  active: z.boolean(),
})
export type PartInput = z.infer<typeof PartInputSchema>

/** Adjust owned quantity: a change (+ or −) and the reason. Zero is not a change. */
export const PartAdjustSchema = z.object({
  delta: z.number().int().min(-9999, 'Too large').max(9999, 'Too large'),
  reason: z.string().trim().min(3, 'Say why (at least 3 letters)').max(200),
}).refine((d) => d.delta !== 0, { message: 'The change cannot be zero', path: ['delta'] })
export type PartAdjustInput = z.infer<typeof PartAdjustSchema>

/** Starter parts from the brief. "Load starter parts" adds the ones that are not there yet, with 0 owned. */
export interface StarterPart {
  name: string
  size_variant: PartVariant
  kind: PartKind
  notes?: string
}

export const STARTER_PARTS: StarterPart[] = [
  { name: 'Rack stand (2 m)', size_variant: 'none', kind: 'equipment' },
  { name: 'Rack stand – 1m', size_variant: 'none', kind: 'equipment' },
  { name: 'Pegboard panel – regular', size_variant: 'regular', kind: 'equipment' },
  { name: 'Pegboard panel – wide', size_variant: 'wide', kind: 'equipment' },
  { name: 'Bottom small panel – regular', size_variant: 'regular', kind: 'equipment' },
  { name: 'Bottom small panel – wide', size_variant: 'wide', kind: 'equipment' },
  { name: 'Base board – regular', size_variant: 'regular', kind: 'equipment' },
  { name: 'Base board – wide', size_variant: 'wide', kind: 'equipment' },
  { name: 'Top logo display board – regular', size_variant: 'regular', kind: 'equipment' },
  { name: 'Top logo display board – wide', size_variant: 'wide', kind: 'equipment' },
  { name: 'Light rail – regular', size_variant: 'regular', kind: 'equipment' },
  { name: 'Light rail – wide', size_variant: 'wide', kind: 'equipment' },
  { name: 'Bulb', size_variant: 'none', kind: 'equipment' },
  { name: 'Hook – medium', size_variant: 'none', kind: 'equipment' },
  { name: 'Hook – short', size_variant: 'none', kind: 'equipment' },
  { name: 'Foamboard', size_variant: 'none', kind: 'equipment' },
  { name: 'Extension cord', size_variant: 'none', kind: 'equipment' },
  // Counter (Table) parts.
  { name: 'Patch machine', size_variant: 'none', kind: 'equipment' },
  { name: 'Patches display board', size_variant: 'none', kind: 'equipment', notes: '"Pick Your Patch!" board with tray' },
  { name: 'Ziplock bags', size_variant: 'none', kind: 'consumable', notes: 'Counted in packs' },
  { name: 'Card terminal', size_variant: 'none', kind: 'equipment' },
  { name: 'QR display', size_variant: 'none', kind: 'equipment' },
  { name: 'Company phone', size_variant: 'none', kind: 'equipment' },
  { name: 'Fake leg (sock display)', size_variant: 'none', kind: 'equipment' },
  { name: 'Patches (24 designs)', size_variant: 'none', kind: 'consumable' },
  { name: 'Free socks', size_variant: 'none', kind: 'consumable', notes: 'Counted in packs' },
]

/** Name the checklist uses for the hook part of a hook type (hooks are counted as these). */
export const HOOK_PART_NAME: Record<HookType, string> = {
  medium: 'Hook – medium',
  short: 'Hook – short',
}

/** Key used to match a part by name: trimmed, single spaces, case ignored. */
export function partNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}
