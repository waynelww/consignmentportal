// Event Layout Builder — pegboard boards: which board each colour hangs on, and how its
// hooks fill the rack. Pure: no React, no three.js, no I/O.
//
// A pegboard rack has `panels` boards: its stock panels (rack-hooks.ts rackPanels; at most 4, so a 5-panel
// rack offers the top 4; with no recipe, 4 for a full-height rack and 3 for a short one). Board 1 is the TOP board. Each board
// has `perBoard` hooks, counted left to right. Each colour has whole hooks (rack-hooks.ts);
// its pairs are hooks × pairs per hook.
//
//   1. A colour pinned to a board takes that board's hooks, left to right, in the order
//      the colours were chosen. The board limit is enforced in rack-hooks.ts.
//   2. "Any board" colours take the hooks still free, from the top board down, left to right.
//
// Boards only change where stock hangs. Hooks given out are what the totals count.
import { pegboardSpecFor } from './racks'
import { MAX_STOCK_PANELS } from './rack-hooks'
import type { FixtureDef, PlacedFixture } from './types'

/**
 * How many boards a rack offers in the picker: its recipe's pegboard panels (or the default), at most 4. The
 * panels below the top 4 of a 5-panel rack are never stocked. The placed rack's own count is rackPanels.
 */
export function boardCountFor(def: Pick<FixtureDef, 'name' | 'height' | 'unit' | 'width' | 'depth' | 'recipe'>, cellMetres: number): number {
  return Math.min(MAX_STOCK_PANELS, pegboardSpecFor({ def, cellMetres, hooksPerBoard: 6, partName: () => '' }).panels)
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
  /** Whole hooks this colour has on the rack (rack-hooks.ts). */
  hooks: number
  /** Pairs one hook holds for this colour (pairsPerHook). */
  perHook: number
  /** Chosen board (1 = top), or null for Any board. */
  board: number | null
}

export interface BoardReport {
  board: number
  /** Hooks of the colours pinned to this board that are on its hooks. */
  hooks: number
}

export interface HookAllocation {
  /** One entry per hook in drawing order (bottom board first, left to right): the colour on it, or null. */
  hooks: (string | null)[]
  /** Pairs shown per colour: the hooks it has on the rack × pairs per hook. */
  shown: Record<string, number>
  /** One report per board that has a colour pinned to it, top board first. */
  boards: BoardReport[]
  /** Hooks of Any-board colours that found no free hook (0 when the rack's hooks are not over-given). */
  anyBoardUnseated: number
}

/**
 * Places each colour's hooks on a pegboard rack. Pure and deterministic: the 3D view draws
 * `hooks`, the inspector reads `boards`. Pinned colours take their board's hooks first, left to
 * right, then Any-board colours take the free hooks from the top board down.
 */
export function allocateHooks(args: { panels: number; perBoard: number; colours: BoardColour[] }): HookAllocation {
  const panels = Math.max(0, Math.floor(args.panels))
  const perBoard = Math.max(0, Math.floor(args.perBoard))
  const hooks: (string | null)[] = new Array(panels * perBoard).fill(null)
  const shown: Record<string, number> = {}
  const pinnedOn = new Map<number, number>()
  const validBoard = (b: number | null) => b != null && Number.isInteger(b) && b >= 1 && b <= panels
  let anyBoardUnseated = 0

  // Takes the first free hooks in `indices` that the colour needs; sets what it shows.
  const seat = (c: BoardColour, indices: number[]): number => {
    let got = 0
    for (const idx of indices) {
      if (got >= Math.max(0, c.hooks)) break
      if (hooks[idx] === null) {
        hooks[idx] = c.id
        got += 1
      }
    }
    shown[c.id] = got * Math.max(0, c.perHook)
    return got
  }

  // Board b (1 = top) is panel index (panels − b) counted from the bottom.
  const boardHooks = (b: number): number[] => {
    const start = (panels - b) * perBoard
    return Array.from({ length: perBoard }, (_, j) => start + j)
  }

  for (const c of args.colours) {
    if (!validBoard(c.board)) continue
    const b = c.board as number
    const got = seat(c, boardHooks(b))
    pinnedOn.set(b, (pinnedOn.get(b) ?? 0) + got)
  }

  const free: number[] = []
  for (let b = 1; b <= panels; b += 1) free.push(...boardHooks(b))
  for (const c of args.colours) {
    if (validBoard(c.board)) continue
    const got = seat(c, free)
    anyBoardUnseated += Math.max(0, c.hooks) - got
  }

  const boards: BoardReport[] = [...pinnedOn.keys()]
    .sort((x, y) => x - y)
    .map((b) => ({ board: b, hooks: pinnedOn.get(b) ?? 0 }))

  return { hooks, shown, boards, anyBoardUnseated }
}
