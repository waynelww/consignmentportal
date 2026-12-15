// Event Layout Builder — a colour (product) can be on only one pegboard rack in a layout. Pure: no I/O.
//
// "Rack" here means a pegboard rack (a recipe with a pegboard panel). Tables and boxes are not included.
// Old layouts can already have the same colour on two racks: they load and save, and show a warning.
// A save that makes a new duplicate is refused (saveLayout, server.ts). Auto never takes a colour another
// rack has (auto-colours.ts).
import { pegboardPanels } from './rack-hooks'
import type { FixtureDef, LayoutContent, PlacedFixture } from './types'

type Defs = Map<string, Pick<FixtureDef, 'recipe' | 'name'>>

/** True for a pegboard rack: a placed fixture whose recipe has a pegboard panel. */
export function isPegboardItem(item: Pick<PlacedFixture, 'fixture_id'>, defs: Defs): boolean {
  return pegboardPanels(defs.get(item.fixture_id)) > 0
}

/** Pegboard racks in plan order: top-left first (row by row from the top, then left to right). */
export function racksInPlanOrder<T extends Pick<PlacedFixture, 'id' | 'x' | 'y'>>(items: T[]): T[] {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The rack's name in the plan, numbered among racks of the same fixture ("Regular rack 2").
 * Same numbering as the change log (diff.ts copyLabel).
 */
export function rackName(content: LayoutContent, item: Pick<PlacedFixture, 'id' | 'fixture_id'>, defs: Defs): string {
  const copies = content.items.filter((i) => i.fixture_id === item.fixture_id)
  const n = copies.findIndex((i) => i.id === item.id) + 1
  return `${defs.get(item.fixture_id)?.name ?? 'Rack'} ${n}`
}

/** Colour id → the pegboard racks that hold it, in items order. */
export function colourHolders(content: LayoutContent, defs: Defs): Map<string, PlacedFixture[]> {
  const out = new Map<string, PlacedFixture[]>()
  for (const item of content.items) {
    if (!isPegboardItem(item, defs)) continue
    for (const pid of new Set(item.product_ids)) {
      const list = out.get(pid) ?? []
      list.push(item)
      out.set(pid, list)
    }
  }
  return out
}

/** Colours on more than one pegboard rack: colour id → those racks. */
export function duplicateColours(content: LayoutContent, defs: Defs): Map<string, PlacedFixture[]> {
  const out = new Map<string, PlacedFixture[]>()
  for (const [pid, racks] of colourHolders(content, defs)) if (racks.length > 1) out.set(pid, racks)
  return out
}

/**
 * For the colour picker of one rack: the colours that another pegboard rack already has, each with
 * that rack's name ("Regular rack 2"). Those colours cannot be picked on this rack.
 */
export function coloursOnOtherRacks(content: LayoutContent, defs: Defs, itemId: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const item of content.items) {
    if (item.id === itemId || !isPegboardItem(item, defs)) continue
    for (const pid of item.product_ids) if (!out.has(pid)) out.set(pid, rackName(content, item, defs))
  }
  return out
}

/** One-line warnings for the Plan and the rack panel: "Aqua Blue is on 2 racks". */
export function duplicateWarnings(content: LayoutContent, defs: Defs, colourLabel: (pid: string) => string): string[] {
  return [...duplicateColours(content, defs)].map(([pid, racks]) => `${colourLabel(pid)} is on ${racks.length} racks`)
}

/**
 * Save guard: the messages for colours that `next` puts on more racks than `prev` did, when they are on
 * two or more racks now. A duplicate that was already in `prev` is not new, so an old layout still saves.
 */
export function newDuplicateMessages(prev: LayoutContent | null, next: LayoutContent, defs: Defs, colourLabel: (pid: string) => string): string[] {
  const before = colourHolders(prev ?? { ...next, items: [] }, defs)
  const after = colourHolders(next, defs)
  const out: string[] = []
  for (const [pid, racks] of after) {
    const was = before.get(pid)?.length ?? 0
    if (racks.length < 2 || racks.length <= was) continue
    const names = racks.map((r) => rackName(next, r, defs)).join(' and ')
    out.push(`${colourLabel(pid)} is on ${names}. A colour can be on only one rack: take it off one of them and save again.`)
  }
  return out
}

/** The one-line warnings for the colours on one rack ("Aqua Blue is on 2 racks"), for the rack panel. */
export function duplicateWarningsOn(content: LayoutContent, defs: Defs, itemId: string, colourLabel: (pid: string) => string): string[] {
  const item = content.items.find((i) => i.id === itemId)
  if (!item) return []
  const dup = duplicateColours(content, defs)
  return item.product_ids.filter((pid) => dup.has(pid)).map((pid) => `${colourLabel(pid)} is on ${dup.get(pid)!.length} racks`)
}
