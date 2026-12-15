// Event Layout Builder — 3D view model. Pure: no three.js, no React, no I/O.
//
// Turns the saved layout content into plain numbers the 3D view draws: the
// floor (true booth size in metres), every fixture as a box on its footprint,
// zones on the floor, the entrance, which booth edge is the front, and the
// three camera presets (Top, Front, Corner).
//
// World axes: x runs left→right across the plan, z runs top→bottom down the
// plan (so plan-top is the back, "north"). The floor is centred on (0, 0).
// Each grid cell is stretched to the true booth size, so the floor is exact:
// a cell can differ from the real cell size by at most one cell over the booth.

import { cellSizeMetres, gridSize, rectOf } from './geometry'
import { fixtureHeightMetres, defaultFor, metresPerUnit } from './heights'
import { rackHeightMetres } from './racks'
import { counterHeightMetres } from './counter-view'
import { propHeightMetres, propKindOf } from './special-view'
import { stackHeight, stackOf } from './stacks'
import type { FixtureDef, LayoutContent, PlacedFixture } from './types'

export type Edge = 'north' | 'south' | 'east' | 'west'

export interface ColourRef {
  id: string
  sku: string
  image_url: string | null
  /** Product type (ankle, crew, …). Needed for pairs per hook on a pegboard rack. */
  category?: string | null
}

export interface SceneBox {
  id: string
  name: string
  /** Box centre on the floor, metres. */
  x: number
  z: number
  /** Footprint, metres (after rotation). */
  w: number
  d: number
  /** Height of one box, metres. */
  h: number
  /** Boxes stacked on top of each other (Stock box only; 1 otherwise). The stack is `stack × h` tall. */
  stack: number
  /** Library colour (or a neutral grey). */
  color: string
  heightIsDefault: boolean
  /** Where sock photos go on this fixture. */
  photoKind: 'top' | 'front'
  /** The SKUs assigned to this fixture, in the order chosen. */
  skus: ColourRef[]
  patches: boolean
}

export interface SceneZone {
  id: string
  label: string
  x: number
  z: number
  w: number
  d: number
  entrance: boolean
}

export interface CameraPreset {
  position: [number, number, number]
  target: [number, number, number]
}

export interface Scene3DModel {
  /** Booth floor, metres. */
  width: number
  depth: number
  /** Grid cells, and the stretched cell size in metres along each axis. */
  grid: { w: number; h: number }
  cellX: number
  cellZ: number
  boxes: SceneBox[]
  zones: SceneZone[]
  entrance: { x: number; z: number } | null
  /** The booth edge the cameras call the front. */
  front: Edge
  /** Tallest box, metres (0 when empty). */
  maxHeight: number
  cameras: { top: CameraPreset; front: CameraPreset; corner: CameraPreset }
  /** Fit: the distance and target that frame the whole booth from the current angle. */
  fit: { distance: number; target: [number, number, number] }
}

const ENTRANCE_PATTERN = /\bentrance\b/i
const NEUTRAL = '#E5E7EB'
const FIELD_OF_VIEW_HALF_TAN = Math.tan((40 * Math.PI) / 360)

/** Which edge a point sits nearest to, measured on the floor. */
export function nearestEdge(x: number, z: number, width: number, depth: number): Edge {
  const d = { north: z, south: depth - z, west: x, east: width - x }
  let best: Edge = 'north'
  for (const e of ['south', 'west', 'east'] as Edge[]) if (d[e] < d[best]) best = e
  return best
}

function outward(e: Edge): { x: number; z: number } {
  return e === 'north' ? { x: 0, z: -1 } : e === 'south' ? { x: 0, z: 1 } : e === 'west' ? { x: -1, z: 0 } : { x: 1, z: 0 }
}

/** The side-step that turns a front view into a corner view (to the right of the front). */
function sideOf(e: Edge): { x: number; z: number } {
  return e === 'north' || e === 'south' ? { x: 1, z: 0 } : { x: 0, z: 1 }
}

export function buildScene3D(
  content: LayoutContent,
  fixtures: Pick<FixtureDef, 'id' | 'name' | 'width' | 'depth' | 'unit' | 'height' | 'color' | 'style'>[],
  colours: ColourRef[],
): Scene3DModel {
  const cellM = cellSizeMetres(content.cell)
  const grid = gridSize(content)
  const width = content.booth.width * metresPerUnit(content.booth.unit, cellM)
  const depth = content.booth.depth * metresPerUnit(content.booth.unit, cellM)
  const cellX = width / grid.w
  const cellZ = depth / grid.h
  const defById = new Map(fixtures.map((f) => [f.id, f]))
  const colourById = new Map(colours.map((c) => [c.id, c]))

  const zones: SceneZone[] = content.zones.map((z) => ({
    id: z.id,
    label: z.label,
    w: z.w * cellX,
    d: z.h * cellZ,
    x: (z.x + z.w / 2) * cellX - width / 2,
    z: (z.y + z.h / 2) * cellZ - depth / 2,
    entrance: ENTRANCE_PATTERN.test(z.label),
  }))
  const firstEntrance = zones.find((z) => z.entrance) ?? null
  const entrance = firstEntrance ? { x: firstEntrance.x, z: firstEntrance.z } : null
  // The entrance zone sits on the floor (centred on 0, 0); shift back to plan
  // coordinates (top-left corner = 0, 0) to find its nearest booth edge.
  const front: Edge = firstEntrance
    ? nearestEdge(firstEntrance.x + width / 2, firstEntrance.z + depth / 2, width, depth)
    : 'south'

  const boxes: SceneBox[] = []
  for (const item of content.items as PlacedFixture[]) {
    const def = defById.get(item.fixture_id)
    if (!def) continue
    const r = rectOf(item, def, content.cell)
    // Pegboard racks use the pegboard model's height (racks.ts), so the rack, its label and the camera agree.
    const h = def.style === 'pegboard'
      ? { metres: rackHeightMetres(def, cellM), isDefault: !(def.height != null && def.height > 0) }
      : def.style === 'counter'
        ? { metres: counterHeightMetres(def, cellM), isDefault: !(def.height != null && def.height > 0) }
        : propKindOf(def.style)
          ? { metres: propHeightMetres(def, cellM), isDefault: !(def.height != null && def.height > 0) }
          : fixtureHeightMetres(def, cellM)
    const name = def.name
    const skus = item.product_ids.map((pid) => colourById.get(pid)).filter((c): c is ColourRef => Boolean(c))
    boxes.push({
      id: item.id,
      name,
      x: (r.x + r.w / 2) * cellX - width / 2,
      z: (r.y + r.h / 2) * cellZ - depth / 2,
      w: r.w * cellX,
      d: r.h * cellZ,
      h: h.metres,
      stack: stackOf(item, def),
      color: def.color ?? NEUTRAL,
      heightIsDefault: h.isDefault,
      photoKind: defaultFor(name).kind,
      skus,
      patches: item.patches,
    })
  }

  // A stack is as tall as all its boxes, so the camera frames the whole stack.
  const maxHeight = boxes.reduce((m, b) => Math.max(m, stackHeight(b.h, b.stack)), 0)
  const size = Math.max(width, depth, maxHeight, 1)
  const dist = (size / 2 / FIELD_OF_VIEW_HALF_TAN) * 1.15
  const n = outward(front)
  const s = sideOf(front)
  const lookAt: [number, number, number] = [0, Math.min(maxHeight, size) * 0.25, 0]
  const cameras = {
    // A hair off straight down, so the view has an "up" and plan-top stays at the top of the screen.
    top: { position: [0, dist * 1.15, dist * 0.02] as [number, number, number], target: [0, 0, 0] as [number, number, number] },
    front: { position: [n.x * dist, dist * 0.45, n.z * dist] as [number, number, number], target: lookAt },
    corner: {
      position: [(n.x + s.x) * dist * 0.72, dist * 0.8, (n.z + s.z) * dist * 0.72] as [number, number, number],
      target: lookAt,
    },
  }

  return {
    width,
    depth,
    grid,
    cellX,
    cellZ,
    boxes,
    zones,
    entrance,
    front,
    maxHeight,
    cameras,
    fit: { distance: dist, target: lookAt },
  }
}
