// Event Layout Builder — the spinning wheel and the drop ball in the 3D view. Pure: no three.js, no React.
//
// Two display props. Neither holds sock stock (holdsNoStock). Each is built in a local frame, the
// same way as the counter (counter-view.ts): x across the front (0..width, left to right as the
// customer sees it), z depth (0..depth, the customer side is z = depth), y up from the floor
// (0..height). buildProps places that frame on the floor from the plan, like buildCounters.
//
// The scene maps each primitive to a three.js object (components/layout/View3DScene.tsx). Labels and
// the board face are canvas textures; the pegs are one instanced mesh. Mesh count per prop is small.
import { metresPerUnit } from './heights'
import { cellSizeMetres } from './geometry'
import type { FixtureDef, LayoutContent } from './types'
import { pegFacing, pegTheta, type PegFixture } from './pegboard-view'
import type { Edge, SceneBox } from './scene3d'

export type PropKind = 'wheel' | 'dropball'

export interface Vec3 { x: number; y: number; z: number }

/**
 * One piece in the local frame (x 0..width, z 0..depth, y up from the floor, metres).
 * rod: a thin cylinder from a to b. cyl: a short cylinder, axis along y or z, centred on c.
 * box: a box centred on c. sector: a flat slice of a disc in the x–y plane, facing +z (angles in
 * radians, counter-clockwise from +x). poly: a flat polygon in the x–y plane at depth z.
 * sheet: a flat plane, centred on c, facing +z, with a canvas texture. pegs: one instanced short
 * cylinder (axis z) at each point.
 */
export type PropPrim =
  | { shape: 'rod'; name: string; a: Vec3; b: Vec3; r: number; colour: string }
  | { shape: 'cyl'; name: string; c: Vec3; r: number; h: number; axis: 'y' | 'z'; colour: string }
  | { shape: 'box'; name: string; c: Vec3; s: Vec3; colour: string }
  | { shape: 'sector'; name: string; c: Vec3; r: number; a0: number; a1: number; colour: string }
  | { shape: 'poly'; name: string; z: number; pts: [number, number][]; colour: string }
  | { shape: 'sheet'; name: string; c: Vec3; w: number; h: number; texture: 'wheel-labels' | 'dropball-face' }
  | { shape: 'pegs'; name: string; points: Vec3[]; r: number; h: number; colour: string }

// ── Spinning wheel ──────────────────────────────────────────────────────────────────────────────

export const WHEEL = {
  /** 80 cm across. */
  radius: 0.4,
  /** Axle height: the wheel's centre, 140 cm up. */
  centreY: 1.4,
  /** How far the wheel stands in front of the footprint's middle line. */
  faceOut: 0.06,
  /** Height where the three legs meet the centre pole. */
  jointY: 0.7,
  legR: 0.008,
  poleR: 0.016,
  axleR: 0.02,
  footR: 0.025,
  footH: 0.012,
  /** The white rim is this much wider than the wheel. */
  rimExtra: 0.025,
  capR: 0.07,
  /** The pointer's tip sits this far inside the rim; its base this far above the rim. */
  pointerTip: 0.03,
  pointerRise: 0.07,
  pointerHalfBase: 0.035,
  /** Default height when the fixture has none: 180 cm. */
  height: 1.8,
} as const

export const WHEEL_SEGMENTS = 12
/** Segments cycle through these three colours, clockwise from the top. */
export const WHEEL_COLOURS = ['#8E1F2F', '#3F78C1', '#E8B84A'] as const
/** Labels in order, clockwise from the top. */
export const WHEEL_LABELS = [
  'TRY AGAIN', '8% DISCOUNT', '10% DISCOUNT', 'FREE GIFT', '5% DISCOUNT', '1 FREE SOCKS',
  '8% DISCOUNT', 'TRY AGAIN', '10% DISCOUNT', 'FREE GIFT', '5% DISCOUNT', '1 FREE SOCKS',
] as const
export const WHEEL_RIM = '#FFFFFF'
export const WHEEL_STAND = '#111111'
export const WHEEL_POINTER = '#C62828'
export const WHEEL_PLUS = '#1A1A1A'

/** Angle of a segment's centre (radians, counter-clockwise from +x). Segment 0 is at the top. */
export function wheelSegmentCentre(i: number): number {
  return Math.PI / 2 - (i * 2 * Math.PI) / WHEEL_SEGMENTS
}

export function wheelSegmentColour(i: number): string {
  return WHEEL_COLOURS[i % WHEEL_COLOURS.length]
}

/** The spinning wheel on its tripod, in the local frame of a W × D footprint. */
export function wheelPrims(W: number, D: number): PropPrim[] {
  const cx = W / 2
  const cz = D / 2
  const cy = WHEEL.centreY
  const hubZ = cz + WHEEL.faceOut
  const R = WHEEL.radius
  const out: PropPrim[] = []

  // Tripod: three thin legs from the joint on the pole to three corners of the footprint, and a
  // centre pole from the floor up to the axle. The back-right corner is left open.
  const joint: Vec3 = { x: cx, y: WHEEL.jointY, z: cz }
  for (const [fx, fz] of [[0, D], [W, D], [0, 0]] as const) {
    out.push({ shape: 'rod', name: 'leg', a: joint, b: { x: fx, y: 0, z: fz }, r: WHEEL.legR, colour: WHEEL_STAND })
    out.push({ shape: 'cyl', name: 'foot', c: { x: fx, y: WHEEL.footH / 2, z: fz }, r: WHEEL.footR, h: WHEEL.footH, axis: 'y', colour: WHEEL_STAND })
  }
  out.push({ shape: 'rod', name: 'pole', a: { x: cx, y: 0, z: cz }, b: { x: cx, y: cy, z: cz }, r: WHEEL.poleR, colour: WHEEL_STAND })
  out.push({ shape: 'rod', name: 'axle', a: { x: cx, y: cy, z: cz }, b: { x: cx, y: cy, z: hubZ }, r: WHEEL.axleR, colour: WHEEL_STAND })

  // White rim (a disc just behind the segments), twelve segments, the label sheet over them.
  out.push({ shape: 'cyl', name: 'rim', c: { x: cx, y: cy, z: hubZ - 0.012 }, r: R + WHEEL.rimExtra, h: 0.02, axis: 'z', colour: WHEEL_RIM })
  const half = Math.PI / WHEEL_SEGMENTS
  for (let i = 0; i < WHEEL_SEGMENTS; i++) {
    const centre = wheelSegmentCentre(i)
    out.push({ shape: 'sector', name: 'segment', c: { x: cx, y: cy, z: hubZ }, r: R, a0: centre - half, a1: centre + half, colour: wheelSegmentColour(i) })
  }
  out.push({ shape: 'sheet', name: 'labels', c: { x: cx, y: cy, z: hubZ + 0.006 }, w: 2 * R, h: 2 * R, texture: 'wheel-labels' })

  // White centre cap with a small dark plus sign.
  out.push({ shape: 'cyl', name: 'cap', c: { x: cx, y: cy, z: hubZ + 0.012 }, r: WHEEL.capR, h: 0.02, axis: 'z', colour: WHEEL_RIM })
  out.push({ shape: 'box', name: 'plus', c: { x: cx, y: cy, z: hubZ + 0.026 }, s: { x: 0.08, y: 0.014, z: 0.008 }, colour: WHEEL_PLUS })
  out.push({ shape: 'box', name: 'plus', c: { x: cx, y: cy, z: hubZ + 0.026 }, s: { x: 0.014, y: 0.08, z: 0.008 }, colour: WHEEL_PLUS })

  // Red pointer at the top, tip pointing down into the rim.
  const top = cy + R
  out.push({
    shape: 'poly', name: 'pointer', z: hubZ + 0.008, colour: WHEEL_POINTER,
    pts: [
      [cx, top - WHEEL.pointerTip],
      [cx - WHEEL.pointerHalfBase, top + WHEEL.pointerRise],
      [cx + WHEEL.pointerHalfBase, top + WHEEL.pointerRise],
    ],
  })
  return out
}

// ── Drop ball ───────────────────────────────────────────────────────────────────────────────────

export const DROPBALL = {
  /** The board is 150 cm tall, from the floor. */
  boardH: 1.5,
  /** Thickness of the green backing slab behind the face. */
  slabT: 0.02,
  /** Default height when the fixture has none: 150 cm. */
  height: 1.5,
  /** Thin A-frame legs: where they meet the floor, from the back edge, and their radius. */
  legInset: 0.06,
  legBack: 0.03,
  legR: 0.012,
  legApexY: 1.42,
  legApexZ: 0.05,
} as const

/** Face layout in centimetres, measured from the board's bottom-left corner. Used by the canvas and the pegs. */
export const DROPBALL_CM = {
  w: 80,
  h: 150,
  frameL: 6,
  frameR: 4,
  frameTop: 4,
  /** Green base strip along the bottom, with white XOCKS. */
  baseH: 12,
  /** The 8 slots sit between the base strip and this height. */
  slotTop: 34,
  slots: 8,
  /** Red header band at the top, white "Drop Balls Here!". */
  headerBottom: 120,
  headerTop: 146,
  /** Pegs: rows from pegBottom, one peg-row step apart, staggered. */
  pegBottom: 38,
  pegStep: 10,
  pegRows: 8,
} as const

export const DROPBALL_COLOURS = {
  frame: '#5E8E4F',
  face: '#F3EEDC',
  red: '#C62828',
  white: '#FFFFFF',
  peg: '#E39A4A',
  leg: '#2B2B2B',
} as const

export const DROPBALL_TEXT = {
  header: 'Drop Balls Here!',
  base: 'XOCKS',
  side: 'XOCKS BORN FOR SOCKS',
} as const

/** Peg positions (cm from the board's bottom-left). Even rows start at 12 cm, odd rows at 17 cm. */
export function dropballPegCm(): { u: number; v: number }[] {
  const out: { u: number; v: number }[] = []
  for (let k = 0; k < DROPBALL_CM.pegRows; k++) {
    const v = DROPBALL_CM.pegBottom + k * DROPBALL_CM.pegStep
    const even = k % 2 === 0
    const start = even ? 12 : 17
    const count = even ? 7 : 6
    for (let j = 0; j < count; j++) out.push({ u: start + j * 10, v })
  }
  return out
}

/** The drop ball board on its A-frame, in the local frame of a W × D footprint. */
export function dropballPrims(W: number, D: number): PropPrim[] {
  const B = DROPBALL.boardH
  const out: PropPrim[] = []
  // Green backing slab; the printed face is a sheet a hair in front of it.
  out.push({ shape: 'box', name: 'frame', c: { x: W / 2, y: B / 2, z: D - DROPBALL.slabT / 2 }, s: { x: W, y: B, z: DROPBALL.slabT }, colour: DROPBALL_COLOURS.frame })
  out.push({ shape: 'sheet', name: 'face', c: { x: W / 2, y: B / 2, z: D + 0.001 }, w: W, h: B, texture: 'dropball-face' })

  // Pegs: one instanced cylinder per peg, standing out from the face.
  const pegZ = D + 0.001 + 0.006
  const points: Vec3[] = dropballPegCm().map(({ u, v }) => ({
    x: (u / DROPBALL_CM.w) * W,
    y: (v / DROPBALL_CM.h) * B,
    z: pegZ,
  }))
  out.push({ shape: 'pegs', name: 'peg', points, r: 0.009, h: 0.012, colour: DROPBALL_COLOURS.peg })

  // Foot bar on the floor, just behind the board.
  out.push({ shape: 'box', name: 'foot', c: { x: W / 2, y: 0.015, z: D - 0.06 }, s: { x: W * 0.9, y: 0.03, z: 0.08 }, colour: DROPBALL_COLOURS.leg })

  // A-frame: two thin legs from the top, behind the board, to the floor at the back corners.
  const apex: Vec3 = { x: W / 2, y: DROPBALL.legApexY, z: D - DROPBALL.legApexZ }
  for (const x of [DROPBALL.legInset, W - DROPBALL.legInset]) {
    out.push({ shape: 'rod', name: 'leg', a: apex, b: { x, y: 0, z: DROPBALL.legBack }, r: DROPBALL.legR, colour: DROPBALL_COLOURS.leg })
    out.push({ shape: 'cyl', name: 'foot', c: { x, y: 0.005, z: DROPBALL.legBack }, r: 0.02, h: 0.01, axis: 'y', colour: DROPBALL_COLOURS.leg })
  }
  return out
}

// ── Shared ──────────────────────────────────────────────────────────────────────────────────────

export interface PropModel {
  id: string
  name: string
  kind: PropKind
  /** Centre on the floor, plan metres (as SceneBox). */
  x: number
  z: number
  /** Rotation about y that turns local +z to the front (three.js rotation.y). */
  theta: number
  /** Footprint in metres, after rotation. */
  width: number
  depth: number
  /** Height in metres. */
  height: number
  prims: PropPrim[]
}

export function propKindOf(style: FixtureDef['style'] | undefined): PropKind | null {
  if (style === 'wheel') return 'wheel'
  if (style === 'dropball') return 'dropball'
  return null
}

/** Height in metres: the stored height, else the prop's default. */
export function propHeightMetres(def: Pick<FixtureDef, 'height' | 'unit' | 'style'>, cellMetres: number): number {
  if (def.height != null && def.height > 0) return def.height * metresPerUnit(def.unit, cellMetres)
  return def.style === 'dropball' ? DROPBALL.height : WHEEL.height
}

/**
 * Props on the plan. The plan box is rounded up to whole grid cells, but a prop is drawn at its
 * true footprint (the stored width and depth), centred in that box. Anything that is not a prop
 * style is left out.
 */
export function buildProps(args: {
  content: LayoutContent
  fixtures: PegFixture[]
  boxes: SceneBox[]
  front: Edge
}): PropModel[] {
  const { content, fixtures, boxes, front } = args
  const cellM = cellSizeMetres(content.cell)
  const defById = new Map(fixtures.map((f) => [f.id, f]))
  const boxById = new Map(boxes.map((b) => [b.id, b]))
  const out: PropModel[] = []
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    const box = boxById.get(item.id)
    const kind = def ? propKindOf(def.style) : null
    if (!def || !box || !kind) continue
    const trueW = def.width * metresPerUnit(def.unit, cellM)
    const trueD = def.depth * metresPerUnit(def.unit, cellM)
    const width = item.rotation === 0 ? trueW : trueD
    const depth = item.rotation === 0 ? trueD : trueW
    out.push({
      id: item.id,
      name: def.name,
      kind,
      x: box.x,
      z: box.z,
      theta: pegTheta(pegFacing(item.rotation, front)),
      width,
      depth,
      height: propHeightMetres(def, cellM),
      prims: kind === 'wheel' ? wheelPrims(width, depth) : dropballPrims(width, depth),
    })
  }
  return out
}
