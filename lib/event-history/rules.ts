// Pure rules for event history. No database or network access here.
// Money: profit = sales − (rental + part-timer pay + full-timer fixed + delivery).
// Sock cost is never included.

export const CATEGORIES = ['bazaar', 'mall', 'festival', 'sport', 'other'] as const;
export type EventCategory = (typeof CATEGORIES)[number];

export const SOCK_TYPES = ['ankle', 'half', 'crew', 'no_show', 'designed', 'kids'] as const;
export type SockType = (typeof SOCK_TYPES)[number];

export const PT_DAY_RATE = 120; // pt_days = pt_cost / 120, rounded

export function normalizeCategory(v: string | null | undefined): EventCategory {
  const s = (v ?? '').trim().toLowerCase();
  return (CATEGORIES as readonly string[]).includes(s) ? (s as EventCategory) : 'other';
}

export function fixedCost(r: { rental: number; pt_cost: number; ft_cost: number; delivery: number }): number {
  return round2(r.rental + r.pt_cost + r.ft_cost + r.delivery);
}

export function profit(r: { sales: number; rental: number; pt_cost: number; ft_cost: number; delivery: number }): number {
  return round2(r.sales - fixedCost(r));
}

export function salesPerDay(sales: number, days: number): number {
  return days > 0 ? round2(sales / days) : 0;
}

export function ptDaysFromCost(ptCost: number): number {
  return Math.round(ptCost / PT_DAY_RATE);
}

export function pairsFromSocks(r: Partial<Record<SockType, number>>): number {
  return SOCK_TYPES.reduce((sum, t) => sum + (r[t] ?? 0), 0);
}

// Patches, free patches, tote bags and boxes are not pairs.
const NON_PAIR_PATTERNS = [/PATCH/, /TOTE/, /BOX/];
export function isPairSku(sku: string): boolean {
  const s = sku.trim().toUpperCase();
  return !NON_PAIR_PATTERNS.some((p) => p.test(s));
}

export function normalizeSku(sku: string): string {
  return sku.trim().toUpperCase();
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Linear interpolation (type 7), p in [0,1].
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export function inclusiveDays(start: string, end: string): number {
  const a = Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1, +start.slice(8, 10));
  const b = Date.UTC(+end.slice(0, 4), +end.slice(5, 7) - 1, +end.slice(8, 10));
  return Math.round((b - a) / 86400000) + 1;
}
