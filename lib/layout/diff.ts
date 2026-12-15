// Event Layout Builder — turns two layout versions into readable change lines
// for the history log. Pure. Fixtures and colours are matched by their ids,
// so a moved or renamed fixture is "moved", never "removed and added".

import type { LayoutContent, LayoutExtra, PackOverride, PlacedFixture, HookType, HooksPerBoard } from './types'
import { HOOK_TYPE_LABELS, PRODUCT_TYPE_LABELS, type LayoutProductType } from './types'
import { itemHooks, layoutHooks } from './hooks'
import { DEFAULT_STACK } from './stacks'
import { boardLabel } from './boards'

export interface DiffNames {
  fixtureName: (fixtureId: string) => string
  colourLabel: (productId: string) => string
  /** Part name for the extras lines. Optional: without it the lines say "a part". */
  partName?: (partId: string) => string
  /** Pairs one hook holds for this colour on this rack (for "(30 pairs)"). Optional. */
  pairsPerHook?: (productId: string, item: PlacedFixture) => number
  /** Recipe amount of a part on this layout (for "Checklist: X 4 → 3"). Optional. */
  partRecipe?: (partId: string) => number | undefined
  /** Panels a pegboard rack runs with (rack-hooks.ts rackPanels). Undefined for anything that is not a pegboard rack. */
  rackPanels?: (item: PlacedFixture) => number | undefined
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))))

function typeList(types: LayoutProductType[]): string {
  return types.length ? types.map((t) => PRODUCT_TYPE_LABELS[t] ?? t).join(', ') : 'none'
}

function listDiff(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const b = new Set(before)
  const a = new Set(after)
  return { added: after.filter((x) => !b.has(x)), removed: before.filter((x) => !a.has(x)) }
}

type LayoutHookDefaults = { perBoard: HooksPerBoard; type: HookType }

function fixtureLines(prev: PlacedFixture, next: PlacedFixture, names: DiffNames, copyLabel: string, defaults: { prev: LayoutHookDefaults; next: LayoutHookDefaults }): string[] {
  const name = names.fixtureName(next.fixture_id)
  const out: string[] = []
  // A pegboard rack is counted in hooks (both sides are converted before the diff, see rack-hooks.ts).
  const hookMode = next.hooks !== undefined || prev.hooks !== undefined
  // A pegboard rack's stock panels: "Regular rack 1: stock panels 4 → 3".
  const prevPanels = names.rackPanels?.(prev)
  const nextPanels = names.rackPanels?.(next)
  if (prevPanels !== undefined && nextPanels !== undefined && prevPanels !== nextPanels) {
    out.push(`${copyLabel}: stock panels ${prevPanels} → ${nextPanels}`)
  }
  // A pegboard rack's hooks per panel, as the rack actually runs (its own value, or the layout default):
  // "Regular rack 1: hooks per panel 6 → 7". A rack with no value of its own and the default unchanged: no line.
  if (prevPanels !== undefined && nextPanels !== undefined) {
    const before = itemHooks(prev, defaults.prev).perBoard
    const after = itemHooks(next, defaults.next).perBoard
    if (before !== after) out.push(`${copyLabel}: hooks per panel ${before} → ${after}`)
  }
  if (prev.x !== next.x || prev.y !== next.y) {
    out.push(`${name}: moved from (${prev.x}, ${prev.y}) to (${next.x}, ${next.y})`)
  }
  if (prev.rotation !== next.rotation) {
    out.push(`${name}: rotated to ${next.rotation}°`)
  }
  const pt = [...prev.types].sort().join(',')
  const nt = [...next.types].sort().join(',')
  if (pt !== nt) out.push(`${name}: product types ${typeList(prev.types)} → ${typeList(next.types)}`)

  const colours = listDiff(prev.product_ids, next.product_ids)
  if (colours.added.length) out.push(`${name}: colours added ${colours.added.map(names.colourLabel).join(', ')}`)
  if (colours.removed.length) out.push(`${name}: colours removed ${colours.removed.map(names.colourLabel).join(', ')}`)

  if (hookMode) {
    // Hooks per colour on the rack, with the pairs they now hold. Only colours already on the rack.
    for (const pid of next.product_ids) {
      if (!prev.product_ids.includes(pid)) continue
      const before = prev.hooks?.[pid] ?? 0
      const after = next.hooks?.[pid] ?? 0
      if (before === after) continue
      const rate = names.pairsPerHook?.(pid, next)
      const pairs = rate === undefined ? '' : ` (${after * rate} pairs)`
      out.push(`${copyLabel}: ${names.colourLabel(pid)} ${before} → ${after} hooks${pairs}`)
    }
  } else {
    if (prev.auto_pairs !== next.auto_pairs) {
      out.push(`${name}: pairs set to ${next.auto_pairs ? 'automatic split' : 'typed by hand'}`)
    }
    for (const pid of next.product_ids) {
      const before = prev.pairs?.[pid]
      const after = next.pairs?.[pid]
      if (before !== after && !next.auto_pairs) {
        out.push(`${name}: pairs for ${names.colourLabel(pid)} ${before ?? 0} → ${after ?? 0}`)
      }
    }
  }
  // Board choice: only for a colour that was already on the fixture (a new colour's line says it was added).
  for (const pid of next.product_ids) {
    if (!prev.product_ids.includes(pid)) continue
    const before = prev.boards?.[pid] ?? null
    const after = next.boards?.[pid] ?? null
    if (before !== after) {
      out.push(`${name}: ${names.colourLabel(pid)} on ${boardLabel(before)} → ${boardLabel(after)}`)
    }
  }
  if (prev.patches !== next.patches) {
    out.push(`${copyLabel}: patches ${next.patches ? 'on' : 'off'}`)
  }
  // Stock box stacks: "Stock box 1: stacked 1 → 3". A missing stack reads as 1.
  const prevStack = prev.stack ?? DEFAULT_STACK
  const nextStack = next.stack ?? DEFAULT_STACK
  if (prevStack !== nextStack) {
    out.push(`${copyLabel}: stacked ${prevStack} → ${nextStack}`)
  }
  const prevPatchMachines = prev.bring_patch_machines !== false
  const nextPatchMachines = next.bring_patch_machines !== false
  if (prevPatchMachines !== nextPatchMachines) {
    out.push(`${name}: bring patch machines ${nextPatchMachines ? 'on' : 'off'}`)
  }
  // Pegboard racks are described by "hooks per panel" above; this line is only for anything else that carries the setting.
  const prevPerBoard = prev.hooks_per_board ?? null
  const nextPerBoard = next.hooks_per_board ?? null
  if (prevPanels === undefined && prevPerBoard !== nextPerBoard) {
    out.push(`${name}: hooks per board ${overrideLabel(prevPerBoard)} → ${overrideLabel(nextPerBoard)}`)
  }
  const prevHookType = prev.hook_type ?? null
  const nextHookType = next.hook_type ?? null
  if (prevHookType !== nextHookType) {
    out.push(`${name}: hook type ${overrideTypeLabel(prevHookType)} → ${overrideTypeLabel(nextHookType)}`)
  }
  return out
}

/** Override shown in the change log: a number, or "layout default" when unset. */
function overrideLabel(v: HooksPerBoard | null): string {
  return v === null ? 'layout default' : String(v)
}

function overrideTypeLabel(v: HookType | null): string {
  return v === null ? 'layout default' : v // stored values are 'medium' / 'short', as in the history line
}

/** Change lines for the extras list (parts not on a fixture). Matched by part id. */
function extrasLines(prev: LayoutExtra[], next: LayoutExtra[], names: DiffNames): string[] {
  const out: string[] = []
  const label = (id: string) => names.partName?.(id) ?? 'a part'
  const before = new Map(prev.map((x) => [x.part_id, x.qty]))
  const after = new Map(next.map((x) => [x.part_id, x.qty]))
  for (const x of next) {
    if (!before.has(x.part_id)) out.push(`Extra added: ${label(x.part_id)} × ${x.qty}`)
    else if (before.get(x.part_id) !== x.qty) out.push(`Extra ${label(x.part_id)} qty ${before.get(x.part_id)} → ${x.qty}`)
  }
  for (const x of prev) {
    if (!after.has(x.part_id)) out.push(`Extra removed: ${label(x.part_id)}`)
  }
  return out
}

/**
 * Checklist amount changes, e.g. "Checklist: Pegboard panel – regular 4 → 3 (reason)".
 * A reset reads "Checklist: Pegboard panel – regular 3 → 4 (reset to recipe)".
 */
function packOverrideLines(prev: Record<string, PackOverride>, next: Record<string, PackOverride>, names: DiffNames): string[] {
  const out: string[] = []
  const keys = [...new Set([...Object.keys(prev), ...Object.keys(next)])]
  for (const key of keys) {
    const before = prev[key]
    const after = next[key]
    const label = names.partName?.(key) ?? 'a part'
    const recipe = names.partRecipe?.(key)
    if (before && !after) {
      out.push(recipe === undefined
        ? `Checklist: ${label} reset to recipe`
        : `Checklist: ${label} ${before.qty} → ${recipe} (reset to recipe)`)
    } else if (!before && after) {
      out.push(`Checklist: ${label} ${recipe ?? 'recipe'} → ${after.qty} (${after.reason})`)
    } else if (before && after) {
      if (before.qty !== after.qty) out.push(`Checklist: ${label} ${before.qty} → ${after.qty} (${after.reason})`)
      else if (before.reason !== after.reason) out.push(`Checklist: ${label} ${after.qty} (reason: ${after.reason})`)
    }
  }
  return out
}

/** "Regular rack 1": the fixture's name and this placed copy's number (in the order placed). */
function copyLabel(item: PlacedFixture, items: PlacedFixture[], names: DiffNames): string {
  const copies = items.filter((i) => i.fixture_id === item.fixture_id)
  return `${names.fixtureName(item.fixture_id)} ${copies.indexOf(item) + 1}`
}

/** Human change lines between two layouts. Empty when nothing changed. */
export function diffLayout(prev: LayoutContent | null, next: LayoutContent, names: DiffNames): string[] {
  const out: string[] = []
  const base: LayoutContent = prev ?? { booth: next.booth, cell: next.cell, backup_multiplier: next.backup_multiplier, items: [], zones: [] }

  if (!prev) {
    out.push(`Layout created: booth ${fmt(next.booth.width)} × ${fmt(next.booth.depth)} ${next.booth.unit}`)
  }
  if (prev && (base.booth.width !== next.booth.width || base.booth.depth !== next.booth.depth || base.booth.unit !== next.booth.unit)) {
    out.push(`Booth size ${fmt(base.booth.width)} × ${fmt(base.booth.depth)} ${base.booth.unit} → ${fmt(next.booth.width)} × ${fmt(next.booth.depth)} ${next.booth.unit}`)
  }
  if (prev && (base.cell.size !== next.cell.size || base.cell.unit !== next.cell.unit)) {
    out.push(`Grid cell ${fmt(base.cell.size)} ${base.cell.unit} → ${fmt(next.cell.size)} ${next.cell.unit}`)
  }
  if (prev && base.backup_multiplier !== next.backup_multiplier) {
    out.push(`Backup multiplier ${fmt(base.backup_multiplier)} → ${fmt(next.backup_multiplier)}`)
  }
  if (prev) {
    const before = layoutHooks(base)
    const after = layoutHooks(next)
    if (before.perBoard !== after.perBoard) out.push(`Hooks per board ${before.perBoard} → ${after.perBoard}`)
    if (before.type !== after.type) out.push(`Hook type ${HOOK_TYPE_LABELS[before.type]} → ${HOOK_TYPE_LABELS[after.type]}`)
  }

  const prevItems = new Map(base.items.map((i) => [i.id, i]))
  const nextItems = new Map(next.items.map((i) => [i.id, i]))
  for (const item of next.items) {
    const before = prevItems.get(item.id)
    if (!before) {
      out.push(`Added ${names.fixtureName(item.fixture_id)} at (${item.x}, ${item.y})`)
      if (item.types.length) out.push(`${names.fixtureName(item.fixture_id)}: product types ${typeList(item.types)}`)
      continue
    }
    out.push(...fixtureLines(before, item, names, copyLabel(item, next.items, names), { prev: layoutHooks(base), next: layoutHooks(next) }))
  }
  for (const item of base.items) {
    if (!nextItems.has(item.id)) out.push(`Removed ${names.fixtureName(item.fixture_id)}`)
  }

  const prevZones = new Map(base.zones.map((z) => [z.id, z]))
  const nextZones = new Map(next.zones.map((z) => [z.id, z]))
  for (const z of next.zones) {
    const before = prevZones.get(z.id)
    if (!before) { out.push(`Zone added: "${z.label}"`); continue }
    if (before.label !== z.label) out.push(`Zone renamed: "${before.label}" → "${z.label}"`)
    if (before.x !== z.x || before.y !== z.y) out.push(`Zone "${z.label}" moved to (${z.x}, ${z.y})`)
    if (before.w !== z.w || before.h !== z.h) out.push(`Zone "${z.label}" resized to ${z.w} × ${z.h} cells`)
  }
  for (const z of base.zones) {
    if (!nextZones.has(z.id)) out.push(`Zone removed: "${z.label}"`)
  }

  out.push(...extrasLines(base.extras ?? [], next.extras ?? [], names))
  out.push(...packOverrideLines(base.pack_overrides ?? {}, next.pack_overrides ?? {}, names))

  return out
}
