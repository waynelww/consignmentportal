// The "Similar past events" card, as numbers and text. Pure.
import { pickSimilar, expectedSalesRange, countReaching, closestEvents, medianSalesPerPtDay, type HistoryRow } from './similar';
import { crewCheck } from './crew';
import { type EventCategory } from './rules';

export function buildSimilarView(input: {
  history: HistoryRow[];
  category: EventCategory;
  days: number;
  plannedPtDays: number;
  coverLine: number;   // sales needed to cover costs
  unlockLine: number;  // sales needed to unlock bonuses
  tiers: { label: string; amount: number }[];
}) {
  const pick = pickSimilar(input.history, { category: input.category, days: input.days });
  const rows = pick.rows;
  if (rows.length === 0) {
    return { tier: pick.tier, count: 0, empty: true as const };
  }
  const range = expectedSalesRange(rows, input.days);
  const crew = crewCheck({
    plannedPtDays: input.plannedPtDays,
    medianSalesPerPtDay: medianSalesPerPtDay(rows),
    expectedLow: range.low,
    expectedHigh: range.high,
  });
  return {
    empty: false as const,
    tier: pick.tier,
    count: rows.length,
    range,
    cover: { ...countReaching(rows, input.coverLine), line: input.coverLine },
    unlock: { ...countReaching(rows, input.unlockLine), line: input.unlockLine },
    tiers: input.tiers.map((t) => ({ ...t, ...countReaching(rows, t.amount) })),
    closest: closestEvents(input.history, { category: input.category, days: input.days }, 3)
      .map((e) => ({ name: e.name, sales: e.sales, days: e.days, category: e.category })),
    crew,
  };
}
