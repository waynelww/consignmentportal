import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { checkCmPin, cmDevicePts, cmSession } from '@/lib/cm/session'
import { cmDbError } from '@/lib/cm/errors'
import { alreadyDoneMessage, openingRowsForConfirm } from '@/lib/cm/opening'
import { loadOpeningDraft, loadOpeningList, loadOpeningPtView, loadOpeningStatus, openingWhenLabel } from '@/lib/cm/opening-db'

export const dynamic = 'force-dynamic'

// Go-live opening count on the till. Online only: nothing here is queued on the phone.
// BLIND: no response carries XCMS's quantity, an expected figure, a difference, cost or value.
// A test PT works on the sandbox list and the test draft; the practice never sets baseline_at.

async function modeOf(req: NextRequest, db: Awaited<ReturnType<typeof createServiceClient>>) {
  const pts = await cmDevicePts(req, db)
  if (pts.length === 0) return null
  // Login refuses a mix of real and test PTs on one device.
  return { pts, test: pts.some((p) => p.is_test) }
}

// GET — the list to count and what PTs have typed so far (any PT signed in can continue it).
export async function GET(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const m = await modeOf(req, db)
  if (!m) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  try {
    return Response.json(await loadOpeningPtView(db, m.test, kiosk.id))
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'Could not load the count.' }, { status: 500 })
  }
}

const Count = z.number().int().min(0).max(999_999).nullable()
const PutBody = z.object({
  staff_id: z.string().uuid(),
  lines: z.array(z.object({ product_id: z.string().uuid(), display: Count, back: Count })).min(1).max(1000),
})

// PUT — save typed lines to the server draft. The PT saving is stamped on a line whose numbers change.
export async function PUT(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = PutBody.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Counts must be whole numbers, 0 or more.' }, { status: 400 })
  const { data, error } = await db.rpc('cm_opening_save_draft', { p_kiosk: kiosk.id, p_staff: staff.id, p_lines: parsed.data.lines })
  if (error) {
    if (/CM:BASELINE_DONE:/.test(error.message)) return alreadyDone(db, kiosk.id, staff.is_test)
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  const res = data as { saved: number; saved_at: string }
  return Response.json({ ok: true, saved: res.saved, saved_at: res.saved_at })
}

const PostBody = z.object({ staff_id: z.string().uuid(), pin: z.string().regex(/^\d{4}$/) })

// POST — confirm the opening count (PIN again). Runs once: a second confirm is refused.
// The rows come from the server draft, never from the phone, so what is confirmed is what was saved.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = PostBody.safeParse(await req.json().catch(() => null))
  const staff = await cmSession(req, db, parsed.success ? parsed.data.staff_id : null)
  if (!staff) return Response.json({ error: 'Sign in with your PIN.' }, { status: 401 })
  if (!parsed.success) return Response.json({ error: 'Enter your 4-digit PIN.' }, { status: 400 })

  const status = await loadOpeningStatus(db, kiosk.id)
  if (staff.is_test ? status.test_baseline_at : status.baseline_at) return alreadyDone(db, kiosk.id, staff.is_test)

  const pin = await checkCmPin(db, req, staff.id, parsed.data.pin)
  if (pin === 'locked') return Response.json({ error: 'Too many wrong PINs. Wait 5 minutes and try again.' }, { status: 429 })
  if (pin === 'no_pin') return Response.json({ error: 'No PIN set for you yet. Ask an admin.' }, { status: 403 })
  // 400, not 401: a wrong PIN here must not sign the PT out of the till.
  if (pin === 'wrong') return Response.json({ error: 'Wrong PIN.' }, { status: 400 })

  const [list, draft] = await Promise.all([loadOpeningList(db, staff.is_test, kiosk.id), loadOpeningDraft(db, staff.is_test, kiosk.id)])
  const { rows, missing } = openingRowsForConfirm(list.map((p) => p.product_id), draft)
  if (missing.length > 0) {
    return Response.json({
      error: `${missing.length} SKU${missing.length === 1 ? '' : 's'} still ${missing.length === 1 ? 'needs' : 'need'} both boxes filled (type 0 if there are none).`,
      missing,
    }, { status: 400 })
  }

  const { data, error } = await db.rpc(staff.is_test ? 'cm_test_confirm_opening' : 'cm_confirm_opening_by_staff', { p_kiosk: kiosk.id, p_staff: staff.id, p_rows: rows })
  if (error) {
    if (/CM:BASELINE_DONE:/.test(error.message)) return alreadyDone(db, kiosk.id, staff.is_test)
    const mapped = cmDbError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  const res = data as { skus: number; baseline_at: string }
  return Response.json({ ok: true, test: staff.is_test, skus: res.skus, confirmed_at: res.baseline_at, by_name: staff.name })
}

async function alreadyDone(db: Awaited<ReturnType<typeof createServiceClient>>, kiosk: string, test: boolean) {
  const s = await loadOpeningStatus(db, kiosk)
  const at = test ? s.test_baseline_at : s.baseline_at
  const by = (test ? s.test_by_name : s.by_name) ?? 'someone'
  return Response.json({
    error: at ? alreadyDoneMessage(by, openingWhenLabel(at)) : 'The opening count is already confirmed.',
    already_done: true,
    confirmed: at ? { at, by_name: by } : null,
  }, { status: 409 })
}
