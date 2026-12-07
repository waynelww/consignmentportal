// Central Market discount rules: the rule types and the params each one needs.
// Same types as lib/pos/discounts.ts (evaluated there). Params are validated here
// on save; zod drops any key a type does not use.
import { z } from 'zod'

export const DISCOUNT_TYPES = [
  'free_cheapest', 'percent', 'free_then_percent', 'bundle_price',
  'group_percent', 'addon_free', 'per_pair_off',
] as const
export type CmDiscountType = (typeof DISCOUNT_TYPES)[number]

const pct = z.number().min(0).max(100)
const count = z.number().int().min(1).max(999)
const rm = z.number().min(0).max(99_999)

export const DISCOUNT_PARAM_SCHEMAS: Record<CmDiscountType, z.ZodType> = {
  free_cheapest: z.object({ min_pairs: count, free: count }),
  percent: z.object({ pct }),
  free_then_percent: z.object({ min_pairs: count, free: count, pct }),
  bundle_price: z.object({ pairs: count, price: rm }),
  group_percent: z.object({ pct }),
  addon_free: z.object({ patches: count }),
  per_pair_off: z.object({ amount: rm, unit_price: rm }),
}

/** Fields the admin form shows for each type (key, label, default). */
export const DISCOUNT_PARAM_FIELDS: Record<CmDiscountType, { key: string; label: string; step: number; defaultValue: number }[]> = {
  free_cheapest: [{ key: 'min_pairs', label: 'Pairs needed', step: 1, defaultValue: 2 }, { key: 'free', label: 'Pairs free', step: 1, defaultValue: 1 }],
  percent: [{ key: 'pct', label: 'Percent off', step: 1, defaultValue: 10 }],
  free_then_percent: [
    { key: 'min_pairs', label: 'Pairs needed', step: 1, defaultValue: 5 },
    { key: 'free', label: 'Pairs free', step: 1, defaultValue: 1 },
    { key: 'pct', label: 'Percent off the rest', step: 1, defaultValue: 5 },
  ],
  bundle_price: [{ key: 'pairs', label: 'Pairs in bundle', step: 1, defaultValue: 3 }, { key: 'price', label: 'Bundle price (RM)', step: 0.01, defaultValue: 50 }],
  group_percent: [{ key: 'pct', label: 'Percent off Design socks', step: 1, defaultValue: 10 }],
  addon_free: [{ key: 'patches', label: 'Patches needed', step: 1, defaultValue: 2 }],
  per_pair_off: [{ key: 'amount', label: 'RM off each pair', step: 0.01, defaultValue: 2 }, { key: 'unit_price', label: 'Pair price (RM)', step: 0.01, defaultValue: 19 }],
}
