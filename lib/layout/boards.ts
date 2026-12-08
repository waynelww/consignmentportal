// Event Layout Builder — pegboard boards: which board each colour hangs on, and how its
// pairs fill the hooks. Pure: no React, no three.js, no I/O.
//
// A pegboard rack has `panels` boards (the pegboard qty in its recipe; with no recipe,
// 4 for a full-height rack and 3 for a short one). Board 1 is the TOP board. Each board
// has `perBoard` hooks, counted left to right. A colour needs
// ceil(pairs ÷ pairs per hook) hooks.
//
//   1. A colour pinned to a board fills that board's hooks, left to right, in the order
//      the colours were chosen. Pairs that do not fit are not shown (the inspector warns).
//   2. "Any board" colours fill the hooks still free, from the top board down, left to right.
//
// Boards only change where stock hangs. They never change the stock totals.
import { pegboardSpecFor } from './racks'
import type { FixtureDef, PlacedFixture } from './types'

/** How many boards a rack offers in the picker: its recipe's pegboard panels, or the default. */
export function boardCountFor(def: Pick<FixtureDef, 'name' | 'height' | 'unit' | 'width' | 'depth' | 'recipe'>, cellMetres: number): number {
  return pegboardSpecFor({ def, cellMetres, hooksPerBoard: 6, partName: () => '' }).panels
}

/** The board a colour is pinned to on this fixture, or null (Any board). Out-of-range values count as Any. */
export function boardOf(item: Pick<PlacedFixture, 'boards'>, productId: string, boardCount: number): number | null {
  const b = item.boards?.[productId]
  return Number.isInteger(b) && (b as number) >= 1 && (b as number) <= boardCount ? (b as number) : null
}

/** Board name for the picker and the change log. */
export function boardLabel(board: number | null): string {
  return board == null ? 'Any board' : `Board ${board}`
}

/** A copy of the map with one colour set to a board (null = Any board, which removes the entry). */
export function setBoard(boards: Record<string, number> | undefined, productId: string, board: number | null): Record<string, number> {
  const next = { ...(boards ?? {}) }
  if (board == null) delete next[productId]
  else next[productId] = board
  return next
}

/** Drops board entries for colours no longer on the fixture. */
export function pruneBoards(boards: Record<string, number> | undefined, productIds: string[]): Record<string, number> | undefined {
  if (!boards) return undefined
  const keep = new Set(productIds)
  const out: Record<string, number> = {}
  for (const [pid, b] of Object.entries(boards)) if (keep.has(pid)) out[pid] = b
  return Object.keys(out).length ? out : undefined
}

export interface BoardColour {
  id: string
  /** Planned pairs for this colour on this fixture (the Plan, see planPairsFor). */
  pairs: number
  /** Pairs one hook holds for this colour (pairsPerHook). */
  perHook: number
  /** Chosen board (1 = top), or null for Any board. */
  board: number | null
}

export interface BoardReport {
  board: number
  /** Planned pairs of the colours pinned to this board. */
  chosen: number
  /** Pairs its hooks hold for those colours. chosen − holds = pairs that do not fit. */
  holds: number
}

export interface HookAllocation {
  /** One entry per hook in drawing order (bottom board first, left to right): the colour on it, or null. */
  hooks: (string | null)[]
  /** Pairs shown per colour. Never more than planned. */
  shown: Record<string, number>
  /** One report per board that has a colour pinned to it, top board first. */
  boards: BoardReport[]
  /** Any-board pairs that found no free hook. */
  anyBoardUnfitted: number
}

/** Hooks needed for a colour: ceil(pairs ÷ pairs per hook). Zero when it has no pairs. */
export function hooksNeeded(c: Pick<BoardColour, 'pairs' | 'perHook'>): number {
  return c.pairs > 0 && c.perHook > 0 ? Math.ceil(c.pairs / c.perHook) : 0
}

/**
 * Places each colour on the hooks of a pegboard rack. Pure and deterministic: the 3D
 * view draws `hooks`, the inspector reads `boards` and `shown`.
 */
export function allocateHooks(args: { panels: number; perBoard: number; colours: BoardColour[] }): HookAllocation {
  const panels = Math.max(0, Math.floor(args.panels))
  const perBoard = Math.max(0, Math.floor(args.perBoard))
  const hooks: (string | null)[] = new Array(panels * perBoard).fill(null)
  const shown: Record<string, number> = {}
  const chosen = new Map<number, number>()
  const holds = new Map<number, number>()
  const validBoard = (b: number | null) => b != null && Number.isInteger(b) && b >= 1 && b <= panels

  // Takes the first free hooks in `indices` the colour needs; sets what it shows.
  const seat = (c: BoardColour, indices: number[]): void => {
    const need = hooksNeeded(c)
    let got = 0
    for (const idx of indices) {
      if (got >= need) break
      if (hooks[idx] === null) {
        hooks[idx] = c.id
        got += 1
      }
    }
    shown[c.id] = Math.min(Math.max(0, c.pairs), got * c.perHook)
  }

  // Board b (1 = top) is panel index (panels − b) counted from the bottom.
  const boardHooks = (b: number): number[] => {
    const start = (panels - b) * perBoard
    return Array.from({ length: perBoard }, (_, j) => start + j)
  }

  for (const c of args.colours) {
    if (!validBoard(c.board)) continue
    const b = c.board as number
    seat(c, boardHooks(b))
    chosen.set(b, (chosen.get(b) ?? 0) + Math.max(0, c.pairs))
    holds.set(b, (holds.get(b) ?? 0) + (shown[c.id] ?? 0))
  }

  const free: number[] = []
  for (let b = 1; b <= panels; b += 1) free.push(...boardHooks(b))
  let anyBoardUnfitted = 0
  for (const c of args.colours) {
    if (validBoard(c.board)) continue
    seat(c, free)
    anyBoardUnfitted += Math.max(0, c.pairs) - (shown[c.id] ?? 0)
  }

  const boards: BoardReport[] = [...chosen.keys()]
    .sort((x, y) => x - y)
    .map((b) => ({ board: b, chosen: chosen.get(b) ?? 0, holds: holds.get(b) ?? 0 }))

  return { hooks, shown, boards, anyBoardUnfitted }
}
