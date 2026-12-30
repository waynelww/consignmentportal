import { type NextRequest } from 'next/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { tillPath } from '@/lib/cm/kiosks'
import { cmSession } from '@/lib/cm/session'
import { breakdownSen, rmToSen } from '@/lib/cm/handover-rules'
import { handoverSettings, rpcError } from '@/lib/cm/handover-db'
import { hashHandoverToken, newHandoverToken, newShortCode } from '@/lib/cm/handover-token'

export const dynamic = 'force-dynamic'

const DenomCount = z.number().int().min(0).max(100000)
const Breakdown = z.object({
  '100': DenomCount, '50': DenomCount, '20': DenomCount, '10': DenomCount, '5': DenomCount, '1': DenomCount,
  '0.5': DenomCount, '0.2': DenomCount, '0.1': DenomCount, '0.05': DenomCount,
}).strict()

const Body = z.object({
  shift_id: z.string().uuid(),
  // The owner of the open shift, signed in on this device. Only they can hand over.
  outgoing_staff_id: z.string().uuid(),
  display: z.array(z.object({ product_id: z.string().uuid(), counted: z.number().int().min(0).max(100000) })),
  cash_counted: z.number().min(0).max(1000000),
  cash_breakdown: Breakdown,
  card_terminal_total: z.number().min(0).max(1000000),
  keep_helper: z.boolean().default(false),
})

// POST — "Hand over". Stores the outgoing count as a PENDING handover (nothing closes) and
// returns the QR path and short code. The token is shown to the outgoing PT only; the
// database keeps its hash. Sales on the shift pause until it completes, is cancelled or expires.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Count every SKU and enter cash and card totals.' }, { status: 400 })
  const body = parsed.data

  const outgoing = await cmSession(req, db, body.outgoing_staff_id)
  if (!outgoing) return Response.json({ error: 'Sign in with your PIN first.' }, { status: 401 })

  if (rmToSen(body.cash_counted) !== breakdownSen(body.cash_breakdown)) {
    return Response.json({ error: 'The cash count by note and coin does not add up to the cash total. Count the drawer again.' }, { status: 400 })
  }

  const settings = await handoverSettings(db)
  const token = newHandoverToken()
  const tokenHash = hashHandoverToken(token)
  const payload = {
    display: body.display,
    cash_counted: body.cash_counted,
    cash_breakdown: body.cash_breakdown,
    card_terminal_total: body.card_terminal_total,
    keep_helper: body.keep_helper,
  }

  // The short code must be unique among open handovers. A collision rolls the call back: retry.
  for (let attempt = 0; attempt < 5; attempt++) {
    const shortCode = newShortCode()
    const { data, error } = await db.rpc('cm_handover_start', { p_kiosk: kiosk.id,
      p_token_hash: tokenHash,
      p_short_code: shortCode,
      p_shift_id: body.shift_id,
      p_outgoing_staff_id: outgoing.id,
      p_payload: payload,
      p_ttl_minutes: settings.tokenMinutes,
    })
    if (!error && data) {
      const d = data as { handover_id: string; expires_at: string; is_test: boolean }
      return Response.json({
        handover_id: d.handover_id,
        short_code: shortCode,
        expires_at: d.expires_at,
        is_test: d.is_test,
        token_path: `${tillPath(kiosk.code)}/handover/${token}`,
      })
    }
    if (error && error.code !== '23505') {
      const mapped = rpcError(error.message, kiosk.name)
      return Response.json({ error: mapped.error }, { status: mapped.status })
    }
  }
  return Response.json({ error: 'Could not create a handover code. Try Hand over again.' }, { status: 500 })
}
