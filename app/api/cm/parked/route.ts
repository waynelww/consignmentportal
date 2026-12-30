import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmDevicePts } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { CM_PHOTO_BUCKET, cmPhotoPath } from '@/lib/cm/writeoffs'
import { incomingPhotoPath } from '@/lib/cm/incoming'
import { deviceLabel } from '@/lib/cm/parked'
import { storePhoto } from '@/lib/photos/server'

export const dynamic = 'force-dynamic'

const Body = z.object({
  client_id: z.string().uuid(),
  kind: z.enum(['sale', 'void', 'refill', 'writeoff', 'exchange', 'end_shift', 'incoming']),
  // Exactly what the phone tried to send (a photo is moved to storage, see below).
  payload: z.record(z.string(), z.unknown()),
  summary: z.string().max(300).default(''),
  staff_id: z.string().uuid().nullable(),
  shift_id: z.string().uuid().nullable(),
  refusal_code: z.enum(['NO_OPEN_SHIFT', 'NOT_ON_SHIFT', 'MODE_MISMATCH']),
  refusal_message: z.string().max(500).default(''),
  made_at: z.number().int().positive(),
})

// POST — park a queued item the server can never accept (its shift closed or was wiped,
// or its PT / mode no longer fits). A PT never deletes a sync item: it goes to the admin
// (Central Market → Parked sync), who applies or discards it. Idempotent on client_id.
// Any PT signed in on this device may hand it over (the PT who made it may have logged out).
// The answer is only the parked id: no stock figures.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const pts = await cmDevicePts(req, db)
  if (pts.length === 0) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'This item could not be read.' }, { status: 400 })
  const b = parsed.data
  if (b.payload.client_id !== b.client_id) return Response.json({ error: 'This item could not be read.' }, { status: 400 })

  // Already parked (a resend): answer from the database without touching any photo.
  const { data: existing } = await db.from('cm_parked_items').select('id').eq('client_id', b.client_id).maybeSingle()
  if (existing) return Response.json({ id: existing.id, duplicate: true })

  // The photo (write-off, exchange, restock count) goes to the private bucket at the path the
  // record would have had, and the payload keeps that path instead of the image bytes.
  const payload: Record<string, unknown> = { ...b.payload }
  if (typeof payload.photo === 'string' && payload.photo.startsWith('data:')) {
    const test = await itemIsTest(db, b.shift_id, b.staff_id)
    const pathNoExt = b.kind === 'writeoff' ? cmPhotoPath('writeoffs', b.client_id, test)
      : b.kind === 'exchange' ? cmPhotoPath('exchanges', b.client_id, test)
      : incomingPhotoPath(b.client_id, test)
    const stored = await storePhoto(db, CM_PHOTO_BUCKET, pathNoExt, payload.photo)
    if (!stored.ok) return Response.json({ error: stored.error }, { status: stored.status >= 500 ? stored.status : 503 })
    delete payload.photo
    payload.photo_path = stored.path
  }

  const { data, error } = await db.rpc('cm_park_item', { p_kiosk: kiosk.id,
    p_client_id: b.client_id,
    p_kind: b.kind,
    p_payload: payload,
    p_summary: b.summary,
    p_staff_id: b.staff_id,
    p_original_shift_id: b.shift_id,
    p_refusal_code: b.refusal_code,
    p_refusal_message: b.refusal_message,
    p_device_label: deviceLabel(req.headers.get('user-agent'), pts.map((p) => p.name)),
    p_made_at: new Date(b.made_at).toISOString(),
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  const out = data as { id: string; duplicate: boolean }
  return Response.json({ id: out.id, duplicate: out.duplicate })
}

/** Same rule as cm_park_item: the original shift's mode, else (shift wiped) the PT's. */
async function itemIsTest(db: Awaited<ReturnType<typeof createServiceClient>>, shiftId: string | null, staffId: string | null): Promise<boolean> {
  if (shiftId) {
    const { data } = await db.from('cm_shifts').select('is_test').eq('id', shiftId).maybeSingle()
    if (data) return Boolean(data.is_test)
  }
  if (staffId) {
    const { data } = await db.from('cm_staff').select('is_test').eq('id', staffId).maybeSingle()
    if (data) return Boolean(data.is_test)
  }
  return false
}
