// Event Layout Builder — pegboard racks in the 3D view: placement, faces and the parts
// the scene draws. Pure: no three.js, no React, no I/O.
//
// racks.ts describes a rack in a local frame: x along the front (0..width), z depth
// (0..depth, the pegboard face at z = depth), y up from 0. This file places that frame
// on the floor. It only rotates the frame (never mirrors it), so the left stand stays
// on the left. Stands are chosen by the same runs that feed the parts list
// (findStandRuns / standSides), so the picture and the checklist agree.
import { allocateHooks, boardCountFor, boardOf, type BoardColour } from './boards'
import { cellSizeMetres } from './geometry'
import { DEFAULT_HOOK_PAIRS, itemHooks, layoutHooks, pairsPerHook, type HookPairs } from './hooks'
import { planPairsFor } from './outputs'
import {
  PEG,
  findStandRuns,
  pegboardGeometry,
  pegboardSpecFor,
  rackInputs,
  standSides,
  type PegBox,
  type PegPoint,
} from './racks'
import type { ColourRef, Edge, SceneBox } from './scene3d'
import type { FixtureDef, LayoutContent, RecipeLine } from './types'

/** Spacing of the holes on a pegboard face, metres. A light pattern, not the real 25 mm pitch. */
export const PEG_HOLE_PITCH_M = 0.05
/** Spacing of the slots on a stand, metres. */
export const PEG_SLOT_PITCH_M = 0.05
/** Where a sock card hangs, in front of the board (local z, beyond the hook pin's tip). */
const CARD_OUT_M = 0.035
/** Hook pins stick out this far from the board face (local z, pin centre). */
export const PEG_HOOK_OUT_M = 0.012

/** The fixture fields the 3D view reads. Recipe lines may carry a part name (public view). */
export type PegFixture = Pick<FixtureDef, 'id' | 'name' | 'width' | 'depth' | 'unit' | 'height' | 'color' | 'style' | 'top_image_url'> & {
  recipe?: (RecipeLine & { part_name?: string })[]
  /** Display capacity (pairs), the fallback when a rack has no recipe. Missing = 0. */
  display_capacity?: number
}

/** A pegboard rack ready to draw. x, z: centre on the floor (scene metres). */
export interface PegRack {
  id: string
  name: string
  x: number
  z: number
  /** Rotation about y (radians) that turns local +z into the face normal. */
  theta: number
  /** Local width (along the front) and depth, metres. */
  width: number
  depth: number
  height: number
  tall: boolean
  hooksPerBoard: number
  /** Local boxes. Stands are already filtered to the ones drawn. */
  boxes: PegBox[]
  hooks: PegPoint[]
  bulbs: PegPoint[]
  /** Colours shown on this rack, in the order chosen (only those with pairs that fit). */
  skus: SceneBox['skus']
  /** The colour on each hook, aligned with `hooks`. null = an empty hook (only the hook is drawn). */
  hookSkus: (ColourRef | null)[]
  topImageUrl: string | null
}

const OUTWARD: Record<Edge, { x: number; z: number }> = {
  north: { x: 0, z: -1 },
  south: { x: 0, z: 1 },
  east: { x: 1, z: 0 },
  west: { x: -1, z: 0 },
}

/**
 * The outward normal of a rack's pegboard face. A rotation-0 rack (front along x)
 * faces along z; a rotation-90 rack faces along x. The sign follows the booth's front
 * edge when that axis matches, otherwise it is +.
 */
export function pegFacing(rotation: 0 | 90, front: Edge): { x: number; z: number } {
  const o = OUTWARD[front]
  if (rotation === 0) return { x: 0, z: o.z < 0 ? -1 : 1 }
  return { x: o.x < 0 ? -1 : 1, z: 0 }
}

/** Rotation about y that turns local +z into the face normal (three.js rotation.y). */
export function pegTheta(face: { x: number; z: number }): number {
  return Math.atan2(face.x, face.z)
}

/**
 * True when local +x points against the run direction, so the run's right stand is
 * the local left stand. Run order: left to right (rotation 0, world +x) and top to
 * bottom (rotation 90, world +z). Local +x maps to world -x when face.z < 0 (rotation 0),
 * and to world -z when face.x > 0 (rotation 90).
 */
export function pegFlipped(rotation: 0 | 90, face: { x: number; z: number }): boolean {
  return rotation === 0 ? face.z < 0 : face.x > 0
}

/** Which local stands to draw, from the run sides (drawLeft / drawRight in run order). */
export function pegLocalStands(sides: { drawLeft: boolean; drawRight: boolean }, flipped: boolean): { left: boolean; right: boolean } {
  return flipped ? { left: sides.drawRight, right: sides.drawLeft } : { left: sides.drawLeft, right: sides.drawRight }
}

/** Hole centres on a pegboard face (local), on a centred grid. */
export function pegHolePoints(box: Pick<PegBox, 'x0' | 'x1' | 'y0' | 'y1' | 'z1'>, pitch: number): PegPoint[] {
  const nx = Math.floor((box.x1 - box.x0) / pitch)
  const ny = Math.floor((box.y1 - box.y0) / pitch)
  const cx = (box.x0 + box.x1) / 2
  const cy = (box.y0 + box.y1) / 2
  const out: PegPoint[] = []
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      out.push({ x: cx + (i - (nx - 1) / 2) * pitch, y: cy + (j - (ny - 1) / 2) * pitch, z: box.z1 + 0.001 })
    }
  }
  return out
}

/** Heights of the slots on a stand (local y), from the base up. */
export function standSlotYs(box: Pick<PegBox, 'y0' | 'y1'>, pitch: number): number[] {
  const out: number[] = []
  for (let y = box.y0 + pitch; y < box.y1 - pitch / 2; y += pitch) out.push(y)
  return out
}

/** Centre of a sock card hung from a hook: its top edge sits at the hook. */
export function pegCardCentre(hook: PegPoint, size: number, depth: number): PegPoint {
  return { x: hook.x, y: hook.y - size / 2, z: depth + CARD_OUT_M }
}

/** One card size for every rack: the largest that fits between hooks and on a panel. */
export function pegCardSize(racks: Pick<PegRack, 'width' | 'hooksPerBoard' | 'boxes'>[]): number {
  let size = 0.13
  for (const r of racks) {
    if (r.hooksPerBoard > 0) size = Math.min(size, ((r.width - 2 * PEG.stand) / r.hooksPerBoard) * 0.82)
    const panel = r.boxes.find((b) => b.kind === 'pegboard')
    if (panel) size = Math.min(size, (panel.y1 - panel.y0) * 0.7)
  }
  return Math.max(0.03, size)
}

/**
 * The pegboard racks in the layout, placed on the floor. Racks that are not
 * pegboard style, or that have no drawn box, are left out (box fixtures are drawn as before).
 */
export function buildPegRacks(args: {
  content: LayoutContent
  fixtures: PegFixture[]
  boxes: SceneBox[]
  front: Edge
  /** Part names by id (admin view: the parts list). Missing ids fall back to recipe part names. */
  partNames: Record<string, string>
  /** Colours on the layout (category and SKU). Needed to place each colour on its hooks. */
  colours?: ColourRef[]
  /** Pairs per hook settings. Missing = code defaults. */
  hookPairs?: HookPairs
}): PegRack[] {
  const { content, fixtures, boxes, front } = args
  const colourById = new Map<string, ColourRef>((args.colours ?? []).map((c) => [c.id, c]))
  const categoryOf = (pid: string) => colourById.get(pid)?.category ?? 'other'
  const hookPairs = args.hookPairs ?? DEFAULT_HOOK_PAIRS
  const cellM = cellSizeMetres(content.cell)
  const defById = new Map<string, PegFixture>(fixtures.map((f) => [f.id, f] as [string, PegFixture]))
  const boxById = new Map<string, SceneBox>(boxes.map((b) => [b.id, b] as [string, SceneBox]))
  const recipeNames = new Map<string, string>()
  for (const f of fixtures) {
    for (const l of f.recipe ?? []) if (l.part_name) recipeNames.set(l.part_id, l.part_name)
  }
  const partName = (id: string) => args.partNames[id] ?? recipeNames.get(id) ?? ''

  // The same stand runs as the parts list (checklist), so the drawn stands match the counts.
  const racks = rackInputs(content, fixtures as FixtureDef[], cellM)
  const sides = standSides(racks, findStandRuns(racks))
  const defaults = layoutHooks(content)

  const out: PegRack[] = []
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    const box = boxById.get(item.id)
    if (!def || !box || def.style !== 'pegboard') continue

    const face = pegFacing(item.rotation, front)
    const flipped = pegFlipped(item.rotation, face)
    // The scene box is already turned: width along x for rotation 0, along z for rotation 90.
    const width = item.rotation === 0 ? box.w : box.d
    const depth = item.rotation === 0 ? box.d : box.w
    const hooksPerBoard = itemHooks(item, defaults).perBoard
    const spec = {
      ...pegboardSpecFor({ def, cellMetres: cellM, hooksPerBoard, partName }),
      frontWidth: width,
      depth,
      height: box.h,
    }
    const geo = pegboardGeometry(spec)
    const drawn = pegLocalStands(sides.get(item.id) ?? { drawLeft: true, drawRight: true }, flipped)
    const kept = geo.boxes.filter((b) => b.kind !== 'stand' || (b.side === 'left' ? drawn.left : drawn.right))

    // Each colour goes on the hooks its pairs need: pinned boards first, then Any board from the top.
    // Only the Plan's pairs are shown, so no colour or pair appears here that the Plan does not have.
    const hooksNow = itemHooks(item, defaults)
    const planned = planPairsFor(item, { display_capacity: def.display_capacity ?? 0, recipe: def.recipe }, defaults, hookPairs, categoryOf)
    const boardCount = boardCountFor(def, cellM)
    const placed: BoardColour[] = item.product_ids.filter((pid) => colourById.has(pid)).map((pid) => ({
      id: pid,
      pairs: planned[pid] ?? 0,
      perHook: pairsPerHook(hooksNow.type, categoryOf(pid), hookPairs),
      board: boardOf(item, pid, boardCount),
    }))
    const allocation = allocateHooks({ panels: geo.panelCount, perBoard: hooksPerBoard, colours: placed })
    const hookSkus = geo.hooks.map((_, k) => {
      const pid = allocation.hooks[k]
      return pid ? colourById.get(pid) ?? null : null
    })
    const shownSkus = placed
      .filter((c) => (allocation.shown[c.id] ?? 0) > 0)
      .map((c) => colourById.get(c.id) as ColourRef)

    out.push({
      id: item.id,
      name: def.name,
      x: box.x,
      z: box.z,
      theta: pegTheta(face),
      width,
      depth,
      height: box.h,
      tall: geo.tall,
      hooksPerBoard,
      boxes: kept,
      hooks: geo.hooks,
      bulbs: geo.bulbs,
      skus: shownSkus,
      hookSkus,
      topImageUrl: def.top_image_url ?? null,
    })
  }
  return out
}
