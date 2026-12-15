// Event Layout Builder — automatic colours and hooks for pegboard racks. Pure: no I/O.
//
// Auto racks take their colours from the ranking (lib/event-history/ranking.ts, built by
// auto-server.ts). Hooks come from the same allocation and limits the editor uses:
//   - every colour gets at least 1 hook; the rest go to better sellers (allocateHooks)
//   - never more hooks than the rack holds; a colour pinned to a board is capped by that board
//   - pairs per hook are unchanged (rack-hooks.ts / hooks.ts)
// A colour is on one rack only: a colour another pegboard rack already has (Manual, or an Auto rack that
// is not being refreshed) is skipped, and Auto racks are filled in plan order (top-left first), so the
// next best seller of that type is taken instead. See rack-colours.ts.
// Manual racks, Final layouts and boxes/tables are never touched.
import { allocateHooks, type TypeRankPick } from '../event-history/ranking'
import { normaliseColourModes, colourModeOf, sameFill, fillOf } from './colour-mode'
import { itemHooks, layoutHooks } from './hooks'
import { fitHooks, hookUsage, maxHooksFor, pegboardPanels, rackPanels, validBoard, type HookSeat, type RackLimits } from './rack-hooks'
import { racksInPlanOrder } from './rack-colours'
import { PRODUCT_TYPE_LABELS, type FixtureDef, type HookType, type HooksPerBoard, type LayoutContent, type LayoutProductType, type PlacedFixture } from './types'

export type Rankings = Map<LayoutProductType, TypeRankPick[]>

export interface AutoRackFill {
  product_ids: string[]
  hooks: Record<string, number>
  boards: Record<string, number>
}

export interface AutoResponse {
  /** Racks whose colours, hooks or boards changed (saved, or to be merged into the draft). */
  changed: string[]
  /** The saved version after an auto save; null for a preview. */
  version: number | null
  /** One history line per changed rack. */
  lines: string[]
  /** New fill for each changed rack. */
  racks: Record<string, AutoRackFill>
  /** Reasons for every Auto rack asked about: colour id → text. */
  reasons: Record<string, Record<string, string>>
  /** The layout is Final: nothing is refreshed. */
  final: boolean
}

export interface AutoRackPlan {
  product_ids: string[]
  hooks: Record<string, number>
  boards: Record<string, number>
  /** Colour id → the reason shown on tap, e.g. "Sold 42 pairs over 6 past event days". */
  reasons: Record<string, string>
}

/** The line shown on tap next to an Auto colour. Numbers come from the ranking, never stored. */
export function autoReason(p: TypeRankPick): string {
  if (p.source === 'history') {
    const d = p.eventDays
    return `Sold ${p.pairs} pairs over ${d} past event day${d === 1 ? '' : 's'}`
  }
  if (p.source === 'sales') return `Sold ${p.pairs} pairs in consignment stores, last 90 days`
  return 'No sales yet: kept so the rack is not empty'
}

/** "Regular rack 1 (Half)": the fixture name, its number among racks of that fixture, and the types. */
export function rackLabel(content: LayoutContent, item: PlacedFixture, defs: Map<string, FixtureDef>): string {
  const same = content.items.filter((i) => i.fixture_id === item.fixture_id)
  const n = same.findIndex((i) => i.id === item.id) + 1
  const name = defs.get(item.fixture_id)?.name ?? 'Rack'
  const types = item.types.map((t) => PRODUCT_TYPE_LABELS[t]).join(' + ')
  return `${name} ${n}${types ? ` (${types})` : ''}`
}

export function autoLine(label: string): string {
  return `Auto colours: ${label} refreshed from latest sales`
}

/**
 * Plan for one Auto rack: the colours (best first, types interleaved so a mixed rack shows
 * each type), their hooks, and the boards they keep. Null when the rack has no pegboard panel
 * or no type yet. `exclude` = colours that another rack already has: they are never picked here.
 */
export function planAutoRack(
  item: PlacedFixture,
  def: Pick<FixtureDef, 'recipe'>,
  layout: { perBoard: HooksPerBoard; type: HookType },
  rankings: Rankings,
  exclude: Set<string> = new Set(),
): AutoRackPlan | null {
  const panels = rackPanels(item, def)
  if (panels === 0 || item.types.length === 0) return null
  const eff = itemHooks(item, layout)
  const limits: RackLimits = { panels, perBoard: eff.perBoard }
  const capacity = panels * eff.perBoard

  const lists = item.types.map((t) => (rankings.get(t) ?? []).filter((p) => !exclude.has(p.colour)))
  const picks: TypeRankPick[] = []
  const typeOf = new Map<string, LayoutProductType>()
  const seen = new Set<string>()
  for (let round = 0; picks.length < capacity; round++) {
    let any = false
    lists.forEach((list, i) => {
      const p = list[round]
      if (!p) return
      any = true
      if (seen.has(p.colour) || picks.length >= capacity) return
      seen.add(p.colour)
      picks.push(p)
      typeOf.set(p.colour, item.types[i])
    })
    if (!any) break
  }
  if (picks.length === 0) return { product_ids: [], hooks: {}, boards: {}, reasons: {} }

  const alloc = allocateHooks(picks.map((p) => ({ colour: p.colour, score: p.score })), capacity)
  const seats: HookSeat[] = picks.map((p) => ({
    id: p.colour,
    board: validBoard(item.boards?.[p.colour], panels) ? (item.boards as Record<string, number>)[p.colour] : null,
    hooks: alloc.get(p.colour) ?? 0,
  }))
  const hooks = fitHooks(seats, limits)
  // Hooks a pinned board could not take go to the colours that still have room, best first.
  for (let progress = true; progress; ) {
    progress = false
    const u = hookUsage(seats, hooks, limits)
    if (u.used >= u.total) break
    for (const s of seats) {
      const cur = hooks[s.id] ?? 0
      if (maxHooksFor(seats, s.id, hooks, limits).max > cur) {
        hooks[s.id] = cur + 1
        progress = true
        break
      }
    }
  }

  const boards: Record<string, number> = {}
  for (const s of seats) if (s.board != null) boards[s.id] = s.board
  const reasons: Record<string, string> = {}
  for (const p of picks) reasons[p.colour] = autoReason(p)
  return { product_ids: picks.map((p) => p.colour), hooks, boards, reasons }
}

export interface AutoApplyResult {
  /** The content with every Auto rack that changed filled in. Input is never mutated. */
  content: LayoutContent
  /** Items whose colours, hooks or boards changed. Empty = nothing to save. */
  changed: string[]
  /** Plans for the Auto racks asked for (changed or not), for the reasons on screen. */
  plans: Record<string, AutoRackPlan>
  /** One history line per changed rack. */
  lines: string[]
}

/**
 * Refreshes Auto racks. `only` limits it to some racks (Back to auto, a new type, a panel change). A Manual
 * rack, a rack that is not a pegboard rack, or any rack in a Final layout is left as it is.
 * `content` must already be materialised (rack-hooks.ts).
 *
 * A colour is on one rack only. Colours on racks that are not refreshed here (Manual racks, and Auto racks
 * left out by `only`) are taken. The refreshed Auto racks are then filled in plan order (top-left first),
 * each skipping the colours already taken, so the next best seller of its type is used.
 */
export function applyAutoRacks(
  content: LayoutContent,
  opts: { defs: Map<string, FixtureDef>; rankings: Rankings; final: boolean; only?: Set<string> | null },
): AutoApplyResult {
  const base = normaliseColourModes(content)
  const empty: AutoApplyResult = { content: base, changed: [], plans: {}, lines: [] }
  if (opts.final) return empty

  const layout = layoutHooks(base)
  const isRack = (item: PlacedFixture) => pegboardPanels(opts.defs.get(item.fixture_id)) > 0
  const refreshed = base.items.filter(
    (item) => isRack(item) && colourModeOf(item) === 'auto' && (!opts.only || opts.only.has(item.id)),
  )
  const refreshIds = new Set(refreshed.map((i) => i.id))

  const taken = new Set<string>()
  for (const item of base.items) {
    if (!isRack(item) || refreshIds.has(item.id)) continue
    for (const pid of item.product_ids) taken.add(pid)
  }

  const plans: Record<string, AutoRackPlan> = {}
  const changed: string[] = []
  const lines: string[] = []
  const replaced = new Map<string, PlacedFixture>()
  for (const item of racksInPlanOrder(refreshed)) {
    const def = opts.defs.get(item.fixture_id)
    const plan = def ? planAutoRack(item, def, layout, opts.rankings, taken) : null
    if (!plan) {
      // Nothing to plan (no type yet): the rack keeps its colours, so they stay taken.
      for (const pid of item.product_ids) taken.add(pid)
      continue
    }
    plans[item.id] = plan
    for (const pid of plan.product_ids) taken.add(pid)
    const next = { product_ids: plan.product_ids, hooks: plan.hooks, boards: plan.boards }
    if (sameFill(fillOf(item), fillOf(next))) continue
    changed.push(item.id)
    lines.push(autoLine(rackLabel(base, item, opts.defs)))
    const { pairs: _p, auto_pairs: _a, ...rest } = item
    const out: PlacedFixture = { ...rest, product_ids: plan.product_ids, hooks: plan.hooks, colour_mode: 'auto' }
    if (Object.keys(plan.boards).length > 0) out.boards = plan.boards
    else delete out.boards
    replaced.set(item.id, out)
  }
  if (changed.length === 0) return { content: base, changed, plans, lines }
  return { content: { ...base, items: base.items.map((i) => replaced.get(i.id) ?? i) }, changed, plans, lines }
}
