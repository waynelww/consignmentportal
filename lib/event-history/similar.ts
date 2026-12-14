// Similar past events: same category and days within ±1, with fallbacks.
import { percentile, salesPerDay, median, round2, type EventCategory } from './rules';

export type HistoryRow = {
  id: string;
  name: string;
  category: EventCategory;
  days: number;
  sales: number;
  rental: number;
  pt_cost: number;
  pt_days: number;
  ft_cost: number;
  delivery: number;
  start_date: string;
};

export const MIN_SIMILAR = 3;

export function pickSimilar(history: HistoryRow[], q: { category: EventCategory; days: number }) {
  const byDays = history.filter((h) => h.category === q.category && Math.abs(h.days - q.days) <= 1);
  if (byDays.length >= MIN_SIMILAR) return { tier: 'category_days' as const, rows: byDays };
  const byCategory = history.filter((h) => h.category === q.category);
  if (byCategory.length >= MIN_SIMILAR) return { tier: 'category' as const, rows: byCategory };
  return { tier: 'all' as const, rows: history };
}

export function expectedSalesRange(rows: HistoryRow[], days: number) {
  const spd = rows.map((r) => salesPerDay(r.sales, r.days));
  return {
    low: round2(percentile(spd, 0.25) * days),
    mid: round2(median(spd) * days),
    high: round2(percentile(spd, 0.75) * days),
  };
}

// How many similar events reached a sales amount (cost line, unlock line, tier line).
export function countReaching(rows: HistoryRow[], amount: number) {
  return { reached: rows.filter((r) => r.sales >= amount).length, of: rows.length };
}

// Nearest events: same category first, then closest in days, then name.
export function closestEvents(history: HistoryRow[], q: { category: EventCategory; days: number }, n = 3) {
  return [...history]
    .sort((a, b) => {
      const ca = a.category === q.category ? 0 : 1;
      const cb = b.category === q.category ? 0 : 1;
      if (ca !== cb) return ca - cb;
      const da = Math.abs(a.days - q.days);
      const db = Math.abs(b.days - q.days);
      if (da !== db) return da - db;
      return a.name.localeCompare(b.name);
    })
    .slice(0, n);
}

export function medianSalesPerPtDay(history: HistoryRow[]): number {
  return round2(median(history.filter((h) => h.pt_days > 0).map((h) => h.sales / h.pt_days)));
}
