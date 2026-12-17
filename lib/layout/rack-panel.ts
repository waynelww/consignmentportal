// Event Layout Builder — maths behind the rack inspector (Plan tab). Pure: no React, no I/O.
//
// The inspector (components/layout/LayoutBuilder.tsx, RackHookEditor.tsx) shows only the header
// line, the colours with − / + / ×, and the type chips. The rules are unchanged and live in
// rack-hooks.ts (limits, fitting) and colour-mode.ts (Auto/Manual). This file holds the small steps
// the panel takes, so they can be tested without a browser.
import { itemHooks, pairsPerHook, type HookPairs } from './hooks'
import { hookUsage, maxHooksFor, rackHooks, rackPanels, seatsOf, startingHooks, trimToFit } from './rack-hooks'
import { pruneBoards } from './boards'
import type { FixtureDef, HookType, HooksPerBoard, PlacedFixture, RackPanelCount } from './types'

/** Colour name without the SKU prefix: "Plain Series - Crew - Classic Black" → "Classic Black". */
export function colourName(c: { name: string } | undefined): string {
  if (!c) return 'Removed colour'
  const parts = c.name.split(' - ')
  return parts[parts.length - 1] || c.name
}

export interface RackSummary {
  /** Hooks given out on the rack. */
  used: number
  /** Hooks the rack holds (panels × hooks per board). */
  total: number
  /** Pairs on display: each colour's hooks × pairs per hook. */
  pairs: number
}

/** The header line of the inspector: hooks used / hooks on the rack, and the pairs on display. */
export function rackSummary(
  item: PlacedFixture,
  def: FixtureDef,
  layout: { perBoard: HooksPerBoard; type: HookType },
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
): RackSummary {
  const panels = rackPanels(item, def)
  const eff = itemHooks(item, layout)
  const r = rackHooks(item, def, layout, hookPairs, categoryOf)
  const usage = hookUsage(seatsOf(item, panels), r.hooks, r.limits)
  const pairs = item.product_ids.reduce((s, pid) => s + (r.hooks[pid] ?? 0) * pairsPerHook(eff.type, categoryOf(pid), hookPairs), 0)
  return { used: usage.used, total: usage.total, pairs }
}

/** Saves whole hooks for every colour and drops the older pairs fields (the rack counts in hooks now). */
export function withRackHooks(item: PlacedFixture, hooks: Record<string, number>): PlacedFixture {
  const next: PlacedFixture = { ...item, hooks }
  delete next.pairs
  delete next.auto_pairs
  return next
}

/**
 * One step of the − / + buttons for a colour. Never below 0, and never past what the rack or the
 * colour's board still has free. A colour that is not on the rack is left alone.
 */
export function stepRackHooks(
  item: PlacedFixture,
  def: FixtureDef,
  layout: { perBoard: HooksPerBoard; type: HookType },
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
  pid: string,
  delta: 1 | -1,
): PlacedFixture {
  if (!item.product_ids.includes(pid)) return item
  const panels = rackPanels(item, def)
  const r = rackHooks(item, def, layout, hookPairs, categoryOf)
  const seats = seatsOf(item, panels).map((s) => ({ ...s, hooks: r.hooks[s.id] ?? 0 }))
  const current = r.hooks[pid] ?? 0
  const { max } = maxHooksFor(seats, pid, r.hooks, r.limits)
  const next = Math.max(0, Math.min(max, current + delta))
  return withRackHooks(item, { ...r.hooks, [pid]: next })
}

/**
 * Adds or removes a colour on a pegboard rack. A new colour takes one free hook (none when the rack
 * is full). Removing a colour drops its hooks, so they are free for the others, and unpins its board.
 */
export function toggleRackColour(
  it: PlacedFixture,
  pid: string,
  def: FixtureDef,
  layout: { perBoard: HooksPerBoard; type: HookType },
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
): PlacedFixture {
  const panels = rackPanels(it, def)
  const r = rackHooks(it, def, layout, hookPairs, categoryOf)
  const hooks = { ...r.hooks }
  let product_ids: string[]
  if (it.product_ids.includes(pid)) {
    product_ids = it.product_ids.filter((x) => x !== pid)
    delete hooks[pid]
  } else {
    product_ids = [...it.product_ids, pid]
    hooks[pid] = startingHooks(seatsOf(it, panels), r.hooks, r.limits)
  }
  const next: PlacedFixture = { ...it, product_ids, hooks, boards: pruneBoards(it.boards, product_ids) }
  delete next.pairs
  delete next.auto_pairs
  return next
}

export interface PanelChange {
  item: PlacedFixture
  /** Hooks taken off the rack's colours so they fit the new stock count. 0 when nothing had to go. */
  trimmed: number
  /** Colours pinned to a board that is no longer on the rack: they moved to Any board. */
  movedPins: string[]
}

/**
 * Sets a pegboard rack's stock panels (3 or 4, only for a recipe with 4 or more panels). Choosing 4 saves
 * `panels: 4`; choosing 3 removes the field (missing = 3, the default). Hooks that no longer fit are trimmed
 * from the colour with the most hooks first (trimToFit). A colour pinned to a board that the stock no longer
 * covers (Board 4 with 3 stock panels) moves to Any board.
 */
export function setRackPanels(
  item: PlacedFixture,
  def: FixtureDef,
  panels: RackPanelCount,
  layout: { perBoard: HooksPerBoard; type: HookType },
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
): PanelChange {
  const before = rackHooks(item, def, layout, hookPairs, categoryOf)
  const { panels: _old, boards: oldBoards, ...rest } = item
  const next: PlacedFixture = panels === 4 ? { ...rest, panels: 4 } : rest
  const count = rackPanels(next, def)
  const movedPins: string[] = []
  if (oldBoards) {
    const kept: Record<string, number> = {}
    for (const [pid, b] of Object.entries(oldBoards)) {
      if (Number.isInteger(b) && b >= 1 && b <= count) kept[pid] = b
      else movedPins.push(pid)
    }
    if (Object.keys(kept).length > 0) next.boards = kept
  }
  const seats = seatsOf(next, count).map((s) => ({ ...s, hooks: before.hooks[s.id] ?? 0 }))
  const limits = { panels: count, perBoard: itemHooks(next, layout).perBoard }
  const fit = trimToFit(seats, before.hooks, limits)
  return { item: withRackHooks(next, fit.hooks), trimmed: fit.trimmed, movedPins }
}

/**
 * Sets a pegboard rack's own hooks per panel (6 or 7), saved as PlacedFixture.hooks_per_board. A rack that has
 * no value of its own shows the layout default until this is set. Hooks that no longer fit the new count are
 * trimmed by trimToFit (from the colour with the most hooks first). Going 6 → 7 trims nothing.
 * Boards do not move: a board is a panel, and the panel count does not change.
 */
export function setRackHooksPerPanel(
  item: PlacedFixture,
  def: FixtureDef,
  perBoard: HooksPerBoard,
  layout: { perBoard: HooksPerBoard; type: HookType },
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
): PanelChange {
  const before = rackHooks(item, def, layout, hookPairs, categoryOf)
  const next: PlacedFixture = { ...item, hooks_per_board: perBoard }
  const count = rackPanels(next, def)
  const limits = { panels: count, perBoard }
  const fit = trimToFit(seatsOf(next, count), before.hooks, limits)
  return { item: withRackHooks(next, fit.hooks), trimmed: fit.trimmed, movedPins: [] }
}

/**
 * A rack's own hook type (Medium or Short). Hook counts stay the same; the pairs
 * per hook change (Medium 8 ankle / 6 others, Short 5), so the pairs follow the rack.
 */
export function setRackHookType(item: PlacedFixture, type: HookType): PlacedFixture {
  return { ...item, hook_type: type }
}

export interface StockPanelFit {
  /** Hooks the saved rack holds beyond what its stock panels take (read trimmed, most hooks first). */
  trimmed: number
  /** Colours pinned to a board below the stock panels (read as Any board), with the saved board. */
  pinsOff: { id: string; board: number }[]
}

/**
 * How a saved rack fits its stock panels when it is read: an old layout without `panels` reads as 3 stock
 * panels on a 4- or 5-panel rack, so a Manual rack saved with 24 hooks is read with 18 (rackHooks trims from
 * the colour with the most hooks first) and a pin on Board 4 reads as Any board. Nothing is changed here.
 */
export function stockPanelFit(
  item: PlacedFixture,
  def: FixtureDef,
  layout: { perBoard: HooksPerBoard; type: HookType },
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
): StockPanelFit {
  const count = rackPanels(item, def)
  const pinsOff: { id: string; board: number }[] = []
  for (const pid of item.product_ids) {
    const b = item.boards?.[pid]
    if (Number.isInteger(b) && (b as number) > count) pinsOff.push({ id: pid, board: b as number })
  }
  if (!item.hooks) return { trimmed: 0, pinsOff }
  const read = rackHooks(item, def, layout, hookPairs, categoryOf).hooks
  let saved = 0
  let kept = 0
  for (const pid of item.product_ids) {
    saved += Math.max(0, Math.floor(item.hooks[pid] ?? 0))
    kept += read[pid] ?? 0
  }
  return { trimmed: Math.max(0, saved - kept), pinsOff }
}
