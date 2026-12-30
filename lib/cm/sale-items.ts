// How a sale's items read in admin tables and CSVs. Pure.
// A gift set is two rows (kind gift_pair + gift_patch, same gift_set_no): it reads as one line,
// "Gift set 1 · H26 + Patch Tapir". Other rows read "SKU×qty".

export interface SaleItemLite {
  sku: string
  name: string
  kind: string
  qty: number
  gift_set_no?: number | null
}

export const isGiftKind = (kind: string) => kind === 'gift_pair' || kind === 'gift_patch'

/** Each gift set in the sale, by set number: the pair's SKU and the patch's name. */
export function giftSetsOf(items: SaleItemLite[]): { no: number; pair: string; patch: string }[] {
  const by = new Map<number, { no: number; pair: string; patch: string }>()
  for (const i of items) {
    if (!isGiftKind(i.kind) || i.gift_set_no == null) continue
    const g = by.get(i.gift_set_no) ?? { no: i.gift_set_no, pair: '', patch: '' }
    if (i.kind === 'gift_pair') g.pair = i.sku
    else g.patch = i.name
    by.set(i.gift_set_no, g)
  }
  return [...by.values()].sort((a, b) => a.no - b.no)
}

/** "Gift set 1 · H26 + Patch Tapir, H12×1" (screen) — sep '; ' and withKind for the CSV. */
export function describeSaleItems(items: SaleItemLite[], opts: { sep?: string; withKind?: boolean } = {}): string {
  const sep = opts.sep ?? ', '
  const gifts = giftSetsOf(items).map((g) => `Gift set ${g.no} · ${g.pair} + ${g.patch}`)
  const loose = items.filter((i) => !isGiftKind(i.kind))
    .map((i) => (opts.withKind ? `${i.sku} x${i.qty} (${i.kind})` : `${i.sku}×${i.qty}`))
  return [...gifts, ...loose].join(sep)
}
