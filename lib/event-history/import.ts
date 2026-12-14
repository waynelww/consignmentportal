// Turns Shopify net sales lines into event_history_items rows. Pure, so re-running gives the same rows.
import { matchSkus } from './sku';

export function buildImportItems(
  lines: Map<string, { qty: number; netSales: number }>,
  products: { id: string; sku: string }[],
) {
  const result = matchSkus(
    [...lines.entries()].map(([sku, v]) => ({ sku, qty: v.qty, netSales: v.netSales })),
    products,
  );
  const totalSales = Math.round(result.items.reduce((s, i) => s + i.netSales, 0) * 100) / 100;
  return { items: result.items, unmatched: result.unmatched, totalSales };
}
