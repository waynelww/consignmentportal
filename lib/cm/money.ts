// Central Market money helpers. Cash is never rounded: every RM amount is held
// in sen (integers) while adding up, so totals, change and expected cash are exact.
// (Discount amounts are rounded to the sen by lib/pos/discounts.ts, which is the
// smallest unit RM has; nothing is rounded to 5 sen.)

export const toSen = (rm: number | string | null | undefined): number => Math.round(Number(rm ?? 0) * 100)
export const fromSen = (sen: number): number => sen / 100
export const sumRm = (values: (number | string | null | undefined)[]): number =>
  fromSen(values.reduce<number>((s, v) => s + toSen(v), 0))
export const formatRm = (rm: number): string => `RM${rm < 0 ? '−' : ''}${Math.abs(rm).toFixed(2)}`
