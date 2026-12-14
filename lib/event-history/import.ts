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

export const MAX_IMPORT_TRIES = 3

// Rows still queued for the daily import.
export function isQueued(row: { shopify_import_attempts: number }) {
  return row.shopify_import_attempts < MAX_IMPORT_TRIES;
}

// On success the import marks the row synced. It only sets shopify_sales when no figure is seeded.
// Seeded ShopifyQL figures are the checked numbers and are never overwritten.
export function importSuccessPatch(existingShopifySales: number | null, totalSales: number, nowIso: string) {
  const patch: Record<string, unknown> = {
    shopify_synced_at: nowIso,
    shopify_import_attempts: 0,
    shopify_import_error: null,
  };
  if (existingShopifySales == null) patch.shopify_sales = totalSales;
  return patch;
}

export function importFailurePatch(attempts: number, error: string) {
  return { shopify_import_attempts: attempts + 1, shopify_import_error: error.slice(0, 500) };
}

// Admin re-sync clears the synced mark, the try count and the last error.
export function resyncResetPatch() {
  return { shopify_synced_at: null, shopify_import_attempts: 0, shopify_import_error: null };
}
