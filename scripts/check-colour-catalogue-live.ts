// READ-ONLY live check of the Colour Catalogue against Shopify Office (HQ).
// Runs Shopify queries only; writes nothing anywhere except the optional PDFs to outDir.
// Run: npx tsx scripts/check-colour-catalogue-live.ts [outDir]
// Needs SHOPIFY_STORE_DOMAIN + SHOPIFY_ADMIN_TOKEN (and Supabase keys for uploaded photos).
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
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

  if (outDir) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    const db = createClient(url!, key!, { auth: { persistSession: false } })
    const shopifyPdf = new Map<string, string>()
    for (const s of read.sections) for (const i of toItems(s)) if (i.shopifyPdfImage) shopifyPdf.set(i.sku, i.shopifyPdfImage)
    for (const cat of [admin, store]) {
      const t1 = Date.now()
      const skus = cat.sections.flatMap((s) => s.blocks.flatMap((b) => b.tiles.map((t) => t.sku)))
      const images = await fetchPdfImages(db, skus, (sku) => ({ uploadPath: null, shopifyUrl: shopifyPdf.get(sku) ?? null }))
      const { bytes, layout } = await generateColourCataloguePdf(cat, images)
      const name = pdfFileName(cat.view, cat.readAt)
      writeFileSync(join(outDir, name), bytes)
      console.log(`  ${name}: ${layout.pages} pages, ${layout.tiles.length} tiles (${layout.tiles.filter((t) => t.photo).length} photos), ${(bytes.length / 1024).toFixed(0)} KB, ${Date.now() - t1} ms`)
    }
  }
  console.log('Live check passed (read-only)')
}
main().catch((e) => { console.error(e); process.exit(1) })
