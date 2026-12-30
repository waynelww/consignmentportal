import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { CM_PHOTO_BUCKET, cmPhotoPath, isCmSock } from '@/lib/cm/writeoffs'
import { removePhotos, storePhoto } from '@/lib/photos/server'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  // The PT writing off (stamped on the record). Must be signed in on this device.
  staff_id: z.string().uuid(),
  product_id: z.string().uuid(),
  qty: z.number().int().min(1).max(50),
  zone: z.enum(['display', 'back']),
  reason: z.enum(['failed_patch', 'damaged', 'other']),
  note: z.string().max(500).nullable().optional(),
  photo: z.string().min(1).max(2_200_000),
  offline: z.boolean().default(false),
})

// POST — write off a damaged sock in the open shift. Not a sale: no money.
// Stock comes off the chosen zone (cm_record_writeoff, one transaction, idempotent on client_id).
// The required photo goes to the private bucket first, at a path fixed by client_id, so a retry
// overwrites its own photo. Offline replays are never refused for stock (the SQL records any shortfall).
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Pick the SKU, quantity, reason and photo.' }, { status: 400 })
  const b = parsed.data
  if (b.reason === 'other' && !(b.note ?? '').trim()) return Response.json({ error: 'Write a note for "Other".' }, { status: 400 })

  const { data: product } = await db.from('products').select('sku, name').eq('id', b.product_id).maybeSingle()
  if (!product || !isCmSock(product.name, product.sku)) {
    return Response.json({ error: `Only socks on the ${kiosk.name} list can be written off.` }, { status: 400 })
  }

  // Already recorded (a retry): answer from the database without touching the photo.
  const { data: existing } = await db.from('cm_writeoffs').select('id').eq('client_id', b.client_id).maybeSingle()
  let photoPath: string | null = null
  if (!existing) {
    const stored = await storePhoto(db, CM_PHOTO_BUCKET, cmPhotoPath('writeoffs', b.client_id, staff.is_test), b.photo)
    if (!stored.ok) return Response.json({ error: stored.error }, { status: stored.status })
    photoPath = stored.path
  }

  const { data, error } = await db.rpc('cm_record_writeoff', { p_kiosk: kiosk.id,
    p_client_id: b.client_id,
    p_shift_id: b.shift_id,
    p_staff_id: staff.id,
    p_product_id: b.product_id,
    p_qty: b.qty,
    p_zone: b.zone,
    p_reason: b.reason,
    p_note: b.note ?? null,
    p_photo_path: photoPath ?? 'existing',
    p_offline: b.offline,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    // Refused (not a server fault): the photo has no record, so remove it.
    if (photoPath && mapped.status < 500) await removePhotos(db, CM_PHOTO_BUCKET, [photoPath])
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json(data)
}
