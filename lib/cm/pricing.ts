// Server-side cart pricing for a Central Market sale. The client sends only tile
// ids and quantities; prices, the patch rule and the discount are recalculated here
// with the event POS's pure discount engine (lib/pos/discounts.ts), so a tampered
// phone cannot change a price. One discount per sale.
import { cartTotals, type DiscountLine, type PosDiscount } from '@/lib/pos/discounts'
import { VIRTUAL_ITEMS, isPatchSku, type PosProduct } from '@/lib/pos/catalog'
import { toSen, fromSen } from './money'

export interface CartLineInput { key: string; qty: number }

export interface PricedItem {
  product_id: string
  sku: string
  name: string
  kind: 'stock' | 'patch' | 'free_patch' | 'gift_pair' | 'gift_patch'
  qty: number
  stock_qty: number
  unit_price: number
  is_pair: boolean
  gift_set_no?: number // gift_pair / gift_patch only: the set (1..n) the item belongs to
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

// ── Gift sets ─────────────────────────────────────────────────────────────────
// One gift set = 1 pair (any on-list sock) + box + card + 1 patch, at the kiosk's set price.
// Every GIFT_SET_BUNDLE sets in one sale cost the bundle price (3 for RM69). Set pairs and set
// patches never count towards or get any other discount; the normal discount (and a Xocks Card)
// apply to the loose items only. Box and card are packaging (no stock); the patch is unlimited.
// cm_record_sale re-checks the set price, the 3-for price and the total in SQL.

export const GIFT_SET_BUNDLE = 3
export const GIFT_SET_MAX = 30
export const GIFT_PATCH_MAX = 40

/** A kiosk's gift set settings (cm_kiosks.gift_set_*). */
export interface GiftSetConfig { enabled: boolean; price: number; bundle_price: number; patches: string[] }

/** One gift set as the till sends it: the pair's tile id and the patch design. */
export interface GiftSetInput { pair_key: string; patch: string }

/** Shown (and returned by the API) when a kiosk without gift sets is sent one. */
export const GIFT_SET_OFF_MESSAGE = 'Gift set tak dijual di kiosk ini. / Gift sets are not sold at this kiosk.'

/** What n gift sets cost: at list price, after the 3-for price, and the saving. RM. */
export function giftSetTotals(n: number, cfg: Pick<GiftSetConfig, 'price' | 'bundle_price'>): { list: number; total: number; saving: number } {
  const price = toSen(cfg.price)
  const bundle = toSen(cfg.bundle_price)
  const list = n * price
  const total = Math.floor(n / GIFT_SET_BUNDLE) * bundle + (n % GIFT_SET_BUNDLE) * price
  return { list: fromSen(list), total: fromSen(total), saving: fromSen(list - total) }
}

/** The patch line's name on the sale, e.g. "Patch Tapir". */
export function giftPatchName(patch: string): string {
  const p = patch.trim().replace(/\s+/g, ' ')
  return /^patch\b/i.test(p) ? p : `Patch ${p}`
}

/** The tiles a gift set pair can be: on-list socks (not patches, not add-ons). */
export function isGiftPairTile(t: PosProduct): boolean {
  return !t.unlimited && t.is_pair
}

export type PricedSale =
  | {
      ok: true
      items: PricedItem[]
      subtotal: number          // loose items + sets at list price
      loose_subtotal: number    // what the normal discount / Xocks Card applies to
      discount_id: string | null
      discount_label: string | null
      discount_amount: number   // the normal discount, on loose items only
      total: number             // subtotal - discount_amount - gift_set_saving
      pairs: number             // loose pairs + set pairs
      gift_sets: number
      gift_set_total: number    // paid for the sets
      gift_set_saving: number   // the 3-for saving
    }
  | { ok: false; error: string; code?: 'GIFT_SET_OFF' }

/**
 * A whole sale: the loose cart (priceCart, with its one discount) plus any gift sets.
 * `gift` is the kiosk's config; null or disabled refuses every gift set.
 */
export function priceSale(
  tiles: PosProduct[],
  lines: CartLineInput[],
  giftSets: GiftSetInput[],
  discounts: PosDiscount[],
  discountId: string | null,
  gift: GiftSetConfig | null,
): PricedSale {
  const sets = Array.isArray(giftSets) ? giftSets : []
  if ((!Array.isArray(lines) || lines.length === 0) && sets.length === 0) return { ok: false, error: 'The cart is empty.' }

  let loose: Extract<PricedCart, { ok: true }> = {
    ok: true, items: [], subtotal: 0, discount_id: null, discount_label: null, discount_amount: 0, total: 0, pairs: 0,
  }
  if (lines.length > 0) {
    const p = priceCart(tiles, lines, discounts, discountId)
    if (!p.ok) return p
    loose = p
  }
  if (sets.length === 0) {
    return { ...loose, loose_subtotal: loose.subtotal, gift_sets: 0, gift_set_total: 0, gift_set_saving: 0 }
  }

  if (!gift || !gift.enabled) return { ok: false, error: GIFT_SET_OFF_MESSAGE, code: 'GIFT_SET_OFF' }
  if (sets.length > GIFT_SET_MAX) return { ok: false, error: `At most ${GIFT_SET_MAX} gift sets in one sale.` }
  const patchTile = tiles.find((t) => t.unlimited && t.is_patch && isPatchSku(t.sku) && !VIRTUAL_ITEMS.some((v) => v.key === t.id))
  if (!patchTile) return { ok: false, error: 'Patches are not set up on the till. Ask the admin.' }

  const items: PricedItem[] = []
  sets.forEach((g, i) => {
    const pair = tiles.find((t) => t.id === g?.pair_key)
    const patch = typeof g?.patch === 'string' ? g.patch.trim() : ''
    if (!pair || !isGiftPairTile(pair)) { items.length = 0; return }
    if (!patch || patch.length > GIFT_PATCH_MAX) { items.length = 0; return }
    items.push(
      { product_id: pair.product_id, sku: pair.sku, name: pair.name, kind: 'gift_pair', qty: 1, stock_qty: pair.stock_per_unit, unit_price: gift.price, is_pair: true, gift_set_no: i + 1 },
      { product_id: patchTile.product_id, sku: patchTile.sku, name: giftPatchName(patch), kind: 'gift_patch', qty: 1, stock_qty: 0, unit_price: 0, is_pair: false, gift_set_no: i + 1 },
    )
  })
  if (items.length !== sets.length * 2) {
    const badPair = sets.find((g) => { const t = tiles.find((x) => x.id === g?.pair_key); return !t || !isGiftPairTile(t) })
    return { ok: false, error: badPair
      ? 'A gift set pair is not a sock on this kiosk\'s list any more. Remove the set and try again.'
      : 'Pick a patch for every gift set.' }
  }

  const g = giftSetTotals(sets.length, gift)
  return {
    ok: true,
    items: [...loose.items, ...items],
    subtotal: fromSen(toSen(loose.subtotal) + toSen(g.list)),
    loose_subtotal: loose.subtotal,
    discount_id: loose.discount_id,
    discount_label: loose.discount_label,
    discount_amount: loose.discount_amount,
    total: fromSen(toSen(loose.total) + toSen(g.total)),
    pairs: loose.pairs + sets.length,
    gift_sets: sets.length,
    gift_set_total: g.total,
    gift_set_saving: g.saving,
  }
}
