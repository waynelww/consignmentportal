import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { CM_PHOTO_BUCKET } from '@/lib/cm/writeoffs'
import { notSoldAt, incomingPhotoPath } from '@/lib/cm/incoming'
import { removePhotos, storePhoto } from '@/lib/photos/server'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  // The PT counting (stamped on the record). Must be signed in on this device.
  staff_id: z.string().uuid(),
  source: z.enum(['event', 'office', 'other']),
  event_id: z.string().uuid().nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  photo: z.string().min(1).max(2_200_000).nullable().optional(),
  items: z.array(z.object({ product_id: z.string().uuid(), qty: z.number().int().min(1).max(99_999) })).min(1).max(500),
})

// POST — Restock count: the PT on shift adds a delivery to CM BACK stock.
// Online only (never queued). cm_receive_incoming does it all in one transaction and is
// idempotent on client_id, so a double tap or a retry never adds twice. The answer carries
// no stock figure (blind count): only what the PT typed back (the total) and the business day.
// "From Office / an event" is a label: Office and event stock are never read or changed.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Pick where the socks came from and add the pairs that arrived.' }, { status: 400 })
  const b = parsed.data
  if (b.source === 'other' && !(b.note ?? '').trim()) return Response.json({ error: 'Write a short note for "Other".' }, { status: 400 })

  // Already recorded (a retry): answer from the database without touching the photo.
  const { data: existing } = await db.from('cm_incoming').select('id').eq('client_id', b.client_id).maybeSingle()
  let photoPath: string | null = null
  if (!existing && b.photo) {
    const stored = await storePhoto(db, CM_PHOTO_BUCKET, incomingPhotoPath(b.client_id, staff.is_test), b.photo)
    if (!stored.ok) return Response.json({ error: stored.error }, { status: stored.status })
    photoPath = stored.path
  }

  const { data, error } = await db.rpc('cm_receive_incoming', { p_kiosk: kiosk.id,
    p_client_id: b.client_id,
    p_shift_id: b.shift_id,
    p_staff_id: staff.id,
    p_source: b.source,
    p_event_id: b.source === 'event' ? b.event_id ?? null : null,
    p_note: b.note ?? null,
    p_photo_path: photoPath,
    p_items: b.items,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    // Refused (not a server fault): the photo has no record, so remove it.
    if (photoPath && mapped.status < 500) await removePhotos(db, CM_PHOTO_BUCKET, [photoPath])
    const notListed = /CM:NOT_ON_LIST:/.test(error.message)
    return Response.json({ error: notListed ? notSoldAt(kiosk.name) : mapped.error }, { status: mapped.status })
  }
  const res = data as { incoming_id: string; total_pairs: number; duplicate: boolean }
  const { data: row } = await db.from('cm_incoming').select('business_day').eq('id', res.incoming_id).maybeSingle()
  return Response.json({ ...res, business_day: (row?.business_day as string | undefined) ?? null })
}
