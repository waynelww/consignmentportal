// The Central Market cart, as the Sell screen keeps it. Pure: the tile tap and the barcode
// scan both add through addOne, so both follow the same rules.
import type { GiftSetInput } from './pricing'

export interface CartState {
  counts: Record<string, number>
  order: string[]
  discountId: string | null
  /** Xocks Card code applied to this cart (never together with discountId). */
  voucherCode: string | null
  /** Gift sets (kiosks with gift sets on): one pair + one patch each, priced by the server. */
  giftSets: GiftSetInput[]
}

export const EMPTY_CART: CartState = { counts: {}, order: [], discountId: null, voucherCode: null, giftSets: [] }

/** True when the cart holds anything: loose items or a gift set. */
export function cartHasItems(c: CartState): boolean {
  return c.order.some((k) => (c.counts[k] ?? 0) > 0) || (c.giftSets?.length ?? 0) > 0
}

/** Adds exactly one of a tile to the cart. Limits are checked by the caller's gate and the server. */
export function addOne(c: CartState, tileId: string): CartState {
  return {
    ...c,
    counts: { ...c.counts, [tileId]: (c.counts[tileId] ?? 0) + 1 },
    order: c.order.includes(tileId) ? c.order : [...c.order, tileId],
  }
}
