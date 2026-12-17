// Tests for the Colour Catalogue rules and PDF (no Shopify, no database).
// Run: npx tsx scripts/test-colour-catalogue.ts [outDir]
// With outDir, sample admin and store PDFs are written there for a visual check.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  adminCaption, buildAdminCatalogue, buildStoreCatalogue, colourName, formatReadAt, isFlush, normaliseQty,
  parseSku, pdfFileName, toItems, type RawSection, type RawVariant,
} from '../lib/catalogue/build'
import { CATALOGUE_SECTIONS, KEPT_COLOUR_NUMBERS } from '../lib/catalogue/config'
import { assertReadOnly } from '../lib/catalogue/read-office-stock'
import { normaliseSkuKey } from '../lib/catalogue/photos'
import { resolveView, canManagePhotos } from '../lib/catalogue/access'
import { skuKeyFromName } from '../components/catalogue/CataloguePhotosManager'
import { generateColourCataloguePdf } from '../lib/pdf/generate-colour-catalogue'

const outDir = process.argv[2]
if (outDir) mkdirSync(outDir, { recursive: true })
let checks = 0
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); checks++ }

// ── Codes ────────────────────────────────────────────────────────────────
assert.deepEqual(parseSku('A9'), { label: 'A09', number: 9 })
assert.deepEqual(parseSku('K3'), { label: 'K03', number: 3 })
assert.deepEqual(parseSku('V6'), { label: 'V06', number: 6 })
assert.deepEqual(parseSku('c45'), { label: 'C45', number: 45 })
assert.deepEqual(parseSku('A09'), { label: 'A09', number: 9 })
assert.deepEqual(parseSku('XL-PROMO'), { label: 'XL-PROMO', number: null }) // printed as is
assert.equal(colourName('9 Grey Blue'), 'Grey Blue')
assert.equal(colourName('Aqua Blue'), 'Aqua Blue')
checks += 8

// ── Quantities: missing level and negatives are 0 ────────────────────────
assert.equal(normaliseQty(null), 0)
assert.equal(normaliseQty(undefined), 0)
assert.equal(normaliseQty(-4), 0)
assert.equal(normaliseQty(Number.NaN), 0)
assert.equal(normaliseQty(7), 7)
checks += 5

// ── Regular vs flush ────────────────────────────────────────────────────
ok(!isFlush('A', 9), 'A09 is regular')
ok(isFlush('A', 1), 'A01 is flush')
ok(isFlush('H', 4), 'H04 is flush')
ok(isFlush('C', 45), 'C45 is flush')
for (const key of ['A', 'H', 'C', 'V'] as const) {
  for (let n = 1; n <= 56; n++) {
    const kept = KEPT_COLOUR_NUMBERS.includes(n)
    ok(isFlush(key, n) === !kept, `${key}${n}: kept=${kept} must be ${kept ? 'regular' : 'flush'}`)
  }
}
for (let n = 1; n <= 12; n++) ok(!isFlush('K', n), `Kids K${n} never flush`)
ok(isFlush('A', null), 'unparsed SKU in A is not on the kept list')
assert.equal(KEPT_COLOUR_NUMBERS.length, 23)

// ── Fixture: a realistic read ────────────────────────────────────────────
const v = (sku: string | null, title: string, qty: number | null, img: string | null = `https://img/${sku}.jpg`): RawVariant =>
  ({ sku, title, imageUrl: img, pdfImageUrl: img, qty })
const raw: RawSection[] = [
  { key: 'A', variants: [
    v('A1', '1 Purple Blue', 9), v('A6', '6 Aqua Blue', 0), v('A9', '9 Grey Blue', 6), v('A13', '13 Army Green', 3),
    v('A14', '14 Deem Green', 4), v('A2', '2 Light Purple Blue', 0), v('A4', '4 Sharp Blue', 3), v('A8', '8 Tiffany', 4),
    v('A22', '22 Desert Brown', -5), v('A15', '15 Desert Green', null), v('A16', 'Xocks x Luwis 16', 50),
  ] },
  { key: 'H', variants: [v('H4', '4 Sharp Blue', 2), v('H9', '9 Grey Blue', 12)] }, // flush H04 only 2 -> no flush block in store
  { key: 'C', variants: [v('C45', '45 Donald Blue', 1), v('C27', '27 Classic Black', 0)] }, // nothing for the store
  { key: 'K', variants: [v('K3', '3 Teddy Brown', 0), v('K4', '4 Clean White', 14)] },
  { key: 'V', variants: [v('V6', '6 Aqua Blue', 13, null), v('V9', '9 Grey Blue', 2)] },
]
const readAt = '2026-12-17T07:05:00.000Z' // 3:05 PM MYT

const items = toItems(raw[0])
ok(!items.some((i) => i.sku === 'A16'), 'collab variants are skipped')
ok(items.find((i) => i.sku === 'A22')!.qty === 0, 'negative -> 0')
ok(items.find((i) => i.sku === 'A15')!.qty === 0, 'missing level -> 0')
assert.deepEqual(items.map((i) => i.label), ['A01', 'A02', 'A04', 'A06', 'A08', 'A09', 'A13', 'A14', 'A15', 'A22'], 'sorted by number')

// ── Admin view ───────────────────────────────────────────────────────────
const admin = buildAdminCatalogue(raw, readAt)
assert.deepEqual(admin.sections.map((s) => s.key), ['A', 'H', 'C', 'K', 'V'], 'section order A H C K V')
const aBlocks = admin.sections[0].blocks
assert.deepEqual(aBlocks.map((b) => b.kind), ['regular', 'flush'])
assert.deepEqual(aBlocks[0].tiles.map((t) => t.label), ['A06', 'A09', 'A13', 'A14', 'A15'], 'all kept colours, even at 0')
assert.deepEqual(aBlocks[1].tiles.map((t) => t.label), ['A01', 'A04', 'A08'], 'flush only with 1+ pair (A02, A22 at 0 hidden)')
ok(aBlocks[1].note?.startsWith('Limited stock, while stocks last.'), 'flush note')
ok(aBlocks[0].tiles.find((t) => t.label === 'A06')!.low, 'out of stock is red')
ok(aBlocks[0].tiles.find((t) => t.label === 'A13')!.low, '3 pairs is red')
ok(!aBlocks[0].tiles.find((t) => t.label === 'A14')!.low, '4 pairs is not red')
assert.equal(adminCaption({ label: 'A09', qty: 6 }), 'A09 · 6 pairs')
assert.equal(adminCaption({ label: 'C45', qty: 1 }), 'C45 · 1 pair')
assert.equal(adminCaption({ label: 'A06', qty: 0 }), 'A06 · out of stock')
const aSum = admin.sections[0].summary
assert.deepEqual(aSum, {
  regularInStore: 2, regularTotal: 5, flushInStore: 2, flushWithStock: 3,
  leftOut: [{ label: 'A04', qty: 3 }, { label: 'A13', qty: 3 }], outOfStock: 2,
  closeToCutoff: [{ label: 'A08', qty: 4 }, { label: 'A09', qty: 6 }, { label: 'A14', qty: 4 }],
})
// No kept colour in flush, no cut colour in regular
for (const s of admin.sections) for (const b of s.blocks) for (const t of b.tiles) {
  const n = parseSku(t.sku).number
  if (b.kind === 'regular') ok(n != null && KEPT_COLOUR_NUMBERS.includes(n), `${t.label} regular is kept`)
  if (b.kind === 'flush') ok(n == null || !KEPT_COLOUR_NUMBERS.includes(n), `${t.label} flush is cut`)
}
// C: flush C45 has 1 pair -> shown in admin
assert.deepEqual(admin.sections[2].blocks.map((b) => b.kind), ['regular', 'flush'])
// V: kept only -> no flush block, no "Regular colours" heading
assert.deepEqual(admin.sections[4].blocks.map((b) => [b.kind, b.heading]), [['regular', null]])
// Kids: one block, no split, kept at 0 shown
assert.deepEqual(admin.sections[3].blocks.map((b) => b.kind), ['all'])
assert.deepEqual(admin.sections[3].blocks[0].tiles.map((t) => t.label), ['K03', 'K04'])
// Empty flush block never shows in admin
const noFlush = buildAdminCatalogue([{ key: 'A', variants: [v('A1', '1 Purple', 0), v('A9', '9 Grey', 5)] }], readAt)
assert.deepEqual(noFlush.sections[0].blocks.map((b) => b.kind), ['regular'], 'empty flush block hidden in admin')
// Missing product -> admin shows the section with an empty block ("Nothing in stock")
ok(noFlush.sections[1].blocks.every((b) => b.tiles.length === 0), 'admin keeps empty sections')
// A non-kept No Show number goes to a flush block (same rule)
const vFlush = buildAdminCatalogue([{ key: 'V', variants: [v('V6', '6 Aqua', 5), v('V7', '7 Sky', 5)] }], readAt)
assert.deepEqual(vFlush.sections[4].blocks.map((b) => [b.kind, b.heading]), [['regular', 'Regular colours'], ['flush', 'Flush colours']])

// ── Store view ───────────────────────────────────────────────────────────
const store = buildStoreCatalogue(raw, readAt)
const json = JSON.stringify(store)
ok(!/"qty"|"low"|quantity|pairs/i.test(json), 'store view carries no quantities')
for (const s of store.sections) for (const b of s.blocks) for (const t of b.tiles) {
  assert.deepEqual(Object.keys(t).sort(), ['label', 'name', 'photo', 'sku'])
}
assert.deepEqual(store.sections.map((s) => s.key), ['A', 'H', 'K', 'V'], 'Crew (nothing at 4+) hidden in store view')
assert.deepEqual(store.sections[0].blocks.map((b) => [b.kind, b.tiles.map((t) => t.label)]), [
  ['regular', ['A09', 'A14']], // A13 (3) left out, A14 (4) shown
  ['flush', ['A01', 'A08']], // A04 (3) left out, A08 (4) shown
])
assert.deepEqual(store.sections[1].blocks.map((b) => b.kind), ['regular'], 'H flush block empty at 4+ -> hidden')
assert.deepEqual(store.sections[2].blocks[0].tiles.map((t) => t.label), ['K04'])
assert.deepEqual(store.sections[3].blocks[0].tiles.map((t) => t.label), ['V06'])
// Regular block empty but flush has stock -> regular block hidden, flush shown
const onlyFlush = buildStoreCatalogue([{ key: 'A', variants: [v('A1', '1 P', 8), v('A9', '9 G', 2)] }], readAt)
assert.deepEqual(onlyFlush.sections[0].blocks.map((b) => b.kind), ['flush'])
// Everything at 0 -> no sections at all
assert.equal(buildStoreCatalogue([], readAt).sections.length, 0)
checks += 30

// ── Photo order: uploaded -> Shopify -> none ─────────────────────────────
const uploaded = new Map([['A9', 'https://signed/A9.jpg']])
const withPhotos = buildStoreCatalogue(raw, readAt, (i) => uploaded.get(normaliseSkuKey(i.sku) ?? '') ?? i.shopifyImage ?? null)
const tileBy = (label: string) => withPhotos.sections.flatMap((s) => s.blocks.flatMap((b) => b.tiles)).find((t) => t.label === label)!
assert.equal(tileBy('A09').photo, 'https://signed/A9.jpg')
assert.equal(tileBy('A14').photo, 'https://img/A14.jpg')
assert.equal(tileBy('V06').photo, null) // grey tile with the colour name
assert.equal(tileBy('V06').name, 'Aqua Blue')

// ── SKU keys for photos (server and zip names agree) ─────────────────────
for (const [name, key] of [['A6.jpg', 'A6'], ['a06.JPG', 'A6'], ['photos/H13.jpeg', 'H13'], ['K3.png', 'K3'], ['V6.webp', 'V6']] as const) {
  assert.equal(skuKeyFromName(name), key)
  assert.equal(normaliseSkuKey(name.split('/').pop()!), key)
}
assert.equal(skuKeyFromName('__MACOSX/._A6.jpg'), null)
assert.equal(skuKeyFromName('notes.txt'), null)
assert.equal(normaliseSkuKey('../etc'), null)
checks += 14

// ── Who sees what ────────────────────────────────────────────────────────
assert.equal(resolveView('super_admin', false, null), 'admin')
assert.equal(resolveView('ops_manager', false, 'admin'), 'admin')
assert.equal(resolveView('ops_manager', false, 'store'), 'store') // preview
assert.equal(resolveView('store_owner', true, 'admin'), 'store') // a store can never ask for quantities
assert.equal(resolveView('store_owner', true, null), 'store')
assert.equal(resolveView('store_owner', false, null), null)
assert.equal(resolveView(null, false, 'admin'), null)
assert.equal(canManagePhotos('super_admin'), true)
assert.equal(canManagePhotos('ops_manager'), true)
assert.equal(canManagePhotos('store_owner'), false)
checks += 10

// ── Read-only guard ──────────────────────────────────────────────────────
assertReadOnly('query X { shop { name } }')
assert.throws(() => assertReadOnly('mutation { inventoryAdjustQuantities(input: {}) { userErrors { message } } }'))
assert.throws(() => assertReadOnly('query X { a } mutation Y { b }'))
assert.throws(() => assertReadOnly('{ shop { name } }')) // must be a named query document
checks += 4

// ── Names and times (Malaysia time) ──────────────────────────────────────
assert.equal(formatReadAt(readAt), '17 Dec 2026, 3:05 PM MYT')
assert.equal(pdfFileName('admin', readAt), 'Xocks Colour Catalog (with qty) - 17 Dec 2026 3:05pm.pdf')
assert.equal(pdfFileName('store', readAt), 'Xocks Colour Catalog - 17 Dec 2026 3:05pm.pdf')
assert.equal(pdfFileName('store', '2026-12-16T16:00:00.000Z'), 'Xocks Colour Catalog - 17 Dec 2026 12:00am.pdf')
assert.equal(pdfFileName('store', '2026-12-17T04:30:00.000Z'), 'Xocks Colour Catalog - 17 Dec 2026 12:30pm.pdf')
checks += 5

// ── PDFs ─────────────────────────────────────────────────────────────────
async function main() {
  const images = new Map<string, Uint8Array | null>() // no pictures -> grey tiles with names
  const a = await generateColourCataloguePdf(admin, images)
  const s = await generateColourCataloguePdf(store, images)
  const texts = (l: typeof a.layout) => l.texts.map((t) => t.text).join('\n')
  ok(texts(a.layout).includes('Color Reference Catalog'), 'PDF title')
  ok(texts(a.layout).includes('Available colours as of 17 Dec 2026, 3:05 PM MYT'), 'PDF time line')
  ok(texts(a.layout).includes('Flush colours') && texts(s.layout).includes('Flush colours'), 'flush heading in both PDFs')
  ok(texts(a.layout).includes('Limited stock, while stocks last.') && texts(s.layout).includes('Limited stock, while stocks last.'), 'flush note in both PDFs')
  ok(a.layout.tiles.filter((t) => t.flush).map((t) => t.sku).join() === 'A1,A4,A8,H4,C45', 'admin PDF flush tiles')
  ok(s.layout.tiles.filter((t) => t.flush).map((t) => t.sku).join() === 'A1,A8', 'store PDF flush tiles')
  ok(a.layout.tiles.find((t) => t.sku === 'A13')!.red && !a.layout.tiles.find((t) => t.sku === 'A14')!.red, 'admin PDF red')
  ok(a.layout.tiles.find((t) => t.sku === 'A9')!.caption === 'A09 · 6 pairs', 'admin PDF caption')
  ok(s.layout.tiles.every((t) => !/pair|stock/.test(t.caption) && !t.red), 'store PDF: code only')
  ok(!texts(s.layout).includes('Crew'), 'store PDF hides empty section')
  ok(texts(a.layout).includes('Grey Blue'), 'grey tile shows the colour name')
  // A large catalogue paginates without overlap
  const big: RawSection[] = CATALOGUE_SECTIONS.map((c) => ({ key: c.key, variants: Array.from({ length: c.key === 'K' ? 12 : 56 }, (_, i) => v(`${c.key}${i + 1}`, `${i + 1} Colour Name`, 10)) }))
  const bigPdf = await generateColourCataloguePdf(buildAdminCatalogue(big, readAt), images)
  ok(bigPdf.layout.pages >= 5 && bigPdf.layout.tiles.length === 56 * 4 + 12, `big PDF has every tile (${bigPdf.layout.pages} pages)`)
  if (outDir) {
    writeFileSync(join(outDir, 'sample-admin.pdf'), a.bytes)
    writeFileSync(join(outDir, 'sample-store.pdf'), s.bytes)
    writeFileSync(join(outDir, 'sample-big.pdf'), bigPdf.bytes)
  }
  console.log(`Colour Catalogue: all ${checks} checks passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
