// Catalogue photos (admin + ops). GET lists every catalogue SKU (live, read-only
// Shopify read) with its current photo; POST uploads or replaces one SKU's photo;
// DELETE removes it (the catalogue then falls back to the Shopify image).
// Every change is logged in catalogue_photo_log. No stock is read for writing or changed.
import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { canManagePhotos, currentViewer } from '@/lib/catalogue/access'
import { readOfficeStock } from '@/lib/catalogue/read-office-stock'
import { toItems } from '@/lib/catalogue/build'
import { CATALOGUE_SECTIONS, SHOPIFY_ERROR_MESSAGE } from '@/lib/catalogue/config'
import {
  CATALOGUE_PHOTO_BUCKET, isMissingStore, loadCataloguePhotos, normaliseSkuKey, signedScreenUrls,
} from '@/lib/catalogue/photos'
import { decodePhoto, removePhotos } from '@/lib/photos/server'
import { createServiceClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }
const NOT_READY = 'The catalogue photo store is not set up yet (migration 20261223_catalogue_photos.sql is not applied).'

async function guard() {
  const viewer = await currentViewer()
  if (!viewer) return { error: Response.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE }) }
  if (!canManagePhotos(viewer.role)) return { error: Response.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE }) }
  return { viewer }
}

export async function GET() {
  const g = await guard()
  if (g.error) return g.error
  const db = await createServiceClient()
  const photos = await loadCataloguePhotos(db)
  const urls = await signedScreenUrls(db, photos.rows).catch(() => new Map<string, string>())
  let shopifyError: string | null = null
  const sections: { key: string; title: string; items: { sku: string; label: string; name: string; flush: boolean; shopifyImage: string | null }[] }[] = []
  try {
    const read = await readOfficeStock()
    for (const cfg of CATALOGUE_SECTIONS) {
      const raw = read.sections.find((s) => s.key === cfg.key)
      const items = raw ? toItems(raw) : []
      // Photo list only: no quantities in this response.
      sections.push({ key: cfg.key, title: cfg.title, items: items.map((i) => ({ sku: i.sku, label: i.label, name: i.name, flush: i.flush, shopifyImage: i.shopifyImage })) })
    }
  } catch (e) {
    console.error(`[catalogue-photos] Shopify read failed: ${e instanceof Error ? e.message : e}`)
    shopifyError = SHOPIFY_ERROR_MESSAGE
  }
  const uploaded = [...photos.rows.entries()].map(([key, r]) => ({ key, sku: r.sku, updated_at: r.updated_at, url: urls.get(key) ?? null }))
  return Response.json({ ready: photos.ready, shopifyError, sections, uploaded }, { headers: NO_STORE })
}

const PostBody = z.object({
  sku: z.string().min(1).max(40),
  image: z.string().min(1),
  pdfImage: z.string().min(1),
  via: z.enum(['single', 'zip']).default('single'),
})

export async function POST(request: NextRequest) {
  const g = await guard()
  if (g.error) return g.error
  let body: z.infer<typeof PostBody>
  try {
    body = PostBody.parse(await request.json())
  } catch {
    return Response.json({ error: 'Send sku, image and pdfImage.' }, { status: 400, headers: NO_STORE })
  }
  const sku = normaliseSkuKey(body.sku)
  if (!sku) return Response.json({ error: `"${body.sku}" is not a SKU.` }, { status: 400, headers: NO_STORE })
  const screen = decodePhoto(body.image)
  const small = decodePhoto(body.pdfImage)
  if (!screen.ok) return Response.json({ error: screen.error }, { status: 400, headers: NO_STORE })
  if (!small.ok) return Response.json({ error: small.error }, { status: 400, headers: NO_STORE })

  const db = await createServiceClient()
  const { data: existing, error: readErr } = await db.from('catalogue_photos').select('path, pdf_path').eq('sku', sku).maybeSingle()
  if (readErr) {
    return Response.json({ error: isMissingStore(readErr) ? NOT_READY : 'Could not save the photo. Try again.' }, { status: 503, headers: NO_STORE })
  }
  const stamp = Date.now()
  const path = `${sku}/${stamp}.${screen.kind.ext}`
  const pdfPath = `${sku}/${stamp}-pdf.${small.kind.ext}`
  const up1 = await db.storage.from(CATALOGUE_PHOTO_BUCKET).upload(path, screen.bytes, { contentType: screen.kind.mime, upsert: true })
  const up2 = up1.error ? up1 : await db.storage.from(CATALOGUE_PHOTO_BUCKET).upload(pdfPath, small.bytes, { contentType: small.kind.mime, upsert: true })
  if (up1.error || up2.error) {
    await removePhotos(db, CATALOGUE_PHOTO_BUCKET, [path, pdfPath])
    const msg = (up1.error ?? up2.error)?.message ?? ''
    return Response.json({ error: /bucket not found/i.test(msg) ? NOT_READY : 'Could not save the photo. Try again.' }, { status: 503, headers: NO_STORE })
  }
  const { error: upsertErr } = await db.from('catalogue_photos').upsert(
    { sku, path, pdf_path: pdfPath, uploaded_by: g.viewer.userId, updated_at: new Date().toISOString() },
    { onConflict: 'sku' },
  )
  if (upsertErr) {
    await removePhotos(db, CATALOGUE_PHOTO_BUCKET, [path, pdfPath])
    return Response.json({ error: 'Could not save the photo. Try again.' }, { status: 503, headers: NO_STORE })
  }
  if (existing) await removePhotos(db, CATALOGUE_PHOTO_BUCKET, [existing.path, existing.pdf_path])
  const action = existing ? 'replaced' : 'uploaded'
  const { error: logErr } = await db.from('catalogue_photo_log').insert({ sku, action, via: body.via, path, actor_id: g.viewer.userId })
  if (logErr) console.error(`[catalogue-photos] log failed for ${sku}: ${logErr.message}`)
  return Response.json({ ok: true, sku, action }, { headers: NO_STORE })
}

export async function DELETE(request: NextRequest) {
  const g = await guard()
  if (g.error) return g.error
  const sku = normaliseSkuKey(request.nextUrl.searchParams.get('sku') ?? '')
  if (!sku) return Response.json({ error: 'Which SKU?' }, { status: 400, headers: NO_STORE })
  const db = await createServiceClient()
  const { data: existing, error } = await db.from('catalogue_photos').select('path, pdf_path').eq('sku', sku).maybeSingle()
  if (error) return Response.json({ error: isMissingStore(error) ? NOT_READY : 'Could not remove the photo. Try again.' }, { status: 503, headers: NO_STORE })
  if (!existing) return Response.json({ ok: true, sku, action: 'none' }, { headers: NO_STORE })
  const { error: delErr } = await db.from('catalogue_photos').delete().eq('sku', sku)
  if (delErr) return Response.json({ error: 'Could not remove the photo. Try again.' }, { status: 503, headers: NO_STORE })
  await removePhotos(db, CATALOGUE_PHOTO_BUCKET, [existing.path, existing.pdf_path])
  const { error: logErr } = await db.from('catalogue_photo_log').insert({ sku, action: 'removed', via: 'single', path: existing.path, actor_id: g.viewer.userId })
  if (logErr) console.error(`[catalogue-photos] log failed for ${sku}: ${logErr.message}`)
  return Response.json({ ok: true, sku, action: 'removed' }, { headers: NO_STORE })
}
