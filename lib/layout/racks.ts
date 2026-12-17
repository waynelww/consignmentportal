// Event Layout Builder — racks: height, stand sharing and the pegboard model. Pure.
//
// Stand sharing. Racks that touch side by side in a straight run, with the same
// rotation, the same height and the same stand part, share the stand between
// them. A run of N racks needs N + 1 stands (2 per rack, one each side, so the
// joint stands are counted once). Never shared between different heights.
//
// The same runs drive the parts list (how many stands) and the 3D view (which
// stand is drawn), so the picture and the checklist cannot disagree.
import { metresPerUnit } from './heights'
import { rectOf, type Rect } from './geometry'
import type { FixtureDef, LayoutContent, RecipeLine } from './types'
import { defaultStockPanels } from './rack-hooks'

/** A rack taller than this is a "tall" rack (top logo board and light rail). Short racks are 1 m. */
export const TALL_RACK_MIN_M = 1.5

/**
 * Height of a rack in metres. A stored height wins. Otherwise: a name with
 * "short" is 1 m, any other rack is 2 m (the regular and wide racks in the brief).
 */
export function rackHeightMetres(def: Pick<FixtureDef, 'name' | 'height' | 'unit'>, cellMetres: number): number {
  if (def.height != null && def.height > 0) return def.height * metresPerUnit(def.unit, cellMetres)
  return /\bshort\b/i.test(def.name) ? 1.0 : 2.0
}

export interface RackForRun {
  /** Placed fixture id. */
  key: string
  rect: Rect
  rotation: 0 | 90
  heightM: number
  /** The recipe's stand part, or null when the recipe has no stand line. */
  standPartId: string | null
}

export interface StandRun {
  standPartId: string
  /** Placed fixture ids, left to right (or top to bottom when rotated). */
  members: string[]
  /** Stands needed for the run: members + 1. */
  stands: number
}

/** Groups racks into straight runs that share stands. Racks without a stand part are left out. */
export function findStandRuns(racks: RackForRun[]): StandRun[] {
  const candidates = racks.filter((r) => r.standPartId)
  const right = new Map<string, string>()
  const left = new Map<string, string>()
  for (const a of candidates) {
    for (const b of candidates) {
      if (a.key === b.key) continue
      if (a.standPartId !== b.standPartId || a.rotation !== b.rotation) continue
      if (Math.abs(a.heightM - b.heightM) > 0.01) continue
      const A = a.rect
      const B = b.rect
      // Rotation 0: the rack's front runs along x, so the side edges touch along x.
      // Rotation 90: the front runs along y. Either way the whole side edge must match.
      const touching = a.rotation === 0
        ? A.y === B.y && A.h === B.h && A.x + A.w === B.x
        : A.x === B.x && A.w === B.w && A.y + A.h === B.y
      if (touching && !right.has(a.key) && !left.has(b.key)) {
        right.set(a.key, b.key)
        left.set(b.key, a.key)
      }
    }
  }
  const runs: StandRun[] = []
  for (const r of candidates) {
    if (left.has(r.key)) continue
    const members = [r.key]
    let cur = r.key
    while (right.has(cur)) {
      cur = right.get(cur)!
      members.push(cur)
    }
    runs.push({ standPartId: r.standPartId!, members, stands: members.length + 1 })
  }
  return runs
}

/**
 * Which stands each rack draws. Every rack draws its right stand; the left stand
 * is drawn only by the first rack of its run (the joint stand is drawn once, by
 * the left rack). Racks without a stand part draw both (they are not in a run).
 */
export function standSides(racks: RackForRun[], runs: StandRun[]): Map<string, { drawLeft: boolean; drawRight: boolean }> {
  const out = new Map<string, { drawLeft: boolean; drawRight: boolean }>()
  for (const r of racks) out.set(r.key, { drawLeft: true, drawRight: true })
  for (const run of runs) {
    run.members.forEach((key, i) => {
      out.set(key, { drawLeft: i === 0, drawRight: true })
    })
  }
  return out
}

/** Total stands for a list of runs. */
export function totalStands(runs: StandRun[]): number {
  return runs.reduce((s, r) => s + r.stands, 0)
}

/** Builds the stand-run input for every placed fixture that has a recipe. */
export function rackInputs(content: LayoutContent, fixtures: FixtureDef[], cellMetres: number): RackForRun[] {
  const defById = new Map(fixtures.map((f) => [f.id, f]))
  const out: RackForRun[] = []
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    if (!def) continue
    const stand = (def.recipe ?? []).find((l) => l.role === 'stand')
    out.push({
      key: item.id,
      rect: rectOf(item, def, content.cell),
      rotation: item.rotation,
      heightM: rackHeightMetres(def, cellMetres),
      standPartId: stand ? stand.part_id : null,
    })
  }
  return out
}

// ── Pegboard model ─────────────────────────────────────────────────────────────

/** Sizes in metres used by the model. Local frame: x along the front, z depth (front = z = depth), y up. */
export const PEG = {
  base: 0.10,
  bottom: 0.15,
  topSmall: 0.15,
  logo: 0.35,
  railGap: 0.05,
  stand: 0.05,
  boardFront: 0.02,
  gap: 0.01,
} as const

export interface PegboardSpec {
  /** Width along the front, metres. */
  frontWidth: number
  /** Depth, metres. */
  depth: number
  /** Height, metres. */
  height: number
  /** Pegboard panels physically on the rack (the recipe's count, e.g. 5 on a 2 m rack). All are drawn, spaced to fit the height. */
  panels: number
  /**
   * Stock panels: the top this many panels carry hooks and socks. The bottom panels stay bare. Missing = `panels`.
   */
  stockPanels?: number
  bottomPanels: number
  hooksPerBoard: number
  bulbs: number
}

export type PegKind = 'base' | 'bottom_panel' | 'top_panel' | 'stand' | 'pegboard' | 'logo_board' | 'light_rail'

export interface PegBox {
  kind: PegKind
  side?: 'left' | 'right'
  x0: number
  x1: number
  y0: number
  y1: number
  z0: number
  z1: number
}

export interface PegPoint {
  x: number
  y: number
  z: number
}

export interface PegboardGeometry {
  tall: boolean
  boxes: PegBox[]
  /** One hook per (panel, hook slot). Count = panels × hooks per board. */
  hooks: PegPoint[]
  bulbs: PegPoint[]
  /** Pegboard panels actually drawn (0 when the space is too small). */
  panelCount: number
}

/**
 * Geometry of a pegboard rack, from its size and recipe counts.
 * Tall (≥ 1.5 m): base board, bottom small panel, pegboards stacked between the
 * stands, a top logo board, and a light rail with bulbs on top.
 * Short (1 m): base board, bottom small panel, pegboards, and a second small panel
 * on top when the recipe has two bottom small panels. No logo board, no light rail.
 */
export function pegboardGeometry(spec: PegboardSpec): PegboardGeometry {
  const W = spec.frontWidth
  const D = spec.depth
  const H = spec.height
  const tall = H >= TALL_RACK_MIN_M
  const boxes: PegBox[] = []
  const front = { z0: D - PEG.boardFront, z1: D }

  boxes.push({ kind: 'base', x0: 0, x1: W, y0: 0, y1: PEG.base, z0: 0, z1: D })

  let yLow = PEG.base
  const bottoms = Math.max(0, Math.floor(spec.bottomPanels))
  if (bottoms >= 1) {
    boxes.push({ kind: 'bottom_panel', x0: 0, x1: W, y0: PEG.base, y1: PEG.base + PEG.bottom, ...front })
    yLow = PEG.base + PEG.bottom
  }

  let yHigh = H
  const bulbs: PegPoint[] = []
  if (tall) {
    const railY0 = H - PEG.railGap
    const railY1 = H - PEG.railGap + 0.02
    boxes.push({ kind: 'logo_board', x0: 0, x1: W, y0: railY0 - PEG.logo, y1: railY0, ...front })
    boxes.push({ kind: 'light_rail', x0: 0.02, x1: W - 0.02, y0: railY0, y1: railY1, z0: D - 0.03, z1: D - 0.01 })
    yHigh = railY0 - PEG.logo
    const n = Math.max(0, Math.floor(spec.bulbs))
    for (let i = 0; i < n; i++) {
      bulbs.push({ x: 0.02 + ((i + 0.5) * (W - 0.04)) / n, y: railY1 + 0.01, z: D - 0.02 })
    }
  } else if (bottoms >= 2) {
    boxes.push({ kind: 'top_panel', x0: 0, x1: W, y0: H - PEG.topSmall, y1: H, ...front })
    yHigh = H - PEG.topSmall
  }

  // Stands: both sides, base to top. The scene draws the sides listed in standSides().
  boxes.push({ kind: 'stand', side: 'left', x0: 0, x1: PEG.stand, y0: PEG.base, y1: H, z0: D / 2 - 0.015, z1: D / 2 + 0.015 })
  boxes.push({ kind: 'stand', side: 'right', x0: W - PEG.stand, x1: W, y0: PEG.base, y1: H, z0: D / 2 - 0.015, z1: D / 2 + 0.015 })

  const panels = Math.max(0, Math.floor(spec.panels))
  // Every physical panel is drawn, stacked from the bottom. Stock (hooks) starts from the top: the top
  // `stock` panels carry hooks, and the bottom ones are left bare. Hook points run bottom to top.
  const slots = panels
  const stock = Math.min(panels, Math.max(0, Math.floor(spec.stockPanels ?? panels)))
  const span = yHigh - yLow
  const hooks: PegPoint[] = []
  let panelCount = 0
  if (panels > 0 && span > 0) {
    const slot = span / slots
    const x0 = PEG.stand
    const x1 = W - PEG.stand
    const perBoard = Math.max(0, Math.floor(spec.hooksPerBoard))
    for (let i = 0; i < panels; i++) {
      const y0 = yLow + i * slot + PEG.gap / 2
      const y1 = yLow + (i + 1) * slot - PEG.gap / 2
      boxes.push({ kind: 'pegboard', x0, x1, y0, y1, z0: D - 0.03, z1: D - 0.01 })
      if (i < panels - stock) continue
      panelCount += 1
      for (let j = 0; j < perBoard; j++) {
        hooks.push({ x: x0 + ((j + 0.5) * (x1 - x0)) / perBoard, y: (y0 + y1) / 2, z: D - 0.01 })
      }
    }
  }

  return { tall, boxes, hooks, bulbs, panelCount }
}

/** Recipe counts for the pegboard model. Racks without a recipe use the defaults from the brief. */
export function pegboardSpecFor(args: {
  def: Pick<FixtureDef, 'name' | 'height' | 'unit' | 'width' | 'depth' | 'recipe'>
  cellMetres: number
  hooksPerBoard: number
  partName: (partId: string) => string
  /** Stock panels this placed rack runs with (rackPanels). Missing = the default: 3 on a recipe of 4 or more, else all. */
  stockPanels?: number
}): PegboardSpec {
  const { def, cellMetres, hooksPerBoard, partName } = args
  const height = rackHeightMetres(def, cellMetres)
  const tall = height >= TALL_RACK_MIN_M
  const scale = metresPerUnit(def.unit, cellMetres)
  const lines: RecipeLine[] = def.recipe ?? []
  const base: PegboardSpec = {
    frontWidth: def.width * scale,
    depth: def.depth * scale,
    height,
    panels: tall ? 4 : 3,
    bottomPanels: tall ? 1 : 2,
    hooksPerBoard,
    bulbs: tall ? 4 : 0,
  }
  if (lines.length === 0) return base
  const qtyOf = (test: (name: string, line: RecipeLine) => boolean) =>
    lines.filter((l) => test(partName(l.part_id).toLowerCase(), l)).reduce((s, l) => s + l.qty, 0)
  const recipePanels = qtyOf((_n, l) => l.role === 'pegboard')
  return {
    ...base,
    panels: recipePanels,
    // Missing = the default stock (rack-hooks.ts rackPanels): 3 on a recipe of 4 or more panels, else all of them.
    stockPanels: args.stockPanels ?? defaultStockPanels(recipePanels),
    bottomPanels: qtyOf((n) => n.startsWith('bottom small panel')),
    bulbs: qtyOf((n) => n === 'bulb'),
  }
}

