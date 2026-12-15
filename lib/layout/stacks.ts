// Event Layout Builder — stacked Stock boxes. Pure: no React, no I/O.
//
// A placed Stock box can be a stack of 1–6 boxes on top of each other, in the same footprint.
// Only a box fixture with no_stock = true (the Stock box) can be stacked. Everything that counts
// or draws a stack goes through stackOf() here, so an old layout (no `stack`) and any other
// fixture always count as one.

import type { FixtureDef, LayoutContent, PlacedFixture } from './types'

export const STACK_MIN = 1
export const STACK_MAX = 6
export const DEFAULT_STACK = 1

/** The Stock box: a box (style `box`, or a missing style, which is a box) that holds no stock. */
export function isStackable(def: Pick<FixtureDef, 'style' | 'no_stock'> | undefined): boolean {
  return !!def && (def.style === undefined || def.style === 'box') && def.no_stock === true
}

/** How many boxes this placed fixture is: its `stack` on a stackable fixture, else 1. */
export function stackOf(item: Pick<PlacedFixture, 'stack'>, def: Pick<FixtureDef, 'style' | 'no_stock'> | undefined): number {
  if (!isStackable(def)) return DEFAULT_STACK
  const n = item.stack
  if (typeof n !== 'number' || !Number.isInteger(n)) return DEFAULT_STACK
  return Math.min(STACK_MAX, Math.max(STACK_MIN, n))
}

/**
 * Removes `stack` from every placed fixture that cannot be stacked (any fixture but the Stock box).
 * Returns the same content object when nothing changes. Used on save, so a stray value never reaches the database.
 */
export function withoutStrayStacks(content: LayoutContent, defById: Map<string, Pick<FixtureDef, 'style' | 'no_stock'>>): LayoutContent {
  let changed = false
  const items = content.items.map((item) => {
    if (item.stack === undefined || isStackable(defById.get(item.fixture_id))) return item
    changed = true
    const { stack: _dropped, ...rest } = item
    return rest as PlacedFixture
  })
  return changed ? { ...content, items } : content
}

/**
 * The boxes of one stack, bottom first. Each box is the fixture's height (h, metres) and they sit
 * one on top of the other. `y` is the bottom of the box, so the top of the stack is the last `top`.
 */
export interface StackLevel {
  /** 0 for the bottom box. */
  index: number
  /** Bottom of this box, metres above the floor. */
  bottom: number
  /** Top of this box, metres above the floor. */
  top: number
}

export function stackLevels(h: number, stack: number): StackLevel[] {
  const n = Math.min(STACK_MAX, Math.max(1, Math.round(stack)))
  return Array.from({ length: n }, (_, index) => ({ index, bottom: index * h, top: (index + 1) * h }))
}

/** Height of the whole stack, metres. */
export function stackHeight(h: number, stack: number): number {
  return h * stackLevels(h, stack).length
}

/** The stack as the user reads it on the plan: "Stock box ×3", or the plain name when there is one box. */
export function stackedName(name: string, stack: number): string {
  return stack > 1 ? `${name} ×${stack}` : name
}

/** The `stack` value to store for a count: missing (old-style) when it is 1, so unstacked boxes save as before. */
export function storedStack(n: number): number | undefined {
  const clamped = Math.min(STACK_MAX, Math.max(STACK_MIN, Math.round(n)))
  return clamped === DEFAULT_STACK ? undefined : clamped
}
