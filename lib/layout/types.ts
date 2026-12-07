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

/** A fixture in the library (layout_fixtures row, as the app reads it). */
export interface FixtureDef {
  id: string
  name: string
  width: number
  depth: number
  unit: LayoutUnit
  /** Optional height in the fixture's unit (null = default by name, see heights.ts). */
  height: number | null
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
  /** true = pairs split evenly: capacity ÷ colours (rounded down). false = typed in `pairs`. */
  auto_pairs: boolean
  pairs: Record<string, number>
  /** Patches are listed with no count, as on the POS. */
  patches: boolean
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
}

export const DEFAULT_LAYOUT_CONTENT: LayoutContent = {
  booth: { width: 7, depth: 7, unit: 'm' },
  cell: { size: 0.5, unit: 'm' },
  backup_multiplier: 1,
  items: [],
  zones: [],
}
