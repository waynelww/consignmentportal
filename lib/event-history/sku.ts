// Matches Shopify SKUs to products (upper-case) and keeps unmatched SKUs visible.
import { isPairSku, normalizeSku } from './rules';

export function matchSkus(
  lines: { sku: string; qty: number; netSales: number }[],
  products: { id: string; sku: string }[],
) {
  const byKey = new Map<string, string>();
  for (const p of products) byKey.set(normalizeSku(p.sku), p.id);
  const merged = new Map<string, { sku: string; qty: number; netSales: number }>();
  for (const l of lines) {
    const key = normalizeSku(l.sku);
    const cur = merged.get(key) ?? { sku: key, qty: 0, netSales: 0 };
    cur.qty += l.qty;
    cur.netSales += l.netSales;
    merged.set(key, cur);
  }
  const items = [...merged.values()].map((m) => ({
    sku: m.sku,
    qty: m.qty,
    netSales: Math.round(m.netSales * 100) / 100,
    product_id: byKey.get(m.sku) ?? null,
    is_pair: isPairSku(m.sku),
  }));
  return {
    items,
    unmatched: items.filter((i) => i.product_id === null).map((i) => i.sku),
  };
}

export function pairsOf(items: { qty: number; is_pair: boolean }[]) {
  return items.filter((i) => i.is_pair).reduce((s, i) => s + i.qty, 0);
}
