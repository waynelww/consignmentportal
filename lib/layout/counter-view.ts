// Event Layout Builder — the event Table ("counter") in the 3D view. Pure: no three.js, no React.
//
// A mobile counter, not a display: it holds no sock stock. Modelled in a local frame:
// x along the front (0..width, left to right as the customer sees it), z depth
// (0..depth, the customer side / front is z = depth), y up from the floor (0..height).
// Like racks, pegboard.ts places this frame on the floor. Only rotations, never mirrors.
//
// Sizes are the real 4 × 2 × 3 ft Table unless the fixture has its own height.
import { metresPerUnit } from './heights'
import { cellSizeMetres } from './geometry'
import type { FixtureDef, LayoutContent } from './types'
import { pegFacing, pegTheta, type PegFixture } from './pegboard-view'
import type { Edge, SceneBox } from './scene3d'

/** Default counter height: 3 ft, in metres. */
export const COUNTER_HEIGHT_M = 0.9144

export const COUNTER = {
  /** Castor wheel: radius and height (sits on the floor). */
  wheelR: 0.03,
  wheelH: 0.03,
  /** Cabinet floor: the body stands this high on the castors. */
  body0: 0.05,
  /** Panel thickness. */
  panel: 0.02,
  /** Top board thickness. */
  top: 0.025,
  /** Fold-out wing shelf: how far it opens out from each short end, its thickness, how far below the top. */
  wing: 0.28,
  wingT: 0.02,
  wingDrop: 0.18,
  /** Cable hole: centre 100 mm in from the two edges of the back corner, diameter 60 mm. */
  holeInset: 0.1,
  holeD: 0.06,
  /** White clip / hook on the outside of a side panel. */
  clip: 0.02,
  /** Patch board (leans back) and its tray. */
  boardW: 0.5,
  boardH: 0.3,
  boardTilt: -0.26,
  trayH: 0.03,
  trayD: 0.08,
  /** Small patch board on the front-right of the top, when the Table's Patches option is on (on a tray). */
  smallBoardW: 0.2,
  smallBoardH: 0.14,
  /** Patch machine block on top. */
  machineW: 0.22,
  machineH: 0.2,
  machineD: 0.18,
  /** QR display: post height and sign size. */
  postH: 0.25,
  signS: 0.16,
} as const

/** Machines drawn at most, however many the recipe says. Keeps the phone draw light. */
export const MAX_MACHINES_DRAWN = 4

export type CounterKind =
  | 'wheel' | 'body' | 'divider' | 'shelf' | 'top' | 'wing' | 'clip' | 'hole'
  | 'sticker' | 'patch_board' | 'patch_small' | 'patch_tray' | 'qr_post' | 'qr_sign' | 'machine'

/**
 * One piece in the local frame. shape: box (unit box scaled), cyl (unit cylinder, axis
 * along y, scaled), or plane (unit plane facing +z, scaled). (x, y, z) is the centre.
 * rotX: tilt about the local x axis (radians).
 */
export interface CounterPrim {
  kind: CounterKind
  shape: 'box' | 'cyl' | 'plane'
  x: number
  y: number
  z: number
  sx: number
  sy: number
  sz: number
  rotX: number
}

export interface CounterSpec {
  width: number
  depth: number
  height: number
  /** Patch machines on top (0 = none; the toggle is off or the recipe has none). */
  machines: number
  /** The Table's Patches option: a small patch board on the top. */
  patches?: boolean
}

const box = (kind: CounterKind, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): CounterPrim => ({
  kind, shape: 'box', x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, sx: x1 - x0, sy: y1 - y0, sz: z1 - z0, rotX: 0,
})

/** Pieces of a counter, in its local frame. Pure, so the layout is testable without WebGL. */
export function counterPrims(spec: CounterSpec): CounterPrim[] {
  const W = spec.width
  const D = spec.depth
  const H = spec.height
  const C = COUNTER
  const out: CounterPrim[] = []
  const bodyTop = H - C.top
  const midY = (C.body0 + bodyTop) / 2

  // Castor wheels: five across the front, two on each short end.
  for (let i = 0; i < 5; i++) {
    out.push({ kind: 'wheel', shape: 'cyl', x: (W * (i + 0.5)) / 5, y: C.wheelH / 2, z: D - 0.05, sx: C.wheelR * 2, sy: C.wheelH, sz: C.wheelR * 2, rotX: 0 })
  }
  for (const x of [0.05, W - 0.05]) {
    for (const z of [D * 0.3, D * 0.7]) {
      out.push({ kind: 'wheel', shape: 'cyl', x, y: C.wheelH / 2, z, sx: C.wheelR * 2, sy: C.wheelH, sz: C.wheelR * 2, rotX: 0 })
    }
  }

  // Cabinet: black front (the sticker goes over it), two sides, a floor and the top board.
  // The back is open. Two bays, split by a centre divider.
  out.push(box('body', 0, W, C.body0, bodyTop, D - C.panel, D))
  out.push(box('body', 0, C.panel, C.body0, bodyTop, 0, D))
  out.push(box('body', W - C.panel, W, C.body0, bodyTop, 0, D))
  out.push(box('body', 0, W, C.body0, C.body0 + C.panel, 0, D))
  out.push(box('top', 0, W, bodyTop, H, 0, D))
  out.push(box('divider', W / 2 - C.panel / 2, W / 2 + C.panel / 2, C.body0, bodyTop, 0, D))
  // The left bay (as the customer sees it) has a middle shelf.
  out.push(box('shelf', C.panel, W / 2 - C.panel / 2, midY - C.panel / 2, midY + C.panel / 2, 0, D - C.panel))

  // The sticker: a flat face over the whole front panel, a hair in front of it.
  out.push({
    kind: 'sticker', shape: 'plane', x: W / 2, y: (C.body0 + bodyTop) / 2, z: D + 0.002,
    sx: W, sy: bodyTop - C.body0, sz: 1, rotX: 0,
  })

  // Fold-out wing shelves on both short ends, a little below the top, opening outward.
  const wingY = H - C.wingDrop
  out.push(box('wing', -C.wing, 0, wingY, wingY + C.wingT, 0, D))
  out.push(box('wing', W, W + C.wing, wingY, wingY + C.wingT, 0, D))

  // White clips on the outside of both side panels: two rows of three.
  for (const x of [-C.clip / 2, W + C.clip / 2]) {
    for (const y of [0.35, 0.55]) {
      for (const z of [D * 0.2, D * 0.5, D * 0.8]) {
        out.push({ kind: 'clip', shape: 'box', x, y, z, sx: C.clip, sy: C.clip, sz: C.clip * 0.6, rotX: 0 })
      }
    }
  }

  // Cable hole in the top board, at the back-left corner (100 mm in from both edges).
  out.push({ kind: 'hole', shape: 'cyl', x: C.holeInset, y: H + 0.001, z: C.holeInset, sx: C.holeD, sy: 0.002, sz: C.holeD, rotX: 0 })

  // Patch board: "Pick Your Patch!" board on a tray, leaning back, on the back half of the top.
  const boardZ = D * 0.3
  out.push(box('patch_tray', W / 2 - C.boardW / 2, W / 2 + C.boardW / 2, H, H + C.trayH, boardZ, boardZ + C.trayD))
  out.push({
    kind: 'patch_board', shape: 'plane', x: W / 2, y: H + C.trayH + C.boardH / 2, z: boardZ,
    sx: C.boardW, sy: C.boardH, sz: 1, rotX: C.boardTilt,
  })

  // QR display: a post beside the board, with a small sign on top.
  const postX = Math.min(W - 0.12, W / 2 + C.boardW / 2 + 0.15)
  out.push({ kind: 'qr_post', shape: 'cyl', x: postX, y: H + C.postH / 2, z: boardZ, sx: 0.02, sy: C.postH, sz: 0.02, rotX: 0 })
  out.push({
    kind: 'qr_sign', shape: 'plane', x: postX, y: H + C.postH + C.signS / 2, z: boardZ + 0.02,
    sx: C.signS, sy: C.signS, sz: 1, rotX: -0.2,
  })

  // Patches option: a small patch board on the front-right of the top, on a tray, leaning back.
  if (spec.patches) {
    const cx = W - C.smallBoardW / 2 - 0.05
    const cz = D * 0.7
    out.push(box('patch_tray', cx - C.smallBoardW / 2, cx + C.smallBoardW / 2, H, H + C.trayH, cz - C.trayD / 2, cz + C.trayD / 2))
    out.push({
      kind: 'patch_small', shape: 'plane', x: cx, y: H + C.trayH + C.smallBoardH / 2, z: cz,
      sx: C.smallBoardW, sy: C.smallBoardH, sz: 1, rotX: C.boardTilt,
    })
  }

  // Patch machines on the front half of the top, spread across the width.
  const n = Math.max(0, Math.min(MAX_MACHINES_DRAWN, Math.floor(spec.machines)))
  for (let i = 0; i < n; i++) {
    const x = (W * (i + 1)) / (n + 1)
    out.push({ kind: 'machine', shape: 'box', x, y: H + C.machineH / 2, z: D * 0.7, sx: C.machineW, sy: C.machineH, sz: C.machineD, rotX: 0 })
  }

  return out
}

/** Height of a counter in metres: its own height when set, else 3 ft. */
export function counterHeightMetres(def: Pick<FixtureDef, 'height' | 'unit'>, cellMetres: number): number {
  if (def.height != null && def.height > 0) return def.height * metresPerUnit(def.unit, cellMetres)
  return COUNTER_HEIGHT_M
}

/** A counter ready to draw. x, z: centre on the floor (scene metres). theta as for pegboard racks. */
export interface CounterModel {
  id: string
  name: string
  x: number
  z: number
  theta: number
  width: number
  depth: number
  height: number
  machines: number
  prims: CounterPrim[]
  /** The logo image for the sticker (the fixture's top image when set, else the XOCKS logo). */
  logoUrl: string
}

export const DEFAULT_COUNTER_LOGO = '/xocks-logo.png'

/** Patch machines on a placed Table: the optional recipe lines, unless the toggle is off. */
export function patchMachinesFor(def: Pick<PegFixture, 'recipe'>, bringPatchMachines: boolean | undefined): number {
  if (bringPatchMachines === false) return 0
  return (def.recipe ?? []).filter((l) => l.optional).reduce((s, l) => s + l.qty, 0)
}

/**
 * The counters in the layout, placed on the floor. Like buildPegRacks: a counter takes
 * the box the scene made for it, turned for its rotation and facing the front edge.
 */
export function buildCounters(args: {
  content: LayoutContent
  fixtures: PegFixture[]
  boxes: SceneBox[]
  front: Edge
}): CounterModel[] {
  const { content, fixtures, boxes, front } = args
  const cellM = cellSizeMetres(content.cell)
  const defById = new Map(fixtures.map((f) => [f.id, f]))
  const boxById = new Map(boxes.map((b) => [b.id, b]))
  const out: CounterModel[] = []
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    const box = boxById.get(item.id)
    if (!def || !box || def.style !== 'counter') continue
    const width = item.rotation === 0 ? box.w : box.d
    const depth = item.rotation === 0 ? box.d : box.w
    const height = counterHeightMetres(def, cellM)
    const machines = patchMachinesFor(def, item.bring_patch_machines)
    out.push({
      id: item.id,
      name: def.name,
      x: box.x,
      z: box.z,
      theta: pegTheta(pegFacing(item.rotation, front)),
      width,
      depth,
      height,
      machines,
      prims: counterPrims({ width, depth, height, machines, patches: item.patches }),
      logoUrl: def.top_image_url || DEFAULT_COUNTER_LOGO,
    })
  }
  return out
}
