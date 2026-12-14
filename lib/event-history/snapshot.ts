// Builds the event_history row for a closed XCMS event from POS data and targets.
import { fixedCost, pairsFromSocks, isPairSku, profit, round2, salesPerDay, inclusiveDays, type SockType, type EventCategory } from './rules';

export type SnapshotItem = { sku: string; qty: number; netSales: number; sockType?: SockType };

export function buildSnapshot(input: {
  eventId: string;
  name: string;
  startDate: string;
  endDate: string;
  category: EventCategory;
  sales: number; // from pos_sales (active, not voided)
  rental: number;
  ptDailyRate: number;
  ptDays: number;
  otherFixed: number; // -> ft_cost
  delivery: number;
  items: SnapshotItem[];
}) {
  const days = inclusiveDays(input.startDate, input.endDate);
  const socks: Partial<Record<SockType, number>> = {};
  let patches = 0;
  let totebags = 0;
  for (const it of input.items) {
    const sku = it.sku.toUpperCase();
    if (sku.includes('PATCH')) patches += it.qty;
    else if (sku.includes('TOTE')) totebags += it.qty;
    else if (it.sockType && isPairSku(sku)) socks[it.sockType] = (socks[it.sockType] ?? 0) + it.qty;
  }
  const ptCost = round2(input.ptDailyRate * input.ptDays);
  const row = {
    event_id: input.eventId,
    name: input.name,
    start_date: input.startDate,
    end_date: input.endDate,
    days,
    category: input.category,
    sales: round2(input.sales),
    rental: round2(input.rental),
    pt_cost: ptCost,
    pt_days: input.ptDays,
    ft_cost: round2(input.otherFixed),
    delivery: round2(input.delivery),
    ankle: socks.ankle ?? 0,
    half: socks.half ?? 0,
    crew: socks.crew ?? 0,
    no_show: socks.no_show ?? 0,
    designed: socks.designed ?? 0,
    kids: socks.kids ?? 0,
    patches,
    totebags,
    source: 'xcms' as const,
  };
  return {
    ...row,
    fixed_cost: fixedCost(row),
    profit: profit(row),
    sales_per_day: salesPerDay(row.sales, days),
    pairs: pairsFromSocks(socks),
  };
}
