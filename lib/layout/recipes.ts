// Event Layout Builder — fixture recipes. Pure: no React, no I/O.
//
// A recipe is the parts for one copy of a fixture. Exactly one line may be the
// stand (2 per rack, one each side: neighbours in a straight run share it) and
// at most one the pegboard panel (hooks are counted from it).
import { z } from 'zod'
import { RECIPE_ROLES, type RecipeLine } from './types'
import { partNameKey } from './parts'

export const RecipeInputSchema = z.object({
  lines: z.array(z.object({
    part_id: z.string().uuid(),
    qty: z.number().int().min(1, 'Quantity must be at least 1').max(999),
    role: z.enum(RECIPE_ROLES),
    optional: z.boolean().optional(),
  })).max(40),
})

/** Rule messages for a recipe. partNames maps part id → name. Empty list = valid. */
export function checkRecipe(lines: RecipeLine[], partNames: Map<string, string>): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const l of lines) {
    const name = partNames.get(l.part_id)
    if (!name) {
      errors.push('A part in this recipe is no longer in the parts library')
      continue
    }
    if (seen.has(l.part_id)) errors.push(`${name} is listed twice`)
    seen.add(l.part_id)
    if (l.role === 'stand' && l.qty !== 2) errors.push(`${name}: the stand is 2 per rack (one each side)`)
  }
  if (lines.filter((l) => l.role === 'stand').length > 1) errors.push('Only one part can be the stand')
  if (lines.filter((l) => l.role === 'pegboard').length > 1) errors.push('Only one part can be the pegboard panel')
  return errors
}

export interface StarterRecipeLine {
  part: string
  qty: number
  role: RecipeLine['role']
  optional?: boolean
}

export interface StarterRecipe {
  fixtureName: string
  /** 3D style the starter sets on the fixture. */
  style: 'pegboard' | 'counter'
  lines: StarterRecipeLine[]
}

const STANDARD_TALL = (size: 'regular' | 'wide'): StarterRecipeLine[] => [
  { part: 'Rack stand (2 m)', qty: 2, role: 'stand' },
  // 5 panels; socks hang on the top 3 by default, the 4th is optional and the 5th is always empty (rack-hooks.ts rackPanels).
  { part: `Pegboard panel – ${size}`, qty: 5, role: 'pegboard' },
  { part: `Bottom small panel – ${size}`, qty: 1, role: 'other' },
  { part: `Base board – ${size}`, qty: 1, role: 'other' },
  { part: `Top logo display board – ${size}`, qty: 1, role: 'other' },
  { part: `Light rail – ${size}`, qty: 1, role: 'other' },
  { part: 'Bulb', qty: 4, role: 'other' },
]

const STANDARD_SHORT = (size: 'regular' | 'wide'): StarterRecipeLine[] => [
  { part: 'Rack stand – 1m', qty: 2, role: 'stand' },
  { part: `Pegboard panel – ${size}`, qty: 3, role: 'pegboard' },
  // One at the bottom, one on top (the top one takes the place of a logo board).
  { part: `Bottom small panel – ${size}`, qty: 2, role: 'other' },
  { part: `Base board – ${size}`, qty: 1, role: 'other' },
]

/** Starter recipes for the four racks in the brief. Matched to fixtures by name (see starterRecipeFor). */
/**
 * The event Table: a mobile counter that holds no sock stock (display capacity 0).
 * Patch machines are optional per placed Table ("Bring patch machines"). Consumables
 * (ziplock bags, patches, free socks) are checklist lines only.
 */
const COUNTER_TABLE: StarterRecipeLine[] = [
  { part: 'Patch machine', qty: 2, role: 'other', optional: true },
  { part: 'Patches display board', qty: 1, role: 'other' },
  { part: 'Card terminal', qty: 1, role: 'other' },
  { part: 'QR display', qty: 1, role: 'other' },
  { part: 'Company phone', qty: 1, role: 'other' },
  { part: 'Fake leg (sock display)', qty: 1, role: 'other' },
  { part: 'Patches (24 designs)', qty: 24, role: 'other' },
  { part: 'Ziplock bags', qty: 1, role: 'other' },
  { part: 'Free socks', qty: 1, role: 'other' },
]

/** Starter recipes matched to fixtures by name (see starterRecipeFor). */
export const STARTER_RECIPES: StarterRecipe[] = [
  { fixtureName: 'Regular rack', style: 'pegboard', lines: STANDARD_TALL('regular') },
  { fixtureName: 'Wide rack', style: 'pegboard', lines: STANDARD_TALL('wide') },
  { fixtureName: 'Short regular rack', style: 'pegboard', lines: STANDARD_SHORT('regular') },
  { fixtureName: 'Short wide rack', style: 'pegboard', lines: STANDARD_SHORT('wide') },
  { fixtureName: 'Table', style: 'counter', lines: COUNTER_TABLE },
]

/** The starter recipe for a fixture name (case and spacing ignored), or null. */
export function starterRecipeFor(fixtureName: string): StarterRecipe | null {
  const key = partNameKey(fixtureName)
  return STARTER_RECIPES.find((r) => partNameKey(r.fixtureName) === key) ?? null
}

/**
 * Turns a starter recipe into recipe lines using the library's part ids.
 * Parts that are not in the library are returned in `missing` (nothing is guessed).
 */
export function resolveStarterLines(starter: StarterRecipe, partIdByKey: Map<string, string>): { lines: RecipeLine[]; missing: string[] } {
  const lines: RecipeLine[] = []
  const missing: string[] = []
  for (const l of starter.lines) {
    const id = partIdByKey.get(partNameKey(l.part))
    if (!id) {
      missing.push(l.part)
      continue
    }
    lines.push({ part_id: id, qty: l.qty, role: l.role, ...(l.optional ? { optional: true } : {}) })
  }
  return { lines, missing }
}
