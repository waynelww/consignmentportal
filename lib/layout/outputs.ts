// Event Layout Builder — the two outputs: the Fixtures list and the Stock list.
// Pure: the caller loads the fixtures, products and POS history.
//
// Stock per colour:
//   display = Σ pairs-per-colour over every fixture that carries the colour
//   backup  = pairs-per-day × event days × backup multiplier, rounded up
//             pairs-per-day = pairs sold at past events ÷ event days
//                             those events cover (POS history)
//             a colour with no history uses the average pairs-per-day of
//             its product type (colours of that type with history)
//   total   = display + backup, rounded UP to the nearest 10 pairs for packing
//             (the rounding is added to backup; display is never changed).
//             A colour with 0 total stays 0.

import { PRODUCT_TYPE_LABELS, PRODUCT_TYPES, holdsNoStock, type FixtureDef, type LayoutContent, type PlacedFixture } from './types'
import { stackOf } from './stacks'

/** Packing step: each colour's total (display + backup) is rounded up to this many pairs. */
export const PACK_ROUND_PAIRS = 10

/** Rounds a colour's total pairs up to the packing step (37 → 40, 40 → 40, 0 → 0). */
export function roundPackTotal(pairs: number): number {
  if (pairs <= 0) return 0
  return Math.ceil(pairs / PACK_ROUND_PAIRS - 1e-9) * PACK_ROUND_PAIRS
}
import { gridSize } from './geometry'
import { DEFAULT_HOOK_PAIRS, itemHooks, layoutHooks, pairsPerHook, type HookPairs } from './hooks'
import { pegboardPanels, rackHooks, rackPanels } from './rack-hooks'
import { DEFAULT_SIZE_SETTINGS, estimateSizeRates, type EventSize, type PastEvent, type SizeMethod, type SizeSettings } from './event-size'

export interface OutputProduct {
  id: string
  sku: string
  name: string
  image_url: string | null
  category: string
}

/** Past events that used the POS: each one's size, days and pairs per product id. */
export interface PosHistory {
  events: PastEvent[]
}

export type BackupBasis = 'history' | 'type_average' | 'none'

export interface FixtureUsageRow {
  fixture_id: string
  name: string
  owned: number
  used: number
  over: boolean
  capacity: number
  accessories: { item: string; qty: number }[]
  /** How many placed copies of this fixture are set to list Patches (no count). */
  patches_used: number
  /** Hooks for the placed copies (pegboard racks only): panels × hooks per board. Null = no hooks. */
  hooks: number | null
  /** Hooks given out to colours on the placed copies. Null = no hooks. */
  hooks_used: number | null
  /** The hook maths in words, e.g. "Regular rack: 4 panels × 6 hooks = 24 hooks, 17 given out → 112 pairs". Null = no hooks. */
  maths: string | null
}

export interface StockRow {
  product_id: string
  sku: string
  name: string
  image_url: string | null
  type: string
  display: number
  /** Backup to pack: the estimate plus the packing round-up (see roundPackTotal). */
  backup: number
  /** Backup from sales history alone, before the packing round-up. */
  backup_estimate: number
  /** Pairs added so the total is a whole step of PACK_ROUND_PAIRS. */
  round_up: number
  total: number
  basis: BackupBasis
  pairs_per_day: number
}

export interface StockGroup {
  type: string
  label: string
  rows: StockRow[]
  display: number
  backup: number
  total: number
}

export interface LayoutOutputs {
  grid: { w: number; h: number }
  fixtures: FixtureUsageRow[]
  accessories: { item: string; qty: number }[]
  patches: { fixtures: number }
  stock: StockGroup[]
  totals: { display: number; backup: number; total: number }
  formula: {
    multiplier: number
    event_days: number
    past_event_days: number
    has_history: boolean
    /** The event's size and its multiplier (backup only). */
    event_size: EventSize
    size_multiplier: number
    /** How the backup rates were estimated, with a line of text for the page. */
    size_method: SizeMethod
  }
  warnings: string[]
}

/** Pairs per colour for one placed fixture (auto split, or the typed numbers). */
export function pairsFor(item: PlacedFixture, def: Pick<FixtureDef, 'display_capacity'>): Record<string, number> {
  const n = item.product_ids.length
  if (n === 0) return {}
  const out: Record<string, number> = {}
  if (item.auto_pairs !== false) {
    const each = Math.floor(def.display_capacity / n)
    for (const pid of item.product_ids) out[pid] = each
    return out
  }
  for (const pid of item.product_ids) out[pid] = Math.max(0, Math.floor(item.pairs?.[pid] ?? 0))
  return out
}

/**
 * Pairs a fixture can hold for display. A counter (the Table) holds no sock stock,
 * so its capacity is always 0, whatever is stored.
 */
export function displayCapacityOf(def: Pick<FixtureDef, 'display_capacity' | 'style' | 'no_stock'>): number {
  return holdsNoStock(def) ? 0 : def.display_capacity
}

/** Capacity split evenly over the colours (rounded down), for the default shown in the editor. */
export function defaultPairsEach(capacity: number, colours: number): number {
  return colours > 0 ? Math.floor(capacity / colours) : 0
}

function typeLabel(type: string): string {
  return (PRODUCT_TYPE_LABELS as Record<string, string>)[type] ?? 'Other'
}

export { pegboardPanels }

/**
 * Pairs per colour for a placed pegboard rack: each colour's hooks (rack-hooks.ts) × the pairs
 * one hook holds for its type. Older layouts are converted from their pairs on read.
 */
export function hookedPairsFor(item: PlacedFixture, def: Pick<FixtureDef, 'recipe'>, hookLayout: ReturnType<typeof layoutHooks>, pairs: HookPairs, categoryOf: (pid: string) => string): Record<string, number> {
  const r = rackHooks(item, def, hookLayout, pairs, categoryOf)
  const eff = itemHooks(item, hookLayout)
  const out: Record<string, number> = {}
  for (const pid of item.product_ids) out[pid] = (r.hooks[pid] ?? 0) * pairsPerHook(eff.type, categoryOf(pid), pairs)
  return out
}

/**
 * The Plan's pairs per colour for one placed fixture: hooked for a pegboard rack, otherwise
 * pairsFor. The Outputs totals, the inspector, the canvas and the 3D view all read this, so
 * they cannot disagree.
 */
export function planPairsFor(
  item: PlacedFixture,
  def: Pick<FixtureDef, 'display_capacity' | 'recipe'>,
  hookLayout: ReturnType<typeof layoutHooks>,
  hookPairs: HookPairs,
  categoryOf: (pid: string) => string,
): Record<string, number> {
  return pegboardPanels(def) > 0 ? hookedPairsFor(item, def, hookLayout, hookPairs, categoryOf) : pairsFor(item, def)
}

export function buildOutputs(input: {
  content: LayoutContent
  fixtures: FixtureDef[]
  products: OutputProduct[]
  history: PosHistory
  eventDays: number
  /** This event's size (drives the backup estimate). */
  eventSize: EventSize
  /** Size multipliers and minimum history count from the settings (code defaults when omitted). */
  sizeSettings?: SizeSettings
  /** Hook pairs from the settings (code defaults when omitted). */
  hookPairs?: HookPairs
}): LayoutOutputs {
  const { content, fixtures, products, history, eventDays, eventSize } = input
  const hookPairs = input.hookPairs ?? DEFAULT_HOOK_PAIRS
  const sizeSettings = input.sizeSettings ?? DEFAULT_SIZE_SETTINGS
  const hookLayout = layoutHooks(content)
  const grid = gridSize(content)
  const multiplier = content.backup_multiplier
  const warnings: string[] = []

  const defById = new Map(fixtures.map((f) => [f.id, f]))
  const productById = new Map(products.map((p) => [p.id, p]))

  // ── Fixtures and accessories ──────────────────────────────────────────────
  const usage = new Map<string, FixtureUsageRow>()
  const accessoryTotals = new Map<string, number>()
  let patchFixtures = 0
  for (const def of fixtures) {
    if (!def.active && !content.items.some((i) => i.fixture_id === def.id)) continue
    usage.set(def.id, {
      fixture_id: def.id,
      name: def.name,
      owned: def.quantity_owned,
      used: 0,
      over: false,
      capacity: displayCapacityOf(def),
      accessories: [],
      patches_used: 0,
      hooks: null,
      hooks_used: null,
      maths: null,
    })
  }
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    if (!def) continue
    const row = usage.get(def.id)
    if (!row) continue
    // A stack of N Stock boxes is N boxes used (see stacks.ts). Any other fixture is 1.
    const copies = stackOf(item, def)
    row.used += copies
    if (item.patches) row.patches_used += 1
    if (item.patches) patchFixtures += 1
    for (const a of def.accessories) {
      accessoryTotals.set(a.item, (accessoryTotals.get(a.item) ?? 0) + a.qty * copies)
    }
  }
  const fixtureRows = [...usage.values()].sort((a, b) => a.name.localeCompare(b.name))
  for (const row of fixtureRows) {
    const def = defById.get(row.fixture_id)!
    row.over = row.used > row.owned
    row.accessories = def.accessories.map((a) => ({ item: a.item, qty: a.qty * row.used }))
    if (row.over) warnings.push(`${row.name}: ${row.used} used, only ${row.owned} owned`)
  }
  const accessories = [...accessoryTotals.entries()]
    .map(([item, qty]) => ({ item, qty }))
    .sort((a, b) => a.item.localeCompare(b.item))

  // ── Display pairs per colour ──────────────────────────────────────────────
  // A pegboard rack (recipe with a pegboard panel) counts hooks; anything else uses display_capacity.
  const categoryOf = (pid: string) => productById.get(pid)?.category ?? 'other'
  const display = new Map<string, number>()
  const hookedByFixture = new Map<string, PlacedFixture[]>()
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    // A prop or the counter holds no sock stock: it adds no pairs and no colours to the stock list.
    if (!def || holdsNoStock(def)) continue
    if (pegboardPanels(def) > 0) {
      const list = hookedByFixture.get(def.id) ?? []
      list.push(item)
      hookedByFixture.set(def.id, list)
    }
    const perColour = planPairsFor(item, def, hookLayout, hookPairs, categoryOf)
    for (const [pid, n] of Object.entries(perColour)) {
      display.set(pid, (display.get(pid) ?? 0) + n)
    }
  }
  // Hook maths, one line per pegboard fixture (all placed copies together).
  for (const [fixtureId, placed] of hookedByFixture) {
    const def = defById.get(fixtureId)!
    const row = usage.get(fixtureId)
    if (!row) continue
    // Stock panels of every placed copy (3 on a 4- or 5-panel rack by default, 4 when set; see rack-hooks.ts rackPanels).
    let panels = 0
    let total = 0
    let given = 0
    let capacity = 0
    const perBoards = new Set<number>()
    for (const item of placed) {
      const h = itemHooks(item, hookLayout)
      const r = rackHooks(item, def, hookLayout, hookPairs, categoryOf)
      const itemPanels = rackPanels(item, def)
      panels += itemPanels
      total += itemPanels * h.perBoard
      perBoards.add(h.perBoard)
      for (const pid of item.product_ids) {
        const hooks = r.hooks[pid] ?? 0
        given += hooks
        capacity += hooks * pairsPerHook(h.type, categoryOf(pid), hookPairs)
      }
    }
    const hookWord = perBoards.size === 1 ? `${[...perBoards][0]} hooks` : `hooks per board ${[...perBoards].join('/')}`
    const copies = placed.length > 1 ? ` (${placed.length} placed)` : ''
    row.hooks = total
    row.hooks_used = given
    row.capacity = capacity
    row.maths = `${def.name}${copies}: ${panels} panel${panels === 1 ? '' : 's'} × ${hookWord} = ${total} hooks, ${given} given out → ${capacity} pairs`
  }

  // ── Backup: history per colour (size-aware), then a per-type average as fallback ─────
  const days = history.events.reduce((s, e) => s + e.days, 0)
  const estimate = estimateSizeRates(history.events, eventSize, sizeSettings)
  const hasHistory = estimate.rates.size > 0
  if (!hasHistory) {
    warnings.push('No past event has POS sales yet, so backup stock is 0 for every colour')
  }
  // Per-type average: mean pairs-per-day over the colours of that type that sold (rate above 0).
  const typeTotals = new Map<string, { sum: number; n: number }>()
  for (const [pid, rate] of estimate.rates) {
    if (rate <= 0) continue
    const type = productById.get(pid)?.category ?? 'other'
    const t = typeTotals.get(type) ?? { sum: 0, n: 0 }
    t.sum += rate
    t.n += 1
    typeTotals.set(type, t)
  }
  const typeAverage = (type: string): number | null => {
    const t = typeTotals.get(type)
    return t && t.n > 0 ? t.sum / t.n : null
  }

  const colourIds = new Set<string>()
  for (const item of content.items) {
    const d = defById.get(item.fixture_id)
    if (d && holdsNoStock(d)) continue
    for (const pid of item.product_ids) colourIds.add(pid)
  }

  const rowsByType = new Map<string, StockRow[]>()
  for (const pid of colourIds) {
    const p = productById.get(pid)
    const type = p?.category ?? 'other'
    const disp = display.get(pid) ?? 0
    let basis: BackupBasis = 'none'
    let perDay = 0
    const own = estimate.rates.get(pid)
    if (own !== undefined) {
      basis = 'history'
      perDay = own
    } else {
      const avg = typeAverage(type)
      if (avg !== null) {
        basis = 'type_average'
        perDay = avg
      }
    }
    const rawBackup = basis === 'none' ? 0 : Math.ceil(perDay * eventDays * multiplier - 1e-9)
    const backup = roundPackTotal(disp + rawBackup) - disp
    const row: StockRow = {
      product_id: pid,
      sku: p?.sku ?? '—',
      name: p?.name ?? 'Product no longer in the list',
      image_url: p?.image_url ?? null,
      type,
      display: disp,
      backup,
      backup_estimate: rawBackup,
      round_up: backup - rawBackup,
      total: disp + backup,
      basis,
      pairs_per_day: perDay,
    }
    const list = rowsByType.get(type) ?? []
    list.push(row)
    rowsByType.set(type, list)
  }

  const typeOrder: string[] = [...PRODUCT_TYPES, 'other']
  const stock: StockGroup[] = []
  for (const type of typeOrder) {
    const rows = rowsByType.get(type)
    if (!rows || rows.length === 0) continue
    rows.sort((a, b) => a.sku.localeCompare(b.sku, undefined, { numeric: true }))
    stock.push({
      type,
      label: typeLabel(type),
      rows,
      display: rows.reduce((s, r) => s + r.display, 0),
      backup: rows.reduce((s, r) => s + r.backup, 0),
      total: rows.reduce((s, r) => s + r.total, 0),
    })
  }
  const totals = {
    display: stock.reduce((s, g) => s + g.display, 0),
    backup: stock.reduce((s, g) => s + g.backup, 0),
    total: stock.reduce((s, g) => s + g.total, 0),
  }

  return {
    grid,
    fixtures: fixtureRows,
    accessories,
    patches: { fixtures: patchFixtures },
    stock,
    totals,
    formula: {
      multiplier,
      event_days: eventDays,
      past_event_days: days,
      has_history: hasHistory,
      event_size: eventSize,
      size_multiplier: sizeSettings.multipliers[eventSize],
      size_method: estimate.method,
    },
    warnings,
  }
}
