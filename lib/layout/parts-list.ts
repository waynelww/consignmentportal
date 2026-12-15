// Event Layout Builder — the Parts list for a layout. Pure: the caller loads the data.
//
// Needed per part = recipes of every placed fixture (stands counted by sharing)
// + hooks (pegboard panels × hooks per board, as Hook – medium or Hook – short)
// + extras. Shown against the owned quantity; "short" is needed − owned (never below 0).
import { FixtureDef, HOOK_TYPE_LABELS, type HookType, type LayoutContent, type PackOverride } from './types'
import { effectiveNeeded } from './pack-overrides'
import { HOOK_PART_NAME, partNameKey, PART_VARIANT_LABELS, type PartDef, type PartKind, type PartVariant } from './parts'
import { itemHooks, layoutHooks } from './hooks'
import { rackPanels } from './rack-hooks'
import { findStandRuns, rackInputs, totalStands } from './racks'
import { stackOf } from './stacks'

export interface PartsListLine {
  part_id: string
  name: string
  size_variant: PartVariant
  /** Consumables are used up at events: never a loss. */
  kind: PartKind
  /** The amount this event brings: the recipe amount, or the checklist override (see pack-overrides.ts). */
  needed: number
  /** The recipe amount for this layout (the amount before any override). */
  recipe: number
  /** The checklist override for this part, if any. */
  override: PackOverride | null
  /** Override to 0: listed on the admin checklist as "Not bringing", never on the packing stages. */
  not_bringing: boolean
  owned: number
  /** needed − owned when positive, else 0. */
  short: number
  /** Where the count comes from. */
  from: { fixtures: number; hooks: number; stands: number; extras: number }
}

export interface StandRunNote {
  stand_part: string
  fixtures: string[]
  racks: number
  stands: number
  /** E.g. "3 racks in a row → 4 stands". */
  text: string
}

export interface HookNote {
  fixture: string
  panels: number
  per_board: number
  hook_type: HookType
  hooks: number
  part: string
  /** E.g. "Regular rack: 4 panels × 6 hooks = 24 Hook – medium". */
  text: string
}

export interface PartsList {
  lines: PartsListLine[]
  stand_runs: StandRunNote[]
  hook_notes: HookNote[]
  warnings: string[]
  totals: { lines: number; short_lines: number; stands: number }
}

const fmtPanels = (n: number) => `${n} panel${n === 1 ? '' : 's'}`

export function buildPartsList(input: { content: LayoutContent; fixtures: FixtureDef[]; parts: PartDef[]; cellMetres: number }): PartsList {
  const { content, fixtures, parts, cellMetres } = input
  const layout = layoutHooks(content)
  const defById = new Map(fixtures.map((f) => [f.id, f]))
  const partById = new Map(parts.map((p) => [p.id, p]))
  const partByKey = new Map(parts.map((p) => [partNameKey(p.name), p]))
  const warnings: string[] = []
  const needs = new Map<string, { fixtures: number; hooks: number; stands: number; extras: number }>()
  const add = (partId: string, field: keyof PartsListLine['from'], n: number) => {
    if (n <= 0) return
    const cur = needs.get(partId) ?? { fixtures: 0, hooks: 0, stands: 0, extras: 0 }
    cur[field] += n
    needs.set(partId, cur)
  }

  const hookNotes: HookNote[] = []
  for (const item of content.items) {
    const def = defById.get(item.fixture_id)
    if (!def) continue
    const recipe = def.recipe ?? []
    // A stack of N Stock boxes needs N copies of the recipe (see stacks.ts). Any other fixture is 1.
    const copies = stackOf(item, def)
    // Optional lines (the Table's patch machines) are left out when this placed fixture has them off.
    const optionalOn = item.bring_patch_machines !== false
    for (const line of recipe) {
      if (!partById.has(line.part_id)) {
        warnings.push(`${def.name}: a part in its recipe is no longer in the parts library`)
        continue
      }
      if (line.optional && !optionalOn) continue
      // The pegboard panel line follows the rack's own panel count (3 or 4), not the recipe's 4.
      if (line.role !== 'stand') add(line.part_id, 'fixtures', (line.role === 'pegboard' ? rackPanels(item, def) : line.qty) * copies)
    }
    // The rack's own panel count (3 or 4 on a 4-panel recipe), so its hooks follow it.
    const panels = rackPanels(item, def)
    if (panels > 0) {
      const hooks = itemHooks(item, layout)
      const count = panels * hooks.perBoard * copies
      const hookName = HOOK_PART_NAME[hooks.type]
      const hookPart = partByKey.get(partNameKey(hookName))
      if (hookPart) {
        add(hookPart.id, 'hooks', count)
      } else {
        warnings.push(`Add "${hookName}" to the parts library so the hooks can be counted`)
      }
      hookNotes.push({
        fixture: def.name,
        panels,
        per_board: hooks.perBoard,
        hook_type: hooks.type,
        hooks: count,
        part: hookName,
        text: `${def.name}: ${fmtPanels(panels)} × ${hooks.perBoard} hooks${copies > 1 ? ` × ${copies} stacked` : ''} = ${count} ${hookName}`,
      })
    }
  }

  // Stands: shared along straight runs (see racks.ts).
  const runs = findStandRuns(rackInputs(content, fixtures, cellMetres))
  const standNotes: StandRunNote[] = []
  for (const run of runs) {
    const standPart = partById.get(run.standPartId)
    if (!standPart) {
      warnings.push('A rack stand in a recipe is no longer in the parts library')
      continue
    }
    add(run.standPartId, 'stands', run.stands)
    const names = run.members.map((key) => {
      const item = content.items.find((i) => i.id === key)
      return item ? defById.get(item.fixture_id)?.name ?? 'Rack' : 'Rack'
    })
    const n = run.members.length
    standNotes.push({
      stand_part: standPart.name,
      fixtures: names,
      racks: n,
      stands: run.stands,
      text: n === 1 ? `${names[0]}: 1 rack → 2 stands` : `${n} racks in a row → ${run.stands} stands`,
    })
  }

  for (const e of content.extras ?? []) add(e.part_id, 'extras', e.qty)

  const overrides = content.pack_overrides ?? {}
  const lines: PartsListLine[] = []
  for (const [partId, from] of needs) {
    const recipe = from.fixtures + from.hooks + from.stands + from.extras
    if (recipe <= 0) continue
    const part = partById.get(partId)
    if (!part) {
      warnings.push('A part in this layout is no longer in the parts library')
      continue
    }
    const override = overrides[partId] ?? null
    const needed = effectiveNeeded(recipe, override)
    lines.push({
      part_id: partId,
      name: part.name,
      size_variant: part.size_variant,
      kind: part.kind,
      needed,
      recipe,
      override,
      not_bringing: needed === 0,
      owned: part.qty_owned,
      short: Math.max(0, needed - part.qty_owned),
      from: { ...from },
    })
  }
  lines.sort((a, b) => a.name.localeCompare(b.name))

  return {
    lines,
    stand_runs: standNotes,
    hook_notes: hookNotes,
    warnings: [...new Set(warnings)],
    totals: {
      lines: lines.length,
      short_lines: lines.filter((l) => l.short > 0).length,
      stands: totalStands(runs),
    },
  }
}

/** Human label for a hook type, for the outputs. */
export function hookTypeLabel(t: HookType): string {
  return HOOK_TYPE_LABELS[t]
}

export { PART_VARIANT_LABELS }
