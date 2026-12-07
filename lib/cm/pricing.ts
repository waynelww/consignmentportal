// Server-side cart pricing for a Central Market sale. The client sends only tile
// ids and quantities; prices, the patch rule and the discount are recalculated here
// with the event POS's pure discount engine (lib/pos/discounts.ts), so a tampered
// phone cannot change a price. One discount per sale.
import { cartTotals, type DiscountLine, type PosDiscount } from '@/lib/pos/discounts'
import { VIRTUAL_ITEMS, type PosProduct } from '@/lib/pos/catalog'

export interface CartLineInput { key: string; qty: number }

export interface PricedItem {
  product_id: string
  sku: string
  name: string
  kind: 'stock' | 'patch' | 'free_patch'
  qty: number
  stock_qty: number
  unit_price: number
  is_pair: boolean
}

export type PricedCart =
  | { ok: true; items: PricedItem[]; subtotal: number; discount_id: string | null; discount_label: string | null; discount_amount: number; total: number; pairs: number }
  | { ok: false; error: string }

export function priceCart(
  tiles: PosProduct[],
  lines: CartLineInput[],
  discounts: PosDiscount[],
  discountId: string | null,
): PricedCart {
  if (!Array.isArray(lines) || lines.length === 0) return { ok: false, error: 'The cart is empty.' }

  const merged = new Map<string, number>()
  for (const l of lines) {
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 999) return { ok: false, error: 'Quantities must be whole numbers from 1 to 999.' }
    merged.set(l.key, (merged.get(l.key) ?? 0) + l.qty)
  }

  const items: PricedItem[] = []
  const discountLines: DiscountLine[] = []
  for (const [key, qty] of merged) {
    const tile = tiles.find((t) => t.id === key)
    if (!tile) return { ok: false, error: 'An item in the cart is not on the Central Market list any more. Remove it and try again.' }

    const isVirtual = VIRTUAL_ITEMS.some((v) => v.key === key)
    if (tile.unlimited) {
      // Patches: no stock, never checked. FREE 6 / 10 are RM0 tiles.
      items.push({
        product_id: tile.product_id, sku: tile.sku, name: tile.name,
        kind: isVirtual ? 'free_patch' : 'patch', qty, stock_qty: 0, unit_price: tile.price, is_pair: false,
      })
      discountLines.push({ unit_price: tile.price, qty, is_pair: false, is_patch: tile.is_patch, design: false })
      continue
    }
    items.push({
      product_id: tile.product_id, sku: tile.sku, name: tile.name,
      kind: 'stock', qty, stock_qty: qty * tile.stock_per_unit, unit_price: tile.price, is_pair: tile.is_pair,
    })
    discountLines.push({ unit_price: tile.price, qty, is_pair: tile.is_pair, is_patch: tile.is_patch, design: tile.design })
  }

  const discount = discountId ? discounts.find((d) => d.id === discountId) ?? null : null
  const totals = cartTotals(discountLines, discount)
  const applied = totals.discount?.qualifies ? discount : null
  const pairs = discountLines.filter((l) => l.is_pair).reduce((s, l) => s + l.qty, 0)

  return {
    ok: true,
    items,
    subtotal: totals.subtotal,
    discount_id: applied?.id ?? null,
    discount_label: applied?.label ?? null,
    discount_amount: totals.discount_amount,
    total: totals.total,
    pairs,
  }
}
