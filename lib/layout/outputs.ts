// Event Layout Builder — the two outputs: the Fixtures list and the Stock list.
// Pure: the caller loads the fixtures, products and POS history.
//
// Stock per colour:
//   display = Σ pairs-per-colour over every fixture that carries the colour
//   backup  = pairs-per-day × event days × backup multiplier, rounded up
//             pairs-per-day = pairs sold at closed past events ÷ event days
//                             those events cover (POS history)
//             a colour with no history uses the average pairs-per-day of
//             its product type (colours of that type with history)
//   total   = display + backup

import { PRODUCT_TYPE_LABELS, PRODUCT_TYPES, type FixtureDef, type LayoutContent, type PlacedFixture } from './types'
import { gridSize } from './geometry'

export interface OutputProduct {
  id: string
  sku: string
  name: string
  image_url: string | null
  category: string
}

export interface PosHistoryRow {
  product_id: string
  category: string
  pairs: number
}

export interface PosHistory {
  /** Total event days covered by the past closed events that used the POS. */
  past_event_days: number
  rows: PosHistoryRow[]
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
}

export interface StockRow {
  product_id: string
  sku: string
  name: string
  image_url: string | null
  type: string
  display: number
  backup: number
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
  }
  warnings: string[]
}

/** Pairs per colour for one placed fixture (auto split, or the typed numbers). */
export function pairsFor(item: PlacedFixture, def: Pick<FixtureDef, 'display_capacity'>): Record<string, number> {
  const n = item.product_ids.length
  if (n === 0) return {}
  const out: Record<string, number> = {}
  if (item.auto_pairs) {
    const each = Math.floor(def.display_capacity / n)
    for (const pid of item.product_ids) out[pid] = each
    return out
  }
  for (const pid of item.product_ids) out[pid] = Math.max(0, Math.floor(item.pairs[pid] ?? 0))
  return out
}

/** Capacity split evenly over the colours (rounded down), for the default shown in the editor. */
export function defaultPairsEach(capacity: number, colours: number): number {
  return colours > 0 ? Math.floor(capacity / colours) : 0
}

function typeLabel(type: string): string {
  return (PRODUCT_TYPE_LABELS as Record<string, string>)[type] ?? 'Other'
}

export function buildOutputs(input: {
  content: LayoutContent
  fixtures: FixtureDef[]
  products: OutputProduct[]
  history: PosHistory
  eventDays: number
}): LayoutOutputs {
  const { content, fixtures, products, history, eventDays } = input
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
      capacity: def.display_capacity,
      accessories: [],
      patches_used: 0,
    })
  }
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    if (!def) continue
    const row = usage.get(def.id)
    if (!row) continue
    row.used += 1
    if (item.patches) row.patches_used += 1
    if (item.patches) patchFixtures += 1
    for (const a of def.accessories) {
      accessoryTotals.set(a.item, (accessoryTotals.get(a.item) ?? 0) + a.qty)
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
  const display = new Map<string, number>()
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    if (!def) continue
    for (const [pid, n] of Object.entries(pairsFor(item, def))) {
      display.set(pid, (display.get(pid) ?? 0) + n)
    }
  }

  // ── Backup: history per colour, then a per-type average as fallback ─────
  const days = history.past_event_days
  const hasHistory = days > 0 && history.rows.some((r) => r.pairs > 0)
  if (!hasHistory) {
    warnings.push('No closed event has POS sales yet, so backup stock is 0 for every colour')
  }
  const pairsById = new Map(history.rows.map((r) => [r.product_id, r.pairs]))
  // Per-type average: mean pairs-per-day over the colours of that type with history.
  const typeTotals = new Map<string, { sum: number; n: number }>()
  for (const r of history.rows) {
    if (r.pairs <= 0 || days <= 0) continue
    const t = typeTotals.get(r.category) ?? { sum: 0, n: 0 }
    t.sum += r.pairs / days
    t.n += 1
    typeTotals.set(r.category, t)
  }
  const typeAverage = (type: string): number | null => {
    const t = typeTotals.get(type)
    return t && t.n > 0 ? t.sum / t.n : null
  }

  const colourIds = new Set<string>()
  for (const item of content.items) for (const pid of item.product_ids) colourIds.add(pid)

  const rowsByType = new Map<string, StockRow[]>()
  for (const pid of colourIds) {
    const p = productById.get(pid)
    const type = p?.category ?? 'other'
    const disp = display.get(pid) ?? 0
    const pairs = pairsById.get(pid) ?? 0
    let basis: BackupBasis = 'none'
    let perDay = 0
    if (pairs > 0 && days > 0) {
      basis = 'history'
      perDay = pairs / days
    } else {
      const avg = typeAverage(type)
      if (avg !== null) {
        basis = 'type_average'
        perDay = avg
      }
    }
    const backup = basis === 'none' ? 0 : Math.ceil(perDay * eventDays * multiplier - 1e-9)
    const row: StockRow = {
      product_id: pid,
      sku: p?.sku ?? '—',
      name: p?.name ?? 'Product no longer in the list',
      image_url: p?.image_url ?? null,
      type,
      display: disp,
      backup,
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
    formula: { multiplier, event_days: eventDays, past_event_days: days, has_history: hasHistory },
    warnings,
  }
}
