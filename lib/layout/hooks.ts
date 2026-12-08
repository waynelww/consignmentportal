// Event Layout Builder — hooks and pairs per hook. Pure: no React, no I/O.
//
// Hooks needed = pegboard panels × hooks per board. Pairs a hook holds:
//   Medium: 6 for crew and half, 8 for ankle   (other types use the crew/half value)
//   Short:  5 for everything
// The three numbers are settings rows in public.settings (keys below); the
// code defaults apply until someone saves them.
import { DEFAULT_HOOKS_PER_BOARD, DEFAULT_HOOK_TYPE, type HookType, type HooksPerBoard, type LayoutContent, type PlacedFixture } from './types'

export interface HookPairs {
  medium_crew_half: number
  medium_ankle: number
  short: number
}

export const DEFAULT_HOOK_PAIRS: HookPairs = { medium_crew_half: 6, medium_ankle: 8, short: 5 }

export const HOOK_PAIR_SETTING_KEYS: Record<keyof HookPairs, string> = {
  medium_crew_half: 'layout_hook_pairs_medium_crew_half',
  medium_ankle: 'layout_hook_pairs_medium_ankle',
  short: 'layout_hook_pairs_short',
}

/** Reads the three settings rows; a missing, empty or unusable value keeps the default. */
export function hookPairsFromSettings(rows: Record<string, unknown>): HookPairs {
  const out: HookPairs = { ...DEFAULT_HOOK_PAIRS }
  for (const k of Object.keys(HOOK_PAIR_SETTING_KEYS) as (keyof HookPairs)[]) {
    const raw = rows[HOOK_PAIR_SETTING_KEYS[k]]
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
    if (Number.isInteger(n) && n >= 1 && n <= 50) out[k] = n
  }
  return out
}

/** The layout's hook defaults, with the code defaults filled in. */
export function layoutHooks(content: Pick<LayoutContent, 'hooks_per_board' | 'hook_type'>): { perBoard: HooksPerBoard; type: HookType } {
  return {
    perBoard: content.hooks_per_board === 7 ? 7 : DEFAULT_HOOKS_PER_BOARD,
    type: content.hook_type === 'short' ? 'short' : DEFAULT_HOOK_TYPE,
  }
}

/** A placed fixture's hooks: its own override when set, else the layout default. */
export function itemHooks(item: Pick<PlacedFixture, 'hooks_per_board' | 'hook_type'>, layout: { perBoard: HooksPerBoard; type: HookType }): { perBoard: HooksPerBoard; type: HookType } {
  return {
    perBoard: item.hooks_per_board === 6 || item.hooks_per_board === 7 ? item.hooks_per_board : layout.perBoard,
    type: item.hook_type === 'medium' || item.hook_type === 'short' ? item.hook_type : layout.type,
  }
}

/** Pairs one hook holds for a colour of this product type. */
export function pairsPerHook(hookType: HookType, productType: string, pairs: HookPairs): number {
  if (hookType === 'short') return pairs.short
  if (productType === 'ankle') return pairs.medium_ankle
  return pairs.medium_crew_half
}
