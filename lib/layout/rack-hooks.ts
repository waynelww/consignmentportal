// Event Layout Builder — hooks per colour on a pegboard rack. Pure: no React, no I/O.
//
// A pegboard rack (a recipe with a pegboard panel) holds hooks, not typed pairs:
//   hooks per colour  = whole hooks, saved as PlacedFixture.hooks (colour id → hooks)
//   pairs per colour  = hooks × pairs per hook for the colour's type and the rack's hook type
//   rack limit        = panels × hooks per board; hooks given out can never exceed it
//   board limit       = a colour pinned to board b uses b's hooks; each board holds hooksPerBoard
//
// Older layouts store pairs (automatic split, or typed by hand). They are converted on read:
//   hooks = ceil(pairs ÷ pairs per hook), capped to what fits.
// Nothing is saved until the layout is saved; the conversion is only a change once it is saved.
import { itemHooks, layoutHooks, pairsPerHook, type HookPairs } from './hooks'
import { normaliseColourModes } from './colour-mode'
import type { FixtureDef, HookType, HooksPerBoard, LayoutContent, PlacedFixture } from './types'

/** Pegboard panels in a fixture's recipe (0 when it has no recipe or no pegboard line). */
export function pegboardPanels(def: Pick<FixtureDef, 'recipe'> | undefined): number {
  return (def?.recipe ?? []).filter((l) => l.role === 'pegboard').reduce((s, l) => s + l.qty, 0)
}

/** Most panels a rack is ever stocked on. A 5-panel rack (2 m) can hang socks on the top 4; the bottom one is always empty. */
export const MAX_STOCK_PANELS = 4

/**
 * Stock panels a rack runs with when nothing is stored: 3. A 2 m rack (5 panels) hangs socks on the top 3; the
 * 4th panel is optional (stored `panels: 4`) and the 5th is always empty.
 */
export const DEFAULT_STOCK_PANELS = 3

/** Default stock panels for a recipe with this many pegboard panels: 3 on a recipe of 4 or more, else all of them. */
export function defaultStockPanels(recipePanels: number): number {
  return recipePanels >= MAX_STOCK_PANELS ? DEFAULT_STOCK_PANELS : Math.max(0, recipePanels)
}

/** The Stock panels 3 | 4 switch is offered on a pegboard rack whose recipe has 4 or more panels. */
export function offersStockPanels(def: Pick<FixtureDef, 'recipe'> | undefined): boolean {
  return pegboardPanels(def) >= MAX_STOCK_PANELS
}

/**
 * Stock panels a placed rack runs with: the panels that carry hooks, counted from the top. On a recipe with 4 or
 * more panels the default (no `panels` stored) is 3; stored `panels: 4` uses the 4th panel too, and `panels: 3`
 * stays 3. The panels below the stock panels are bare. A recipe with fewer than 4 panels stocks all of them
 * (short racks: 3).
 */
export function rackPanels(item: Pick<PlacedFixture, 'panels'>, def: Pick<FixtureDef, 'recipe'> | undefined): number {
  const recipe = pegboardPanels(def)
  if (recipe < MAX_STOCK_PANELS) return recipe
  return item.panels === MAX_STOCK_PANELS ? MAX_STOCK_PANELS : DEFAULT_STOCK_PANELS
}

export interface RackLimits {
  /** Boards on the rack (board 1 is the top). */
  panels: number
  /** Hooks on each board. */
  perBoard: number
}

/** One colour on a rack: its board (1 = top, null = Any board) and how many hooks it has. */
export interface HookSeat {
  id: string
  board: number | null
  hooks: number
}

export interface RackHooks {
  /** Hooks per colour on this rack, fitted to the rack and to each board. */
  hooks: Record<string, number>
  /** The item has no saved hooks yet: they were converted from pairs on read. */
  legacy: boolean
  /** The converted pairs were typed by hand (not the automatic split). */
  typed: boolean
  limits: RackLimits
}

/** Whole, non-negative number of hooks. */
function whole(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** A board number that exists on this rack. Anything else is Any board. */
export function validBoard(board: number | null | undefined, panels: number): board is number {
  return board != null && Number.isInteger(board) && board >= 1 && board <= panels
}

/** Seats for every colour on the item, in the order chosen. */
export function seatsOf(item: Pick<PlacedFixture, 'product_ids' | 'boards'>, panels: number): HookSeat[] {
  return item.product_ids.map((pid) => {
    const b = item.boards?.[pid]
    return { id: pid, board: validBoard(b, panels) ? b : null, hooks: 0 }
  })
}

/**
 * Clamps hooks to the rack and to each board, in the order given. Colours pinned to a board
 * use that board first; Any-board colours then take what the rack has left. Nothing is moved
 * between colours here: a colour that does not fit gets fewer hooks.
 */
export function fitHooks(seats: HookSeat[], limits: RackLimits): Record<string, number> {
  const boardLeft = new Map<number, number>()
  let rackLeft = limits.panels * limits.perBoard
  const out: Record<string, number> = {}
  for (const s of seats) {
    if (!validBoard(s.board, limits.panels)) continue
    const left = boardLeft.get(s.board) ?? limits.perBoard
    const take = Math.min(whole(s.hooks), left, rackLeft)
    boardLeft.set(s.board, left - take)
    rackLeft -= take
    out[s.id] = take
  }
  for (const s of seats) {
    if (validBoard(s.board, limits.panels)) continue
    const take = Math.min(whole(s.hooks), rackLeft)
    rackLeft -= take
    out[s.id] = take
  }
  return out
}

/** Hooks given out on the rack, and on each board by the colours pinned to it. */
export function hookUsage(seats: HookSeat[], hooks: Record<string, number>, limits: RackLimits): { used: number; total: number; byBoard: Map<number, number> } {
  let used = 0
  const byBoard = new Map<number, number>()
  for (const s of seats) {
    const h = hooks[s.id] ?? 0
    used += h
    if (validBoard(s.board, limits.panels)) byBoard.set(s.board, (byBoard.get(s.board) ?? 0) + h)
  }
  return { used, total: limits.panels * limits.perBoard, byBoard }
}

/**
 * The most hooks a colour can have now, and the reason when the limit is the rack or its
 * board. The + button and the input use this; it counts the colour's own hooks as free.
 */
export function maxHooksFor(seats: HookSeat[], id: string, hooks: Record<string, number>, limits: RackLimits): { max: number; reason: string | null } {
  const me = seats.find((s) => s.id === id)
  if (!me) return { max: 0, reason: null }
  const current = hooks[id] ?? 0
  const u = hookUsage(seats, hooks, limits)
  const rackMax = Math.max(0, u.total - (u.used - current))
  if (validBoard(me.board, limits.panels)) {
    const boardUsed = u.byBoard.get(me.board) ?? 0
    const boardMax = Math.max(0, limits.perBoard - (boardUsed - current))
    if (boardMax < rackMax) return { max: boardMax, reason: `Board ${me.board} is full: ${boardUsed} / ${limits.perBoard} hooks` }
  }
  return { max: rackMax, reason: rackMax <= current ? `No free hooks: ${u.used} / ${u.total} used on this rack` : null }
}

/** Hooks a newly added colour starts with: one, if the rack has a free hook, otherwise none. */
export function startingHooks(seats: HookSeat[], hooks: Record<string, number>, limits: RackLimits): number {
  const u = hookUsage(seats, hooks, limits)
  return u.total - u.used > 0 ? 1 : 0
}

/**
 * Takes hooks off a Manual rack that no longer fits (fewer panels). One hook at a time from the colour
 * with the most hooks, first in order on a tie, until every board and the rack are within their limits.
 * Returns the new hooks and how many were taken off.
 */
export function trimToFit(seats: HookSeat[], hooks: Record<string, number>, limits: RackLimits): { hooks: Record<string, number>; trimmed: number } {
  const out = { ...hooks }
  let trimmed = 0
  for (;;) {
    const u = hookUsage(seats, out, limits)
    const overBoards = new Set([...u.byBoard].filter(([, n]) => n > limits.perBoard).map(([b]) => b))
    if (u.used <= u.total && overBoards.size === 0) break
    let pick: HookSeat | null = null
    for (const s of seats) {
      if (overBoards.size > 0 && !(validBoard(s.board, limits.panels) && overBoards.has(s.board))) continue
      if ((out[s.id] ?? 0) <= 0) continue
      if (!pick || (out[s.id] ?? 0) > (out[pick.id] ?? 0)) pick = s
    }
    if (!pick) break
    out[pick.id] = (out[pick.id] ?? 0) - 1
    trimmed += 1
  }
  return { hooks: out, trimmed }
}

/**
 * The automatic split: the rack's hooks shared evenly between the colours, in order, with the
 * leftover hooks going to the first colours. A colour pinned to a board is capped by that board;
 * hooks the boards cannot take go to the Any-board colours, one each in turn. Whole hooks only.
 */
export function autoSplitHooks(seats: HookSeat[], limits: RackLimits): Record<string, number> {
  const n = seats.length
  if (n === 0) return {}
  const total = limits.panels * limits.perBoard
  const base = Math.floor(total / n)
  const extra = total % n
  const wanted = seats.map((s, i) => ({ ...s, hooks: base + (i < extra ? 1 : 0) }))
  const out = fitHooks(wanted, limits)
  const anyBoard = seats.filter((s) => !validBoard(s.board, limits.panels))
  let left = total - Object.values(out).reduce((s, h) => s + h, 0)
  while (left > 0 && anyBoard.length > 0) {
    for (const s of anyBoard) {
      if (left <= 0) break
      out[s.id] = (out[s.id] ?? 0) + 1
      left -= 1
    }
  }
  return out
}

/**
 * Hooks per colour for a pegboard rack: the saved hooks, fitted to the rack and its boards,
 * or — for an older layout — converted from its pairs.
 */
export function rackHooks(
  item: Pick<PlacedFixture, 'product_ids' | 'boards' | 'hooks' | 'pairs' | 'auto_pairs' | 'hooks_per_board' | 'hook_type' | 'panels'>,
  def: Pick<FixtureDef, 'recipe'>,
  layout: { perBoard: HooksPerBoard; type: HookType },
  pairs: HookPairs,
  categoryOf: (pid: string) => string,
): RackHooks {
  const panels = rackPanels(item, def)
  const eff = itemHooks(item, layout)
  const limits: RackLimits = { panels, perBoard: eff.perBoard }
  const seats = seatsOf(item, panels)
  if (item.hooks) {
    // Saved hooks that no longer fit (e.g. an old layout read at 3 stock panels) are taken off the colour with
    // the most hooks first (trimToFit), the same rule as a hand change of the panels.
    const saved = seats.map((s) => ({ ...s, hooks: item.hooks?.[s.id] ?? 0 }))
    const fit = trimToFit(saved, Object.fromEntries(saved.map((s) => [s.id, whole(s.hooks)])), limits)
    const trimmed = saved.map((s) => ({ ...s, hooks: fit.hooks[s.id] ?? 0 }))
    return { hooks: fitHooks(trimmed, limits), legacy: false, typed: false, limits }
  }
  // Older layout: pairs. The automatic split gave every colour the same whole share of hooks.
  const typed = item.auto_pairs === false
  const each = seats.length > 0 ? Math.floor((panels * eff.perBoard) / seats.length) : 0
  const converted = seats.map((s) => {
    if (!typed) return { ...s, hooks: each }
    const per = pairsPerHook(eff.type, categoryOf(s.id), pairs)
    const typedPairs = Math.max(0, item.pairs?.[s.id] ?? 0)
    return { ...s, hooks: per > 0 ? Math.ceil(typedPairs / per) : 0 }
  })
  return { hooks: fitHooks(converted, limits), legacy: true, typed, limits }
}

/**
 * The layout with every pegboard rack that has no saved hooks converted to hooks. Only
 * `typed` lists the racks whose pairs were typed by hand, for the one-time note.
 */
export function materialiseHooks(
  rawContent: LayoutContent,
  defs: Map<string, FixtureDef>,
  pairs: HookPairs,
  categoryOf: (pid: string) => string,
): { content: LayoutContent; typed: string[] } {
  // Every item gets an explicit Auto/Manual mode (colour-mode.ts); older racks with colours are Manual.
  const content = normaliseColourModes(rawContent)
  const layout = layoutHooks(content)
  const typed: string[] = []
  const items = content.items.map((item) => {
    const def = defs.get(item.fixture_id)
    if (!def || item.hooks !== undefined || pegboardPanels(def) === 0) return item
    const r = rackHooks(item, def, layout, pairs, categoryOf)
    if (r.typed) typed.push(item.id)
    // The pairs and the automatic flag are dropped: from now on the rack is counted in hooks.
    const { pairs: _pairs, auto_pairs: _auto, ...rest } = item
    return { ...rest, hooks: r.hooks }
  })
  return { content: { ...content, items }, typed }
}

/**
 * Keeps `panels` only on a pegboard recipe with 4 or more panels (the only racks the toggle is offered on).
 * Any other fixture's value is dropped before the save, as stack counts are (stacks.ts).
 */
export function withoutStrayPanels(content: LayoutContent, defs: Map<string, Pick<FixtureDef, 'recipe'>>): LayoutContent {
  const stray = (i: PlacedFixture) => i.panels !== undefined && !offersStockPanels(defs.get(i.fixture_id))
  if (!content.items.some(stray)) return content
  return {
    ...content,
    items: content.items.map((i) => {
      if (!stray(i)) return i
      const { panels: _panels, ...rest } = i
      return rest
    }),
  }
}
