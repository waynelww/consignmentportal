import { CUT_BY_LETTER, CUT_LABELS, parseCutCode, type CutKey } from '../products/cut'
import { isPatchSku } from './catalog'
import { ALL_DAYS } from './sales-summary'

// Admin event page → "Products sold": every non-voided pos_sale_items line,
// grouped by product TYPE (not colour), Shopify-analytics style. Pure and
// read-only; the browser works it out from the admin pos-sales API's list.
//
// Type of a line, first match wins:
//   1. SKU "Patches": RM4 lines → Patches (RM4); RM0 lines → FREE 6 / FREE 10
//      Patches (by patches per item, stock_qty ÷ qty, or the line name).
//      Checked first because the patch product's category is "ankle".
//   2. A whole Plain Series code (shared parseCutCode): A Ankle, H Half,
//      C Crew, V No Show, K Kids. Category alone never makes a cut: hundreds of
//      word-SKU products (patch socks, specials) carry category "ankle".
//   3. Product category "design" → Design.
//   4. Anything else → Other (colours listed by product name).
//
// Items sold = line qty (pairs, or pieces for patches / FREE patch items).
// Gross = qty × unit price, BEFORE discounts (discounts are per sale).
// Money summed in cents.

export type TypeKey = CutKey | 'design' | 'patches' | 'free6' | 'free10' | 'other'

export const TYPE_LABELS: Record<TypeKey, string> = {
  ...CUT_LABELS,
  design: 'Design',
  patches: 'Patches (RM4)',
  free6: 'FREE 6 Patches',
  free10: 'FREE 10 Patches',
  other: 'Other',
}

export interface SoldItem {
  product_id?: string | null
  sku: string
  name: string
  qty: number
  stock_qty: number
  unit_price: number
  category?: string | null
  image_url?: string | null
}
export interface SoldSale { event_day: string; voided_at: string | null; discount_amount: number; discount_label?: string | null; items: SoldItem[] }

export interface ColourRow { key: string; sku: string; colour: string; qty: number; gross: number; image_url: string | null }
export interface TypeRow {
  key: TypeKey; label: string; qty: number; gross: number; share: number
  /** Patches given for FREE 6 / 10 rows (qty × 6 or 10); null otherwise. */
  patches: number | null
  image_url: string | null
  colours: ColourRow[]
}
export interface ProductsSold { types: TypeRow[]; qty: number; gross: number; discounts: number }

const cents = (n: number) => Math.round(Number(n) * 100)

export function typeOfLine(i: Pick<SoldItem, 'sku' | 'name' | 'qty' | 'stock_qty' | 'unit_price' | 'category'>): TypeKey {
  if (isPatchSku(i.sku)) {
    if (Number(i.unit_price) > 0) return 'patches'
    const per = i.qty > 0 ? i.stock_qty / i.qty : 0
    if (per === 10 || /\b10\b/.test(i.name)) return 'free10'
    return 'free6'
  }
  const code = parseCutCode(i.sku)
  if (code) return CUT_BY_LETTER[code.letter]
  if ((i.category ?? '').trim().toLowerCase() === 'design') return 'design'
  return 'other'
}

/** "Plain Series - Ankle - Classic Black" → "Classic Black"; a name with no " - " stays whole. */
export function colourOf(name: string): string {
  const parts = name.split(' - ')
  return (parts.length > 1 ? parts[parts.length - 1] : name).trim()
}

export function summariseProductsSold(sales: SoldSale[], day: string = ALL_DAYS): ProductsSold {
  const live = sales.filter((s) => !s.voided_at && (day === ALL_DAYS || s.event_day === day))
  type ColAcc = { key: string; sku: string; names: Map<string, number>; qty: number; gross: number; image_url: string | null }
  type TypeAcc = { key: TypeKey; qty: number; gross: number; patches: number; colours: Map<string, ColAcc> }
  const types = new Map<TypeKey, TypeAcc>()
  let discounts = 0

  for (const s of live) {
    discounts += cents(s.discount_amount)
    for (const i of s.items) {
      const key = typeOfLine(i)
      const t = types.get(key) ?? { key, qty: 0, gross: 0, patches: 0, colours: new Map() }
      const g = i.qty * cents(i.unit_price)
      t.qty += i.qty; t.gross += g; t.patches += i.stock_qty
      // Plain Series colours merge by SKU (A55 from a collab product is the same
      // colour); everything else is listed by product name.
      const colKey = key === 'other' || key === 'design' ? i.name : i.sku.trim().toUpperCase()
      const c = t.colours.get(colKey) ?? { key: colKey, sku: i.sku, names: new Map(), qty: 0, gross: 0, image_url: null }
      c.qty += i.qty; c.gross += g
      c.names.set(i.name, (c.names.get(i.name) ?? 0) + i.qty)
      if (!c.image_url && i.image_url) c.image_url = i.image_url
      t.colours.set(colKey, c)
      types.set(key, t)
    }
  }

  const totalQty = [...types.values()].reduce((a, t) => a + t.qty, 0)
  const totalGross = [...types.values()].reduce((a, t) => a + t.gross, 0)
  const byQty = <T extends { qty: number; gross: number }>(a: T, b: T) => b.qty - a.qty || b.gross - a.gross

  const rows: TypeRow[] = [...types.values()].map((t) => {
    const colours: ColourRow[] = [...t.colours.values()].map((c) => {
      // Colour name from the product that sold most under this SKU.
      const top = [...c.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? ''
      return { key: c.key, sku: c.sku, colour: t.key === 'other' || t.key === 'design' ? top : colourOf(top), qty: c.qty, gross: c.gross / 100, image_url: c.image_url }
    }).sort((a, b) => byQty(a, b) || a.sku.localeCompare(b.sku, undefined, { numeric: true }))
    return {
      key: t.key, label: TYPE_LABELS[t.key], qty: t.qty, gross: t.gross / 100,
      share: totalQty ? (t.qty / totalQty) * 100 : 0,
      patches: t.key === 'free6' || t.key === 'free10' ? t.patches : null,
      // The type's photo = its best-selling colour's photo.
      image_url: colours.find((c) => c.image_url)?.image_url ?? null,
      colours,
    }
  }).sort((a, b) => byQty(a, b) || a.label.localeCompare(b.label))

  return { types: rows, qty: totalQty, gross: totalGross / 100, discounts: discounts / 100 }
}

// "Combos & discounts used": one row per pos_sales.discount_label used by the
// non-voided sales in the filter, plus "No discount". Times used = sales;
// discount = sum of discount_amount, so the rows add up to the same discount
// total as summariseProductsSold. A sale with an amount but no label (should
// not happen) is kept as "Discount (no label)" so the total still matches.
export const NO_DISCOUNT = 'No discount'
export const UNLABELLED_DISCOUNT = 'Discount (no label)'
export interface DiscountRow { label: string; times: number; amount: number; none: boolean }
export interface DiscountsUsed { rows: DiscountRow[]; times: number; amount: number }

export function summariseDiscounts(sales: SoldSale[], day: string = ALL_DAYS): DiscountsUsed {
  const live = sales.filter((s) => !s.voided_at && (day === ALL_DAYS || s.event_day === day))
  const by = new Map<string, { label: string; times: number; amount: number; none: boolean }>()
  for (const s of live) {
    const label = (s.discount_label ?? '').trim()
    const amt = cents(s.discount_amount)
    const key = label || (amt > 0 ? UNLABELLED_DISCOUNT : NO_DISCOUNT)
    const r = by.get(key) ?? { label: key, times: 0, amount: 0, none: key === NO_DISCOUNT }
    r.times++; r.amount += amt
    by.set(key, r)
  }
  const rows = [...by.values()]
    .map((r) => ({ ...r, amount: r.amount / 100 }))
    .sort((a, b) => b.times - a.times || b.amount - a.amount || a.label.localeCompare(b.label))
  return { rows, times: live.length, amount: rows.reduce((a, r) => a + Math.round(r.amount * 100), 0) / 100 }
}
