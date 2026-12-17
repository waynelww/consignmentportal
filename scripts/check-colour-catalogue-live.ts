// READ-ONLY live check of the Colour Catalogue against Shopify Office (HQ).
// Runs Shopify queries only; writes nothing anywhere except the optional PDFs to outDir.
// Run: npx tsx scripts/check-colour-catalogue-live.ts [outDir]
// Needs SHOPIFY_STORE_DOMAIN + SHOPIFY_ADMIN_TOKEN. Photos come only from Shopify.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findCatalogueProducts, readOfficeStock, readProductVariants } from '../lib/catalogue/read-office-stock'
import { buildAdminCatalogue, buildStoreCatalogue, pdfFileName, toItems } from '../lib/catalogue/build'
import { CATALOGUE_SECTIONS } from '../lib/catalogue/config'
import { fetchPdfImages } from '../lib/catalogue/pdf-images'
import { generateColourCataloguePdf } from '../lib/pdf/generate-colour-catalogue'

async function main() {
  const outDir = process.argv[2]
  if (outDir) mkdirSync(outDir, { recursive: true })
  const t0 = Date.now()
  const read = await readOfficeStock()
  console.log(`Read in ${Date.now() - t0} ms at ${read.readAt}`)
  for (const p of read.products) console.log(`  ${p.key} ${p.title}: ${p.variants} variants, ${p.pages} page(s)`)
  assert.deepEqual(read.products.map((p) => p.title), CATALOGUE_SECTIONS.map((s) => s.productTitle), 'all 5 products, exact titles')
  assert.deepEqual(read.products.map((p) => p.variants), [56, 56, 56, 12, 10], 'variant counts')

  // Paging: 20 per page must give exactly the same variants as one 100 page.
  const ids = await findCatalogueProducts(new AbortController().signal)
  const paged = await readProductVariants(ids.get('A')!.id, new AbortController().signal, 20)
  assert.equal(paged.pages, 3, 'Ankle reads in 3 pages of 20')
  assert.deepEqual(paged.variants.map((v) => v.sku), read.sections[0].variants.map((v) => v.sku), 'paged read matches')

  const v = toItems(read.sections.find((s) => s.key === 'V')!)
  const v06 = v.find((i) => i.label === 'V06')!
  console.log(`  No Show: ${v.map((i) => `${i.label}=${i.qty}`).join(' ')}`)
  assert.ok(v.some((i) => i.qty > 0), 'No Show has real Office (HQ) numbers, not all zeros')
  assert.equal(v06.name, 'Aqua Blue')

  const admin = buildAdminCatalogue(read.sections, read.readAt)
  const store = buildStoreCatalogue(read.sections, read.readAt)
  assert.ok(!/"qty"|"low"/.test(JSON.stringify(store)), 'store view has no quantities')
  for (const s of admin.sections) {
    const m = s.summary
    console.log(`  ${s.title}: store regular ${m.regularInStore}/${m.regularTotal}, flush ${m.flushInStore}/${m.flushWithStock}; left out ${m.leftOut.map((c) => `${c.label}(${c.qty})`).join(' ') || '-'}; out ${m.outOfStock}; close ${m.closeToCutoff.map((c) => `${c.label}(${c.qty})`).join(' ') || '-'}`)
  }

  // Every colour in all 5 sections has its Shopify variant photo (screen + small PDF copy).
  const allItems = read.sections.flatMap((s) => toItems(s))
  const noPhoto = allItems.filter((i) => !i.shopifyImage || !i.shopifyPdfImage).map((i) => i.label)
  console.log(`  Shopify photos: ${allItems.length - noPhoto.length}/${allItems.length} colours${noPhoto.length ? `, missing: ${noPhoto.join(' ')}` : ''}`)
  assert.equal(noPhoto.length, 0, 'every colour has a Shopify photo')
  assert.ok(allItems.every((i) => /_400x\./.test(i.shopifyPdfImage ?? '')), 'PDF images are asked for at 400 px wide')
  for (const cat of [admin, store]) {
    const tiles = cat.sections.flatMap((s) => s.blocks.flatMap((b) => b.tiles))
    assert.ok(tiles.every((t) => t.photo), `${cat.view}: every tile on screen has a photo`)
  }

  {
    const pdfUrls = new Map(allItems.map((i) => [i.sku, i.shopifyPdfImage ?? null]))
    for (const cat of [admin, store]) {
      const t1 = Date.now()
      const skus = cat.sections.flatMap((s) => s.blocks.flatMap((b) => b.tiles.map((t) => t.sku)))
      const images = await fetchPdfImages(skus, (sku) => pdfUrls.get(sku) ?? null)
      const { bytes, layout } = await generateColourCataloguePdf(cat, images)
      const name = pdfFileName(cat.view, cat.readAt)
      if (outDir) writeFileSync(join(outDir, name), bytes)
      const ms = Date.now() - t1
      console.log(`  ${name}: ${layout.pages} pages, ${layout.tiles.length} tiles (${layout.tiles.filter((t) => t.photo).length} photos), ${(bytes.length / 1024).toFixed(0)} KB, ${ms} ms`)
      assert.ok(layout.tiles.length > 0 && layout.tiles.every((t) => t.photo), `${cat.view} PDF: every tile has its photo`)
      assert.ok(bytes.length < 4_000_000, `${cat.view} PDF under Vercel's 4.5 MB response cap`)
      assert.ok(ms < 30_000, `${cat.view} PDF well inside the 60 s limit`)
    }
  }
  console.log('Live check passed (read-only)')
}
main().catch((e) => { console.error(e); process.exit(1) })
