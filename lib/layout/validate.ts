// Event Layout Builder — request validation and the product rule for colours.
// Pure. The API runs these on every save and restore, so the browser can
// never store a fixture outside the booth or on top of another one.

import { z } from 'zod'
import { isExcludedFromPos, isPatch, isPatchSku } from '@/lib/pos/catalog'
import { isCollabProductTitle } from '@/lib/shopify/catalogue-source'
import { gridSize, gridTooLarge, rectOf, overlaps, insideGrid, type Rect } from './geometry'
import { CELL_UNITS, HOOKS_PER_BOARD_OPTIONS, HOOK_TYPES, LAYOUT_UNITS, MAX_GRID_CELLS, PRODUCT_TYPES, type LayoutContent, type FixtureDef } from './types'
import { STACK_MAX, STACK_MIN } from './stacks'

/**
 * Products no longer sold at events, hidden from the layout builder only
 * (colour picker, Auto colours, backup). Still sold elsewhere as before.
 * 15 Dec 2026: AOS x Xocks socks and the (RM5) AOS Patch.
 */
export function isRetiredFromLayout(p: { sku: string; name: string }): boolean {
  return /\baos\b/i.test(p.name) || /^AOS|-AOS-/i.test(p.sku)
}

/** Colours a fixture can use: active Plain Series products of a sock type, never patches, collabs, Special Patches or retired products. */
export function isLayoutColour(p: { sku: string; name: string; category: string | null; is_active: boolean }): boolean {
  return p.is_active
    && !isRetiredFromLayout(p)
    && (PRODUCT_TYPES as readonly string[]).includes(p.category ?? '')
    && !isPatchSku(p.sku)
    && !isPatch(p.name)
    && !isExcludedFromPos(p.name)
    && !isCollabProductTitle(p.name)
}

const Num = z.number().finite()

const PlacedSchema = z.object({
  id: z.string().min(1).max(64),
  fixture_id: z.string().min(1).max(64),
  x: z.number().int().min(0).max(MAX_GRID_CELLS),
  y: z.number().int().min(0).max(MAX_GRID_CELLS),
  rotation: z.union([z.literal(0), z.literal(90)]),
  types: z.array(z.enum(PRODUCT_TYPES)).max(PRODUCT_TYPES.length),
  product_ids: z.array(z.string().min(1).max(64)).max(200),
  // Pegboard racks save `hooks` (whole hooks per colour). `auto_pairs` and `pairs` are for older
  // layouts and non-pegboard fixtures only (see rack-hooks.ts).
  auto_pairs: z.boolean().optional(),
  pairs: z.record(z.string().max(64), z.number().int().min(0).max(100000)).optional(),
  hooks: z.record(z.string().max(64), z.number().int().min(0).max(1000)).optional(),
  // 3 or 4 stock panels on a pegboard rack whose recipe has 4 or more (rack-hooks.ts rackPanels; missing = 3). Stripped on save for any other fixture.
  panels: z.number().int('Panels must be 3 or 4').min(3, 'Panels must be 3 or 4').max(4, 'Panels must be 3 or 4').optional(),
  patches: z.boolean(),
  hooks_per_board: z.union([z.literal(6), z.literal(7)]).nullable().optional(),
  hook_type: z.enum(HOOK_TYPES).nullable().optional(),
  bring_patch_machines: z.boolean().optional(),
  // Stock box only: boxes stacked in this place, 1–6. Any other fixture's value is stripped on save (stacks.ts).
  stack: z.number().int('Stack must be a whole number').min(STACK_MIN, 'Stack must be 1 to 6').max(STACK_MAX, 'Stack must be 1 to 6').optional(),
  colour_mode: z.enum(['auto', 'manual']).optional(),
  // Board per colour (1 = top). Missing = Any board. A board above the rack's panel count is kept and treated as Any board.
  boards: z.record(z.string().max(64), z.number().int().min(1).max(20)).optional(),
})

const ZoneSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(60),
  x: z.number().int().min(0).max(MAX_GRID_CELLS),
  y: z.number().int().min(0).max(MAX_GRID_CELLS),
  w: z.number().int().min(1).max(MAX_GRID_CELLS),
  h: z.number().int().min(1).max(MAX_GRID_CELLS),
})

export const LayoutContentSchema = z.object({
  booth: z.object({
    width: Num.gt(0).max(500),
    depth: Num.gt(0).max(500),
    unit: z.enum(LAYOUT_UNITS),
  }),
  cell: z.object({
    size: Num.gt(0).max(100),
    unit: z.enum(CELL_UNITS),
  }),
  backup_multiplier: Num.min(0).max(10),
  items: z.array(PlacedSchema).max(500),
  zones: z.array(ZoneSchema).max(200),
  hooks_per_board: z.union(HOOKS_PER_BOARD_OPTIONS.map((n) => z.literal(n))).optional(),
  hook_type: z.enum(HOOK_TYPES).optional(),
  extras: z.array(z.object({
    part_id: z.string().min(1).max(64),
    qty: z.number().int().min(1, 'Extras need at least 1').max(9999),
  })).max(100).optional(),
  // Checklist amounts. Only qty and reason come from the browser; the server stamps by and at.
  pack_overrides: z.record(z.string().min(1).max(64), z.object({
    qty: z.number().int().min(0, 'Bring at least 0').max(9999),
    reason: z.string().trim().max(300),
  })).optional(),
})

/**
 * Geometry rules: grid within the limit, every fixture inside the booth,
 * no two fixtures overlapping, zones inside the booth, every fixture id known.
 * Returns human messages; an empty list means the layout is valid.
 */
export function checkLayoutGeometry(content: LayoutContent, fixtures: Pick<FixtureDef, 'id' | 'name' | 'width' | 'depth' | 'unit'>[], lookup: { fixtureName?: (id: string) => string } = {}): string[] {
  const errors: string[] = []
  const grid = gridSize(content)
  if (gridTooLarge(grid)) {
    errors.push(`The grid would be ${grid.w} × ${grid.h} cells. The limit is ${MAX_GRID_CELLS} per side: use a bigger grid cell.`)
    return errors
  }
  const defs = new Map(fixtures.map((f) => [f.id, f]))
  const rects: { label: string; rect: Rect }[] = []
  for (const item of content.items) {
    const def = defs.get(item.fixture_id)
    const label = def?.name ?? lookup.fixtureName?.(item.fixture_id) ?? 'A fixture'
    if (!def) {
      errors.push(`${label}: this fixture is no longer in the library`)
      continue
    }
    const rect = rectOf(item, def, content.cell)
    if (!insideGrid(rect, grid)) errors.push(`${label} is outside the booth`)
    for (const other of rects) {
      if (overlaps(rect, other.rect)) errors.push(`${label} overlaps ${other.label}`)
    }
    rects.push({ label, rect })
  }
  for (const z of content.zones) {
    const r = { x: z.x, y: z.y, w: z.w, h: z.h }
    if (!insideGrid(r, grid)) errors.push(`Zone "${z.label}" is outside the booth`)
  }
  return errors
}

/** Parses and checks a layout from the request body. Returns the content or a message. */
export function parseLayoutContent(raw: unknown): { ok: true; content: LayoutContent } | { ok: false; error: string } {
  const parsed = LayoutContentSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return { ok: false, error: `Layout is not valid: ${first?.path.join('.') || 'content'} ${first?.message ?? ''}`.trim() }
  }
  return { ok: true, content: parsed.data as LayoutContent }
}
