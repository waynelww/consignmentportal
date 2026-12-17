// Colour Catalogue rules (pure: no Shopify, no database, no stock writes).
// Turns a live Office (HQ) read into the admin view or the store view.
// Pinned by `npx tsx scripts/test-colour-catalogue.ts`.
import {
  CATALOGUE_SECTIONS, CLOSE_TO_CUTOFF_MAX, COLLAB_PATTERN, FLUSH_HEADING, FLUSH_NOTE,
  KEPT_COLOUR_NUMBERS, LOW_RED_MAX, REGULAR_HEADING, STORE_MIN_PAIRS, type CutKey,
} from './config'

/** One Shopify variant as read (quantity null = no inventory level at Office (HQ)). */
export interface RawVariant {
  sku: string | null
  title: string
  imageUrl: string | null
  /** Smaller copy for the PDF. */
  pdfImageUrl?: string | null
  qty: number | null | undefined
}

export interface RawSection {
  key: CutKey
  variants: RawVariant[]
}

export interface CatalogueItem {
  sku: string
  label: string
  name: string
  number: number | null
  qty: number
  flush: boolean
  shopifyImage: string | null
  shopifyPdfImage: string | null
}

/** Store tile: never carries a quantity. */
export interface StoreTile {
  sku: string
  label: string
  name: string
  photo: string | null
}

export interface AdminTile extends StoreTile {
  qty: number
  low: boolean
}

export type BlockKind = 'regular' | 'flush' | 'all'

export interface Block<T> {
  kind: BlockKind
  heading: string | null
  note: string | null
  tiles: T[]
}

export interface CodeQty { label: string; qty: number }

export interface SectionSummary {
  regularInStore: number
  regularTotal: number
  flushInStore: number
  flushWithStock: number
  leftOut: CodeQty[]
  outOfStock: number
  closeToCutoff: CodeQty[]
}

export interface Section<T> {
  key: CutKey
  title: string
  blocks: Block<T>[]
}

export interface AdminSection extends Section<AdminTile> {
  summary: SectionSummary
}

export interface AdminCatalogue {
  view: 'admin'
  readAt: string
  sections: AdminSection[]
}

export interface StoreCatalogue {
  view: 'store'
  readAt: string
  sections: Section<StoreTile>[]
}

export type Catalogue = AdminCatalogue | StoreCatalogue

const KEPT = new Set(KEPT_COLOUR_NUMBERS)

/** Missing level, null, NaN or negative all read as 0. Never trusted beyond display. */
export function normaliseQty(q: number | null | undefined): number {
  if (q == null || !Number.isFinite(q)) return 0
  return q < 0 ? 0 : Math.floor(q)
}

/** A9 → A09, K3 → K03, V6 → V06. A SKU that is not letter+number prints as is. */
export function parseSku(sku: string): { label: string; number: number | null } {
  const m = /^([AHCKV])0*(\d{1,2})$/i.exec(sku.trim())
  if (!m) return { label: sku.trim(), number: null }
  const n = Number(m[2])
  return { label: `${m[1].toUpperCase()}${String(n).padStart(2, '0')}`, number: n }
}

/** "9 Grey Blue" → "Grey Blue". */
export function colourName(variantTitle: string): string {
  const stripped = variantTitle.replace(/^\s*\d+\s*[-.:]?\s*/, '').trim()
  return stripped || variantTitle.trim()
}

/** Kept-list rule. Sections without a flush split (Kids) are never flush. */
export function isFlush(key: CutKey, number: number | null): boolean {
  const cfg = CATALOGUE_SECTIONS.find((s) => s.key === key)
  if (!cfg?.flushSplit) return false
  return number == null || !KEPT.has(number)
}

export function isCollab(v: RawVariant): boolean {
  return COLLAB_PATTERN.test(v.sku ?? '') || COLLAB_PATTERN.test(v.title)
}

export function toItems(section: RawSection): CatalogueItem[] {
  const items: CatalogueItem[] = []
  for (const v of section.variants) {
    const sku = (v.sku ?? '').trim()
    if (!sku || isCollab(v)) continue
    const { label, number } = parseSku(sku)
    items.push({
      sku, label, number,
      name: colourName(v.title),
      qty: normaliseQty(v.qty),
      flush: isFlush(section.key, number),
      shopifyImage: v.imageUrl,
      shopifyPdfImage: v.pdfImageUrl ?? v.imageUrl,
    })
  }
  return items.sort((a, b) =>
    (a.number ?? 999) - (b.number ?? 999) || a.label.localeCompare(b.label))
}

export type PhotoFor = (item: CatalogueItem) => string | null

const defaultPhoto: PhotoFor = (i) => i.shopifyImage

function blocksFor<T>(key: CutKey, regular: T[], flush: T[], dropEmptyRegular: boolean): Block<T>[] {
  const cfg = CATALOGUE_SECTIONS.find((s) => s.key === key)!
  if (!cfg.flushSplit) return [{ kind: 'all', heading: null, note: null, tiles: regular }]
  const blocks: Block<T>[] = []
  // A/H/C always name the regular block; No Show only when a flush block sits under it.
  const showRegularHeading = key !== 'V' || flush.length > 0
  if (regular.length > 0 || !dropEmptyRegular) {
    blocks.push({ kind: 'regular', heading: showRegularHeading ? REGULAR_HEADING : null, note: null, tiles: regular })
  }
  // An empty flush block never shows, in either view.
  if (flush.length > 0) blocks.push({ kind: 'flush', heading: FLUSH_HEADING, note: FLUSH_NOTE, tiles: flush })
  return blocks
}

export function summarise(items: CatalogueItem[]): SectionSummary {
  const reg = items.filter((i) => !i.flush)
  const fl = items.filter((i) => i.flush)
  return {
    regularInStore: reg.filter((i) => i.qty >= STORE_MIN_PAIRS).length,
    regularTotal: reg.length,
    flushInStore: fl.filter((i) => i.qty >= STORE_MIN_PAIRS).length,
    flushWithStock: fl.filter((i) => i.qty >= 1).length,
    leftOut: items.filter((i) => i.qty >= 1 && i.qty < STORE_MIN_PAIRS).map((i) => ({ label: i.label, qty: i.qty })),
    outOfStock: reg.filter((i) => i.qty === 0).length,
    closeToCutoff: items.filter((i) => i.qty >= STORE_MIN_PAIRS && i.qty <= CLOSE_TO_CUTOFF_MAX).map((i) => ({ label: i.label, qty: i.qty })),
  }
}

/** Admin view: every colour with 1+ pair, plus kept colours at 0. Flush only with 1+. */
export function buildAdminCatalogue(raw: RawSection[], readAt: string, photoFor: PhotoFor = defaultPhoto): AdminCatalogue {
  const sections = CATALOGUE_SECTIONS.map((cfg) => {
    const items = toItems(raw.find((r) => r.key === cfg.key) ?? { key: cfg.key, variants: [] })
    const tile = (i: CatalogueItem): AdminTile => ({
      sku: i.sku, label: i.label, name: i.name, photo: photoFor(i), qty: i.qty, low: i.qty <= LOW_RED_MAX,
    })
    const regular = items.filter((i) => !i.flush).map(tile)
    const flush = items.filter((i) => i.flush && i.qty >= 1).map(tile)
    return { key: cfg.key, title: cfg.title, blocks: blocksFor(cfg.key, regular, flush, false), summary: summarise(items) }
  })
  return { view: 'admin', readAt, sections }
}

/** Store view: code only, colours with STORE_MIN_PAIRS+ pairs. Quantities never leave this function. */
export function buildStoreCatalogue(raw: RawSection[], readAt: string, photoFor: PhotoFor = defaultPhoto): StoreCatalogue {
  const sections: Section<StoreTile>[] = []
  for (const cfg of CATALOGUE_SECTIONS) {
    const items = toItems(raw.find((r) => r.key === cfg.key) ?? { key: cfg.key, variants: [] })
      .filter((i) => i.qty >= STORE_MIN_PAIRS)
    // Built field by field so no quantity can ride along.
    const tile = (i: CatalogueItem): StoreTile => ({ sku: i.sku, label: i.label, name: i.name, photo: photoFor(i) })
    const blocks = blocksFor(cfg.key, items.filter((i) => !i.flush).map(tile), items.filter((i) => i.flush).map(tile), true)
    if (blocks.every((b) => b.tiles.length === 0)) continue // hidden in the store view
    sections.push({ key: cfg.key, title: cfg.title, blocks })
  }
  return { view: 'store', readAt, sections }
}

/** Admin tile caption: "A09 · 6 pairs", "1 pair", 0 → "A06 · out of stock". */
export function adminCaption(t: { label: string; qty: number }): string {
  if (t.qty <= 0) return `${t.label} · out of stock`
  return `${t.label} · ${t.qty} ${t.qty === 1 ? 'pair' : 'pairs'}`
}

const MYT = 'Asia/Kuala_Lumpur'

function parts(iso: string) {
  const d = new Date(iso)
  const get = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: MYT, ...o }).format(d)
  const hour24 = Number(new Intl.DateTimeFormat('en-GB', { timeZone: MYT, hour: '2-digit', hourCycle: 'h23' }).format(d))
  const minute = new Intl.DateTimeFormat('en-GB', { timeZone: MYT, minute: '2-digit' }).format(d).padStart(2, '0')
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return {
    day: Number(get({ day: 'numeric' })),
    mon: get({ month: 'short' }).slice(0, 3),
    year: get({ year: 'numeric' }),
    h12, minute, ampm: hour24 < 12 ? 'am' : 'pm',
  }
}

/** "17 Dec 2026, 3:05 PM MYT" (the time of the Shopify read). */
export function formatReadAt(iso: string): string {
  const p = parts(iso)
  return `${p.day} ${p.mon} ${p.year}, ${p.h12}:${p.minute} ${p.ampm.toUpperCase()} MYT`
}

/** "Xocks Colour Catalog (with qty) - 17 Dec 2026 3:05pm.pdf" / "Xocks Colour Catalog - …pdf". */
export function pdfFileName(view: 'admin' | 'store', iso: string): string {
  const p = parts(iso)
  const stamp = `${p.day} ${p.mon} ${p.year} ${p.h12}:${p.minute}${p.ampm}`
  return view === 'admin' ? `Xocks Colour Catalog (with qty) - ${stamp}.pdf` : `Xocks Colour Catalog - ${stamp}.pdf`
}
