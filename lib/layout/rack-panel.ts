// Event Layout Builder — maths behind the rack inspector (Plan tab). Pure: no React, no I/O.
//
// The inspector (components/layout/LayoutBuilder.tsx, RackHookEditor.tsx) shows only the header
// line, the colours with − / + / ×, and the type chips. The rules are unchanged and live in
// rack-hooks.ts (limits, fitting) and colour-mode.ts (Auto/Manual). This file holds the small steps
// the panel takes, so they can be tested without a browser.
import { itemHooks, pairsPerHook, type HookPairs } from './hooks'
import { hookUsage, maxHooksFor, pegboardPanels, rackHooks, seatsOf, startingHooks } from './rack-hooks'
import { pruneBoards } from './boards'
import type { FixtureDef, HookType, HooksPerBoard, PlacedFixture } from './types'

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
  const panels = pegboardPanels(def)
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
  const panels = pegboardPanels(def)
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
  const panels = pegboardPanels(def)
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
