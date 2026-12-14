// Event Layout Builder — Auto or Manual colours per pegboard rack. Pure.
//
// Stored per placed item as `colour_mode` inside the layout content JSON (no table, no migration).
// Racks saved before this field existed: a rack with colours is Manual (nothing changes by surprise);
// a rack with no colours is Auto. New racks are saved as Auto.
import type { LayoutContent, PlacedFixture } from './types'

export type ColourMode = 'auto' | 'manual'

export function colourModeOf(item: Pick<PlacedFixture, 'colour_mode' | 'product_ids'>): ColourMode {
  if (item.colour_mode === 'auto' || item.colour_mode === 'manual') return item.colour_mode
  return item.product_ids.length > 0 ? 'manual' : 'auto'
}

/** The colours, hooks and boards of a rack: what Auto fills and what counts as a change. */
export interface RackFill {
  product_ids: string[]
  hooks: Record<string, number>
  boards: Record<string, number>
}

export function fillOf(item: Pick<PlacedFixture, 'product_ids' | 'hooks' | 'boards'>): RackFill {
  return { product_ids: item.product_ids, hooks: item.hooks ?? {}, boards: item.boards ?? {} }
}

export function sameFill(a: RackFill, b: RackFill): boolean {
  const sa = [...a.product_ids].sort()
  const sb = [...b.product_ids].sort()
  if (sa.length !== sb.length || sa.some((x, i) => x !== sb[i])) return false
  const ids = new Set([...sa])
  for (const id of ids) {
    if ((a.hooks[id] ?? 0) !== (b.hooks[id] ?? 0)) return false
    if ((a.boards[id] ?? null) !== (b.boards[id] ?? null)) return false
  }
  return true
}

/**
 * A change made by hand on a rack (colour, hooks or board) makes it Manual. Auto racks stay Auto
 * only when their fill did not change. Manual racks stay Manual. Type changes are not passed here.
 */
export function withManualSwitch(prev: PlacedFixture, next: PlacedFixture): PlacedFixture {
  if (colourModeOf(prev) === 'manual') return { ...next, colour_mode: 'manual' }
  return { ...next, colour_mode: sameFill(fillOf(prev), fillOf(next)) ? 'auto' : 'manual' }
}

/** Gives every item an explicit mode (older layouts: see colourModeOf). */
export function normaliseColourModes(content: LayoutContent): LayoutContent {
  if (content.items.every((i) => i.colour_mode === 'auto' || i.colour_mode === 'manual')) return content
  return { ...content, items: content.items.map((i) => (i.colour_mode ? i : { ...i, colour_mode: colourModeOf(i) })) }
}

/**
 * Server guard on save. A rack saved as Auto keeps Auto only if its fill is unchanged from the
 * version before, or if this save is the auto result itself (`autoFilled`). Any other change to
 * an Auto rack becomes Manual, so a hand edit can never leave an Auto rack with different colours.
 */
export function enforceManualSwitch(prev: LayoutContent | null, next: LayoutContent, autoFilled: Set<string>): LayoutContent {
  const before = new Map((prev?.items ?? []).map((i) => [i.id, i]))
  return {
    ...next,
    items: next.items.map((item) => {
      if (colourModeOf(item) !== 'auto') return { ...item, colour_mode: 'manual' }
      if (autoFilled.has(item.id)) return { ...item, colour_mode: 'auto' }
      const old = before.get(item.id)
      const oldFill = old ? fillOf(old) : { product_ids: [], hooks: {}, boards: {} }
      return { ...item, colour_mode: sameFill(oldFill, fillOf(item)) ? 'auto' : 'manual' }
    }),
  }
}
