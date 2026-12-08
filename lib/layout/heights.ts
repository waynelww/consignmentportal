// Event Layout Builder — fixture heights for the 3D view. Pure: no React, no I/O.
//
// A fixture's height is optional. When it is empty, the 3D view uses a default
// picked from the fixture's name (there is no product-type field on a fixture).
// Stored heights are in the fixture's own unit, like width and depth. For a
// grid-square fixture ("cells") the height is in squares of the event's grid
// cell; the defaults are always in metres.

import { type FixtureDef, type LayoutUnit } from './types'

const METRES_PER_UNIT: Record<Exclude<LayoutUnit, 'cells'>, number> = { m: 1, ft: 0.3048, cm: 0.01 }

export const FALLBACK_HEIGHT_M = 1.0

/** Default heights in metres, by the first name rule that matches (order matters). */
export const DEFAULT_HEIGHT_RULES: { key: string; label: string; metres: number; pattern: RegExp; kind: 'top' | 'front' }[] = [
  { key: 'banner', label: 'Banner', metres: 2.0, pattern: /\bbanner/i, kind: 'front' },
  { key: 'patch', label: 'Patch station', metres: 0.9, pattern: /\bpatch/i, kind: 'top' },
  { key: 'rack', label: 'Hanging rack', metres: 1.5, pattern: /\brack/i, kind: 'front' },
  { key: 'panel', label: 'Grid wall panel', metres: 1.8, pattern: /\b(grid|panel|wall)/i, kind: 'front' },
  { key: 'shelf', label: 'Shelf', metres: 1.2, pattern: /\bshel(f|ves)\b/i, kind: 'front' },
  { key: 'table', label: 'Table', metres: 0.75, pattern: /\btable/i, kind: 'top' },
  { key: 'bin', label: 'Bin', metres: 0.6, pattern: /\bbins?\b/i, kind: 'top' },
  { key: 'pos', label: 'POS counter', metres: 1.0, pattern: /\b(pos|counter)\b/i, kind: 'top' },
]

export interface FixtureDefault {
  key: string
  label: string
  metres: number
  /** Where sock photos go: 'top' for tables, bins and counters; 'front' for panels, racks and the rest. */
  kind: 'top' | 'front'
}

/** The default for a fixture name, or the fallback (1.0 m, front) when no rule matches. */
export function defaultFor(name: string): FixtureDefault {
  const rule = DEFAULT_HEIGHT_RULES.find((r) => r.pattern.test(name))
  if (rule) return { key: rule.key, label: rule.label, metres: rule.metres, kind: rule.kind }
  return { key: 'other', label: 'Other', metres: FALLBACK_HEIGHT_M, kind: 'front' }
}

/** Metres per unit for a real measure. Grid squares need the event's cell size in metres. */
export function metresPerUnit(unit: LayoutUnit, cellMetres: number): number {
  return unit === 'cells' ? cellMetres : METRES_PER_UNIT[unit]
}

export interface FixtureHeight {
  metres: number
  isDefault: boolean
}

/**
 * The height the 3D view uses for a fixture, in metres. A stored height wins;
 * otherwise the name default. `cellMetres` is the event's grid cell in metres
 * (only used for grid-square fixtures).
 */
export function fixtureHeightMetres(def: Pick<FixtureDef, 'name' | 'height' | 'unit'>, cellMetres: number): FixtureHeight {
  if (def.height != null && def.height > 0) {
    return { metres: def.height * metresPerUnit(def.unit, cellMetres), isDefault: false }
  }
  return { metres: defaultFor(def.name).metres, isDefault: true }
}

/**
 * The default shown on the Fixtures page, converted to the fixture's unit.
 * Grid squares show the default in metres (the cell size is per event).
 */
export function defaultHeightInUnit(name: string, unit: LayoutUnit): { value: number; unit: 'm' | 'ft' | 'cm' } {
  const metres = defaultFor(name).metres
  if (unit === 'ft') return { value: metres / METRES_PER_UNIT.ft, unit: 'ft' }
  if (unit === 'cm') return { value: metres / METRES_PER_UNIT.cm, unit: 'cm' }
  return { value: metres, unit: 'm' }
}
