// Event Layout Builder — shared types and constants. Pure: safe on client and server.

export const LAYOUT_UNITS = ['m', 'ft', 'cm', 'cells'] as const
export type LayoutUnit = (typeof LAYOUT_UNITS)[number]

/** Units a grid cell can be measured in (a cell is never "cells"). */
export const CELL_UNITS = ['m', 'ft', 'cm'] as const
export type CellUnit = (typeof CELL_UNITS)[number]

export const LAYOUT_UNIT_LABELS: Record<LayoutUnit, string> = {
  m: 'metres',
  ft: 'feet',
  cm: 'centimetres',
  cells: 'grid squares',
}

/** Product types a fixture can carry. Same keys as products.category. */
export const PRODUCT_TYPES = ['ankle', 'half', 'crew', 'no_show', 'kids', 'muslimah', 'design'] as const
export type LayoutProductType = (typeof PRODUCT_TYPES)[number]

export const PRODUCT_TYPE_LABELS: Record<LayoutProductType, string> = {
  ankle: 'Ankle',
  half: 'Half',
  crew: 'Crew',
  no_show: 'No Show',
  kids: 'Kids',
  muslimah: 'Muslimah',
  design: 'Design',
}

/** Grid limit per side. Keeps the canvas usable on a phone. */
export const MAX_GRID_CELLS = 120

export interface Accessory {
  item: string
  qty: number
}

/**
 * 3D style of a fixture: a plain box, a pegboard rack built from its recipe, the event Table
 * (counter), a spinning wheel or a drop ball.
 */
export const FIXTURE_STYLES = ['box', 'pegboard', 'counter', 'wheel', 'dropball'] as const
export type FixtureStyle = (typeof FIXTURE_STYLES)[number]

/** Styles that always hold no sock stock. The Stock box is a box, so it uses the no_stock flag instead. */
const NO_STOCK_STYLES: readonly FixtureStyle[] = ['counter', 'wheel', 'dropball']

/**
 * True for a fixture that holds no sock stock: no pairs, no colours, and it is left out of the
 * stock list, Auto colours and backup maths. Used everywhere that decides "is this stock?".
 */
export function holdsNoStock(def: { style?: FixtureStyle; no_stock?: boolean }): boolean {
  return def.no_stock === true || (def.style !== undefined && NO_STOCK_STYLES.includes(def.style))
}

/** Role of a recipe line: the stand, the pegboard panel (hooks are counted from it), or anything else. */
export const RECIPE_ROLES = ['stand', 'pegboard', 'other'] as const
export type RecipeRole = (typeof RECIPE_ROLES)[number]

/** One line of a fixture recipe: part × qty for one copy of the fixture. */
export interface RecipeLine {
  part_id: string
  qty: number
  role: RecipeRole
  /** Optional line: left out of a placed fixture when its option is off (see PlacedFixture.bring_patch_machines). */
  optional?: boolean
}

/** Hooks: how many per pegboard panel, and which hook part they are (Medium or Short). */
export const HOOKS_PER_BOARD_OPTIONS = [6, 7] as const
export type HooksPerBoard = (typeof HOOKS_PER_BOARD_OPTIONS)[number]
export const DEFAULT_HOOKS_PER_BOARD: HooksPerBoard = 6

export const HOOK_TYPES = ['medium', 'short'] as const
export type HookType = (typeof HOOK_TYPES)[number]
export const DEFAULT_HOOK_TYPE: HookType = 'medium'
export const HOOK_TYPE_LABELS: Record<HookType, string> = { medium: 'Medium', short: 'Short' }

/** Stock panels on a pegboard rack whose recipe has 4 or more panels: 3 by default, 4 optional (see PlacedFixture.panels). */
export const RACK_PANEL_OPTIONS = [3, 4] as const
export type RackPanelCount = (typeof RACK_PANEL_OPTIONS)[number]

/** A part used on the booth but not tied to a fixture (e.g. foamboard, extension cord). */
export interface LayoutExtra {
  part_id: string
  qty: number
}

/** A fixture in the library (layout_fixtures row, as the app reads it). */
export interface FixtureDef {
  id: string
  name: string
  width: number
  depth: number
  unit: LayoutUnit
  /** Optional height in the fixture's unit (null = default by name, see heights.ts). */
  height: number | null
  /** 3D style. Missing = box (older rows and test data). */
  style?: FixtureStyle
  /** Optional top board image for a rack (the XOCKS logo, for example). */
  top_image_url?: string | null
  /** A display prop that holds no sock stock (see holdsNoStock). Missing = false. */
  no_stock?: boolean
  /** Recipe: parts for one copy of the fixture. Missing = no recipe (display_capacity is the fallback). */
  recipe?: RecipeLine[]
  quantity_owned: number
  display_capacity: number
  color: string | null
  photo_url: string | null
  notes: string | null
  active: boolean
  accessories: Accessory[]
}

/** A fixture placed on the grid. Coordinates are cells from the top-left corner. */
export interface PlacedFixture {
  id: string
  fixture_id: string
  x: number
  y: number
  rotation: 0 | 90
  /** Product types chosen for this fixture. */
  types: LayoutProductType[]
  /** Colours (products.id) chosen for this fixture. */
  product_ids: string[]
  /**
   * Not pegboard racks: true = pairs split evenly (capacity ÷ colours, rounded down), false = typed in `pairs`.
   * Pegboard racks use `hooks`; these two are only read from older layouts (converted on read).
   */
  auto_pairs?: boolean
  pairs?: Record<string, number>
  /**
   * Pegboard racks only: whole hooks per colour (products.id → hooks). Pairs = hooks × pairs per hook.
   * Missing = an older layout, converted from `pairs` on read (see rack-hooks.ts).
   */
  hooks?: Record<string, number>
  /** Patches are listed with no count, as on the POS. */
  patches: boolean
  /**
   * Stock box only (see isStackable in stacks.ts): how many boxes are stacked on top of each other
   * in this one place, 1–6. Missing = 1. Counts as that many Stock boxes in used vs owned, the stock
   * boxes' parts and the 3D view. Stripped on save for any other fixture.
   */
  stack?: number
  /** Per-fixture override of the layout's hooks per board (null / missing = layout default). */
  hooks_per_board?: HooksPerBoard | null
  /** Per-fixture override of the layout's hook type (null / missing = layout default). */
  hook_type?: HookType | null
  /**
   * Counter (Table) only: bring the optional patch machines. Missing or true = on.
   * Off drops the recipe's optional lines from the parts list and the checklist.
   */
  bring_patch_machines?: boolean
  /**
   * Pegboard racks whose recipe has 4 or more panels only: the stock panels (from the top). Missing = 3;
   * 4 = the optional 4th panel is used too. Hooks are counted from it (rack-hooks.ts rackPanels). Stripped on
   * save for any other fixture.
   */
  panels?: RackPanelCount
  /**
   * Pegboard racks only: the board each colour hangs on, by products.id. 1 = the top
   * board. A colour with no entry (or a missing map, as in older layouts) is "Any board".
   * Used by the 3D view and the hook warnings; it never changes the stock totals.
   */
  boards?: Record<string, number>
  /**
   * Pegboard racks only: Auto = colours and hooks are filled from the latest sales (lib/layout/auto-colours.ts);
   * Manual = left alone until "Back to auto". Missing = Manual when the rack has colours, else Auto (colour-mode.ts).
   */
  colour_mode?: 'auto' | 'manual'
}

/** Free-text label / zone on the grid. Zones never block fixtures. */
export interface LayoutZone {
  id: string
  label: string
  x: number
  y: number
  w: number
  h: number
}

/** Everything the layout is, except its fixtures library. This is what gets versioned. */
export interface LayoutContent {
  booth: { width: number; depth: number; unit: LayoutUnit }
  cell: { size: number; unit: CellUnit }
  backup_multiplier: number
  items: PlacedFixture[]
  zones: LayoutZone[]
  /** Layout default hooks per pegboard panel. Missing = 6 (see layoutHooks in hooks.ts). */
  hooks_per_board?: HooksPerBoard
  /** Layout default hook type. Missing = medium. */
  hook_type?: HookType
  /** Parts not tied to a fixture. Missing = none. */
  extras?: LayoutExtra[]
  /**
   * Checklist amounts for this event, by part id: "Bring N" instead of the recipe amount.
   * Missing = every line uses its recipe amount. Saved as a normal layout version (see pack-overrides.ts).
   */
  pack_overrides?: Record<string, PackOverride>
}

/** One checklist amount override. qty 0 = not bringing (the line is hidden from the packing stages). */
export interface PackOverride {
  qty: number
  reason: string
  /** Who set it and when (stamped by the server on save; null on a client draft). */
  by: string | null
  at: string | null
}

export const DEFAULT_LAYOUT_CONTENT: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: { size: 0.5, unit: 'm' },
  backup_multiplier: 1,
  items: [],
  zones: [],
  hooks_per_board: DEFAULT_HOOKS_PER_BOARD,
  hook_type: DEFAULT_HOOK_TYPE,
  extras: [],
}
