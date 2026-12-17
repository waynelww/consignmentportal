// Tests for the store restock request Office (HQ) check and similar colours.
// Pure: no Shopify, no database. Run: npx tsx scripts/test-restock-office-check.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RawSection, RawVariant } from '../lib/catalogue/build'
import { buildStoreCatalogue } from '../lib/catalogue/build'
import {
  OFFICE_AVAILABLE_MIN_PAIRS, RESTOCK_MAX_SUGGESTIONS, SIMILAR_MAX_DELTA_E, STORE_MIN_PAIRS,
  isAvailableAtOffice, officeOutMessage, OFFICE_CHECK_ERROR_MESSAGE,
} from '../lib/catalogue/config'
import {
  blockedItems, buildOfficeIndex, buildRestockOfficeView, hexOfLabel, isColourCode, labelForSku, similarAtOffice,
} from '../lib/catalogue/restock-check'
import { YARN_COLOURS } from '../lib/stock/yarn-colours'

let checks = 0
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); checks++ }
const eq = <T>(a: T, b: T, msg: string) => { assert.deepEqual(a, b, msg); checks++ }

const v = (sku: string, qty: number | null, title?: string): RawVariant => ({
  sku, title: title ?? `${sku.slice(1)} Colour`, imageUrl: `https://cdn.example/${sku}.jpg`, qty,
})
const yarnName = (n: number) => YARN_COLOURS.find((c) => c.no === n)?.name ?? 'X'

// ── 1. One cutoff: 3 blocked, 4 allowed, same as the store catalogue ────────
eq(OFFICE_AVAILABLE_MIN_PAIRS, 4, 'cutoff is 4 pairs')
eq(STORE_MIN_PAIRS, OFFICE_AVAILABLE_MIN_PAIRS, 'store catalogue uses the same cutoff')
ok(!isAvailableAtOffice(3), '3 pairs = not available')
ok(isAvailableAtOffice(4), '4 pairs = available')
ok(!isAvailableAtOffice(0), '0 = not available')
{
  const raw: RawSection[] = [{ key: 'A', variants: [v('A13', 3), v('A14', 4), v('A15', null), v('A16', -2)] }]
  const idx = buildOfficeIndex(raw)
  eq(idx.get('A13')!.available, false, 'A13 at 3 blocked')
  eq(idx.get('A14')!.available, true, 'A14 at 4 allowed')
  eq(idx.get('A15')!.available, false, 'missing level = 0 = blocked')
  eq(idx.get('A16')!.available, false, 'negative = 0 = blocked')
  // The store catalogue shows exactly the available ones.
  const store = buildStoreCatalogue(raw, 'x')
  const shown = store.sections.flatMap((s) => s.blocks.flatMap((b) => b.tiles.map((t) => t.label)))
  eq(shown, ['A14'], 'store catalogue and restock check agree')
  eq(blockedItems([{ sku: 'A13' }, { sku: 'A14' }, { sku: 'A26X10' }, { sku: 'ZZ1' }], idx).map((i) => i.sku), ['A13'],
    'API check: only the 3-pair catalogue colour is refused; off-catalogue SKUs pass as before')
}

// ── Codes ───────────────────────────────────────────────────────────────────
eq(labelForSku('A9'), 'A09', 'A9 -> A09')
eq(labelForSku(' k3 '), 'K03', 'k3 -> K03')
eq(labelForSku('A26X10'), 'A26X10', 'bundle SKU unchanged')
ok(isColourCode('V27') && !isColourCode('A26X10') && !isColourCode(null), 'isColourCode')
eq(officeOutMessage('A19'), 'A19 is out of stock at Office. Pick a similar colour.', 'refusal message')
eq(OFFICE_CHECK_ERROR_MESSAGE, "Couldn't check Office stock, try again", 'read-failed message')

// ── 3. Similar colours ──────────────────────────────────────────────────────
// Navy A38 (Classic Blue) is out. Available: dark blues (16 Charcoal Blue, 6 Aqua
// Blue kept; 3 Denim Blue, 1 Purple Blue flush), greys (17 Light Grey, 9 Grey Blue),
// and the same blues in Half (other cut, never offered).
{
  const raw: RawSection[] = [
    { key: 'A', variants: [v('A38', 0), v('A16', 10), v('A6', 9), v('A3', 8), v('A1', 8), v('A17', 50), v('A9', 50), v('A26', 50)] },
    { key: 'H', variants: [v('H38', 50), v('H16', 50)] },
  ]
  const idx = buildOfficeIndex(raw)
  const r = similarAtOffice('A38', idx)!
  ok(r, 'navy gets suggestions')
  eq(r.kind, 'similar', 'close matches -> "Similar colours in stock"')
  ok(r.options.length <= RESTOCK_MAX_SUGGESTIONS, 'max 3')
  ok(r.options.every((o) => o.cut === 'A'), 'same cut only (no Half)')
  ok(r.options.every((o) => o.available), 'available only')
  const labels = r.options.map((o) => o.label)
  ok(!labels.includes('A17') && !labels.includes('A09') && !labels.includes('A26'), `no grey/white before the navies: ${labels}`)
  // Regular first, then flush; within each, closest first.
  const firstFlush = r.options.findIndex((o) => o.flush)
  ok(firstFlush === -1 || r.options.slice(firstFlush).every((o) => o.flush), 'regular before flush')
  const regs = r.options.filter((o) => !o.flush)
  ok(regs.every((o, i) => i === 0 || regs[i - 1].deltaE <= o.deltaE), 'regular ones closest first')
  eq(labels, ['A16', 'A06', 'A03'], 'navy -> Charcoal Blue, Aqua Blue (regular), then Denim Blue (flush)')
  ok(r.options.every((o) => o.deltaE <= SIMILAR_MAX_DELTA_E), 'all within the similar distance')
  // Flush tag carried.
  eq(r.options.map((o) => o.flush), [false, false, true], 'flush flags')

  // A 3-pair colour is never offered (cutoff applies to suggestions too).
  const raw2: RawSection[] = [{ key: 'A', variants: [v('A38', 0), v('A16', 3), v('A3', 4)] }]
  eq(similarAtOffice('A38', buildOfficeIndex(raw2))!.options.map((o) => o.label), ['A03'], '3-pair A16 not offered, 4-pair A03 is')
}

// No name matching: give every colour a misleading Shopify title; order is unchanged.
{
  const raw: RawSection[] = [{ key: 'A', variants: [
    v('A38', 0, '38 Navy'), v('A16', 10, '16 Navy Twin'), v('A17', 10, '17 Navy Blue'), v('A9', 10, '9 Classic Blue'),
  ] }]
  const labels = similarAtOffice('A38', buildOfficeIndex(raw))!.options.map((o) => o.label)
  eq(labels[0], 'A16', 'colour distance wins, not the title')
  ok(!labels.includes('A17'), 'Light Grey titled "Navy Blue" is not offered for navy')
  // Same hex test with names swapped must give the same order.
  const swapped: RawSection[] = [{ key: 'A', variants: [
    v('A38', 0, '38 Light Grey'), v('A16', 10, '16 Light Grey'), v('A17', 10, '17 Classic Blue'), v('A9', 10, '9 Classic Blue'),
  ] }]
  eq(similarAtOffice('A38', buildOfficeIndex(swapped))!.options.map((o) => o.label), labels, 'renaming colours changes nothing')
}

// Nothing close: the 3 closest anyway, labelled "Closest available".
{
  const raw: RawSection[] = [{ key: 'A', variants: [v('A26', 0, '26 Clean White'), v('A27', 10), v('A19', 10), v('A21', 10), v('A29', 10)] }]
  const r = similarAtOffice('A26', buildOfficeIndex(raw))!
  eq(r.kind, 'closest', 'white with only darks -> "Closest available"')
  eq(r.options.length, 3, 'still 3 shown')
  ok(r.options.every((o) => o.deltaE > SIMILAR_MAX_DELTA_E), 'all beyond the similar distance')
}

// Kids: K codes through KIDS_COLOURS; K11/K12 have no hex -> no suggestions, never suggested.
{
  ok(hexOfLabel('K11') === null && hexOfLabel('K12') === null, 'K11/K12 have no hex')
  ok(hexOfLabel('K05') !== null, 'K5 has a hex (Classic Black)')
  const raw: RawSection[] = [{ key: 'K', variants: [v('K11', 0), v('K12', 20), v('K5', 0), v('K2', 20), v('K3', 20), v('K4', 20)] }]
  const idx = buildOfficeIndex(raw)
  eq(similarAtOffice('K11', idx), null, 'no hex -> no suggestions')
  const k5 = similarAtOffice('K05', idx)!
  ok(!k5.options.some((o) => o.label === 'K12'), 'K12 (no hex) is never suggested')
  ok(k5.options.every((o) => o.cut === 'K'), 'Kids -> Kids only')
}

// No Show -> No Show; Crew -> Crew.
{
  const raw: RawSection[] = [
    { key: 'V', variants: [v('V27', 0), v('V18', 0), v('V54', 10), v('V6', 10)] },
    { key: 'C', variants: [v('C27', 10), v('C18', 10)] },
  ]
  const r = similarAtOffice('V27', buildOfficeIndex(raw))!
  ok(r.options.every((o) => o.cut === 'V'), 'No Show -> No Show only')
}

// ── The store response: product ids, codes, names, photos, flags. No numbers. ─
{
  const raw: RawSection[] = [
    { key: 'A', variants: [v('A38', 0), v('A16', 999), v('A6', 1234), v('A3', 777), v('A26', 3), v('A99', 0)] },
    { key: 'K', variants: [v('K11', 0)] },
  ]
  const products = [
    { id: 'p38', sku: 'A38' }, { id: 'p16', sku: 'A16' }, { id: 'p6', sku: 'A6' }, { id: 'p3', sku: 'A3' },
    { id: 'p26', sku: 'A26' }, { id: 'pK11', sku: 'K11' }, { id: 'pBundle', sku: 'A26X10' },
  ]
  const view = buildRestockOfficeView(products, buildOfficeIndex(raw), '2026-12-17T08:00:00Z')
  eq(view.available, { p38: false, p16: true, p6: true, p3: true, p26: false, pK11: false }, 'availability per product; bundle absent')
  eq(view.suggestions.p38.product_ids, ['p16', 'p6', 'p3'], 'suggestions as product ids')
  ok(!view.suggestions.pK11, 'K11 gets none')
  ok(!('A99' in view.colours), 'colour without a product is not offered')
  const json = JSON.stringify(view)
  for (const n of ['999', '1234', '777']) ok(!json.includes(n), `quantity ${n} not in the store response`)
  ok(!/"(qty|quantity|hqQty|hq_available_qty|deltaE)"/.test(json), 'no quantity-like keys in the store response')
}

// ── Read-only: the new code never writes stock ──────────────────────────────
{
  const root = join(__dirname, '..')
  const files = [
    'lib/catalogue/restock-check.ts', 'app/api/restock/office-availability/route.ts',
    'app/api/restock/request/route.ts', 'app/(store)/store/restock-request/page.tsx',
  ]
  for (const f of files) {
    const src = readFileSync(join(root, f), 'utf8')
    ok(!/from\(['"](location_stock|stock_transfers)['"]\)/.test(src), `${f}: no location_stock / stock_transfers`)
    ok(!/\bmutation\b/.test(src), `${f}: no Shopify mutation`)
  }
  const office = readFileSync(join(root, 'app/api/restock/office-availability/route.ts'), 'utf8')
  ok(!/\.(insert|update|upsert|delete)\(/.test(office), 'office-availability writes nothing')
}

console.log(`restock office check: ${checks} checks passed`)
