// Event Layout Builder — fixture library input (create / edit). Pure.
import { z } from 'zod'
import { FIXTURE_STYLES, LAYOUT_UNITS } from './types'

export const FixtureInputSchema = z.object({
  name: z.string().trim().min(1, 'Name is needed').max(80),
  width: z.number().finite().gt(0, 'Width must be more than 0').max(500),
  depth: z.number().finite().gt(0, 'Depth must be more than 0').max(500),
  unit: z.enum(LAYOUT_UNITS),
  // Optional. null clears it (default height); omitted leaves the stored value alone.
  height: z.number().finite().gt(0, 'Height must be more than 0').max(500).nullable().optional(),
  quantity_owned: z.number().int().min(0).max(9999),
  display_capacity: z.number().int().min(0, 'Capacity cannot be negative').max(100000),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Colour must look like #AABBCC').nullable(),
  notes: z.string().trim().max(500).nullable(),
  active: z.boolean(),
  accessories: z.array(z.object({
    item: z.string().trim().min(1).max(60),
    qty: z.number().int().min(1).max(9999),
  })).max(30),
  // Optional. Omitted leaves the stored value alone (the recipe has its own route).
  style: z.enum(FIXTURE_STYLES).optional(),
  top_image_url: z.string().regex(/^https:\/\//, 'Top board image must be a secure link').nullable().optional(),
})

export type FixtureInput = z.infer<typeof FixtureInputSchema>

/** A fixture row as the database wants it. */
export function fixtureRow(input: FixtureInput) {
  return {
    name: input.name,
    width: input.width,
    depth: input.depth,
    unit: input.unit,
    ...(input.height !== undefined ? { height: input.height } : {}),
    quantity_owned: input.quantity_owned,
    display_capacity: input.display_capacity,
    color: input.color,
    notes: input.notes || null,
    active: input.active,
    accessories: input.accessories,
    ...(input.style !== undefined ? { style: input.style } : {}),
    ...(input.top_image_url !== undefined ? { top_image_url: input.top_image_url } : {}),
  }
}
