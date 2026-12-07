// Event Layout Builder — grid maths. Pure: no React, no I/O.
//
// Everything is in whole grid cells. Real measures (m, ft, cm) are converted
// to metres, then divided by the cell size and rounded UP to a whole cell, so
// a fixture never takes less room than it really needs.
// Example: 7 × 7 m booth, 0.5 m cells → 14 × 14 cells.

import { MAX_GRID_CELLS, type CellUnit, type FixtureDef, type LayoutContent, type LayoutUnit, type PlacedFixture } from './types'

const METRES_PER_UNIT: Record<CellUnit, number> = { m: 1, ft: 0.3048, cm: 0.01 }

/** Tolerance so 10 ft ÷ 1 ft (10.000000000000002) does not round up to 11. */
const EPS = 1e-6

export function cellSizeMetres(cell: { size: number; unit: CellUnit }): number {
  return cell.size * METRES_PER_UNIT[cell.unit]
}

/** Converts a measure to cells, rounded up to a whole cell (at least 1). "cells" is taken as is. */
export function measureToCells(value: number, unit: LayoutUnit, cell: { size: number; unit: CellUnit }): number {
  if (!(value > 0)) return 1
  if (unit === 'cells') return Math.max(1, Math.ceil(value - EPS))
  const cells = (value * METRES_PER_UNIT[unit]) / cellSizeMetres(cell)
  return Math.max(1, Math.ceil(cells - EPS))
}

/** The booth grid in cells. */
export function gridSize(content: Pick<LayoutContent, 'booth' | 'cell'>): { w: number; h: number } {
  return {
    w: measureToCells(content.booth.width, content.booth.unit, content.cell),
    h: measureToCells(content.booth.depth, content.booth.unit, content.cell),
  }
}

/** True when the booth fits the canvas limit (see MAX_GRID_CELLS). */
export function gridTooLarge(grid: { w: number; h: number }): boolean {
  return grid.w > MAX_GRID_CELLS || grid.h > MAX_GRID_CELLS
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Footprint of a fixture in cells after rotation (90° swaps width and depth). */
export function footprint(def: Pick<FixtureDef, 'width' | 'depth' | 'unit'>, rotation: 0 | 90, cell: { size: number; unit: CellUnit }): { w: number; h: number } {
  const w = measureToCells(def.width, def.unit, cell)
  const h = measureToCells(def.depth, def.unit, cell)
  return rotation === 90 ? { w: h, h: w } : { w, h }
}

export function rectOf(item: Pick<PlacedFixture, 'x' | 'y' | 'rotation'>, def: Pick<FixtureDef, 'width' | 'depth' | 'unit'>, cell: { size: number; unit: CellUnit }): Rect {
  const fp = footprint(def, item.rotation, cell)
  return { x: item.x, y: item.y, w: fp.w, h: fp.h }
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

export function insideGrid(r: Rect, grid: { w: number; h: number }): boolean {
  return r.x >= 0 && r.y >= 0 && r.x + r.w <= grid.w && r.y + r.h <= grid.h
}

/** A spot is free when it is inside the booth and touches no other fixture. */
export function canPlace(r: Rect, grid: { w: number; h: number }, others: Rect[]): boolean {
  return insideGrid(r, grid) && others.every((o) => !overlaps(r, o))
}

/**
 * First free top-left spot (row by row) for a fixture of size w × h, or null
 * when the booth is full. Used by "Place" and "Duplicate".
 */
export function firstFreeSpot(w: number, h: number, grid: { w: number; h: number }, others: Rect[]): { x: number; y: number } | null {
  for (let y = 0; y + h <= grid.h; y++) {
    for (let x = 0; x + w <= grid.w; x++) {
      if (canPlace({ x, y, w, h }, grid, others)) return { x, y }
    }
  }
  return null
}
