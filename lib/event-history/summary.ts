// Totals and medians for the history page. Pure.
import { median, percentile, profit, round2, SOCK_TYPES, salesPerDay, type SockType } from './rules';

export type SummaryRow = {
  sales: number;
  days: number;
  rental: number;
  pt_cost: number;
  pt_days: number;
  ft_cost: number;
  delivery: number;
  ankle: number; half: number; crew: number; no_show: number; designed: number; kids: number;
};

export function summarise(rows: SummaryRow[]) {
  const profits = rows.map((r) => profit(r));
  const spd = rows.map((r) => salesPerDay(r.sales, r.days));
  const perPt = rows.filter((r) => r.pt_days > 0).map((r) => r.sales / r.pt_days);
  const mix: Record<SockType, number> = { ankle: 0, half: 0, crew: 0, no_show: 0, designed: 0, kids: 0 };
  for (const r of rows) for (const t of SOCK_TYPES) mix[t] += r[t];
  const pairs = SOCK_TYPES.reduce((s, t) => s + mix[t], 0);
  return {
    events: rows.length,
    totalSales: round2(rows.reduce((s, r) => s + r.sales, 0)),
    totalProfit: round2(profits.reduce((s, p) => s + p, 0)),
    inProfit: profits.filter((p) => p > 0).length,
    inLoss: profits.filter((p) => p < 0).length,
    medianSalesPerDay: round2(median(spd)),
    medianSalesPerPtDay: round2(median(perPt)),
    pairs,
    pairMix: SOCK_TYPES.map((t) => ({ type: t, pairs: mix[t], share: pairs ? mix[t] / pairs : 0 })),
    p25SalesPerDay: round2(percentile(spd, 0.25)),
    p75SalesPerDay: round2(percentile(spd, 0.75)),
  };
}
