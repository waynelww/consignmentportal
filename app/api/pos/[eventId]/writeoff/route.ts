import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { posSession } from '@/lib/pos/session'
import { posDbError } from '@/lib/pos/server'
import { isAddon, isExcludedFromPos, isPatchSku } from '@/lib/pos/catalog'
import { POS_PHOTO_BUCKET, posWriteoffPhotoPath } from '@/lib/pos/writeoffs'
import { removePhotos, storePhoto } from '@/lib/photos/server'

const Body = z.object({
  client_id: z.string().uuid(),
  product_id: z.string().uuid(),
  qty: z.number().int().min(1).max(50),
  reason: z.enum(['failed_patch', 'damaged', 'other']),
  note: z.string().max(500).nullable().optional(),
  photo: z.string().min(1).max(2_200_000),
})

// POST — the signed-in part-timer writes off a damaged sock from THIS event's stock.
// Not a sale: no money, no bonus, no totals. Needs a connection (no offline queue at events).
// pos_record_writeoff does record + stock out + ledger in one transaction, idempotent on client_id.
export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const db = await createServiceClient()
  const s = await posSession(request, db, eventId)
  if (!s) return Response.json({ error: 'Signed out — sign in again' }, { status: 401 })

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Pick the sock, quantity, reason and photo' }, { status: 400 })
  const b = parsed.data
  if (b.reason === 'other' && !(b.note ?? '').trim()) return Response.json({ error: 'Write a note for "Other"' }, { status: 400 })

  // Socks only: never patches (no event stock) or add-ons, never Special Patches Series.
  const { data: product } = await db.from('products').select('sku, name').eq('id', b.product_id).maybeSingle()
  if (!product || isPatchSku(product.sku) || isAddon(product.name) || isExcludedFromPos(product.name)) {
    return Response.json({ error: 'Only socks in this event\'s stock can be written off' }, { status: 400 })
  }

  const { data: existing } = await db.from('pos_writeoffs').select('id').eq('client_id', b.client_id).maybeSingle()
  let photoPath: string | null = null
  if (!existing) {
    const stored = await storePhoto(db, POS_PHOTO_BUCKET, posWriteoffPhotoPath(eventId, b.client_id), b.photo)
    if (!stored.ok) return Response.json({ error: stored.error }, { status: stored.status })
    photoPath = stored.path
  }

  const { data, error } = await db.rpc('pos_record_writeoff', {
    p_event_id: eventId,
    p_staff_id: s.staff.id,
    p_client_id: b.client_id,
    p_product_id: b.product_id,
    p_qty: b.qty,
    p_reason: b.reason,
    p_note: b.note ?? null,
    p_photo_path: photoPath ?? 'existing',
  })
  if (error) {
    const e = posDbError(error.message)
    if (photoPath && e.status < 500) await removePhotos(db, POS_PHOTO_BUCKET, [photoPath])
    return Response.json({ error: e.error }, { status: e.status })
  }
  return Response.json(data)
}
