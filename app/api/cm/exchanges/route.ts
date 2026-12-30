import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { CM_PHOTO_BUCKET, cmPhotoPath, exchangeProblem, isCmSock } from '@/lib/cm/writeoffs'
import { normalizePhone } from '@/lib/gang/phone'
import { removePhotos, storePhoto } from '@/lib/photos/server'

export const dynamic = 'force-dynamic'

const Line = z.object({ product_id: z.string().uuid(), qty: z.number().int().min(1).max(50) })

const Body = z.object({
  client_id: z.string().uuid(),
  shift_id: z.string().uuid(),
  staff_id: z.string().uuid(),
  customer_name: z.string().trim().min(1).max(80),
  customer_phone: z.string().max(40).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  returned: z.array(Line).min(1).max(20),
  given: z.array(Line.extend({ zone: z.enum(['display', 'back']) })).min(1).max(20),
  photo: z.string().min(1).max(2_200_000),
  offline: z.boolean().default(false),
})

// POST — an online customer swaps socks at Central Market (arranged by CS beforehand).
// No money, no Shopify lookup, no order number. Given pairs come off the chosen zone;
// returned pairs are recorded only and never go back into stock. Pairs given = pairs returned.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Check the pairs, the customer name and the photo.' }, { status: 400 })
  const b = parsed.data

  const problem = exchangeProblem(b.returned, b.given)
  if (problem) return Response.json({ error: problem }, { status: 400 })

  const ids = [...new Set([...b.returned, ...b.given].map((l) => l.product_id))]
  const { data: products } = await db.from('products').select('id, sku, name').in('id', ids)
  const byId = new Map((products ?? []).map((p) => [p.id as string, p]))
  if (ids.some((id) => { const p = byId.get(id); return !p || !isCmSock(p.name, p.sku) })) {
    return Response.json({ error: 'Only sock products can be exchanged (no patches or add-ons).' }, { status: 400 })
  }

  let phone: string | null = null
  if (b.customer_phone && b.customer_phone.trim()) {
    phone = normalizePhone(b.customer_phone)
    if (!phone) return Response.json({ error: 'That phone number does not look right. Fix it or leave it empty.' }, { status: 400 })
  }

  const { data: existing } = await db.from('cm_exchanges').select('id').eq('client_id', b.client_id).maybeSingle()
  let photoPath: string | null = null
  if (!existing) {
    const stored = await storePhoto(db, CM_PHOTO_BUCKET, cmPhotoPath('exchanges', b.client_id, staff.is_test), b.photo)
    if (!stored.ok) return Response.json({ error: stored.error }, { status: stored.status })
    photoPath = stored.path
  }

  const { data, error } = await db.rpc('cm_record_exchange', { p_kiosk: kiosk.id,
    p_client_id: b.client_id,
    p_shift_id: b.shift_id,
    p_staff_id: staff.id,
    p_customer_name: b.customer_name,
    p_customer_phone: phone,
    p_note: b.note ?? null,
    p_photo_path: photoPath ?? 'existing',
    p_returned: b.returned,
    p_given: b.given,
    p_offline: b.offline,
  })
  if (error) {
    const mapped = cmDbError(error.message, kiosk.name)
    if (photoPath && mapped.status < 500) await removePhotos(db, CM_PHOTO_BUCKET, [photoPath])
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  return Response.json(data)
}
