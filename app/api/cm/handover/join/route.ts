import { type NextRequest } from 'next/server'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/server'
import { kioskFor } from '@/lib/cm/kiosk-db'
import { cmSession } from '@/lib/cm/session'
import { cryptoRand, isHandoverTokenShape } from '@/lib/cm/handover-token'
import { handoverClosedMessage, normalizeShortCode, pickSpotSkus, type SpotLine } from '@/lib/cm/handover-rules'
import {
  activeZoneRows, handoverSettings, isExpired, loadCurrentRound, loadHandoverById, loadHandoverByTokenHash,
  loadOpenHandoverByCode, rpcError, stateOf, type HandoverRow, type OutgoingPayload,
} from '@/lib/cm/handover-db'
import { incomingViewFor } from '@/lib/cm/handover-responses'

export const dynamic = 'force-dynamic'

const CODE_WINDOW_MIN = 10
const CODE_MAX_WRONG = 5

const Body = z.object({
  incoming_staff_id: z.string().uuid(),
  token: z.string().optional(),
  short_code: z.string().max(20).optional(),
}).refine((b) => Boolean(b.token) !== Boolean(b.short_code), 'Give the QR token or the code, not both.')

// Wrong typed codes are counted per PT, not per IP, so a shared phone can't lock others out.
async function codeLocked(db: SupabaseClient, staffId: string): Promise<boolean> {
  const since = new Date(Date.now() - CODE_WINDOW_MIN * 60_000).toISOString()
  const { count } = await db.from('rate_limit_attempts').select('id', { count: 'exact', head: true })
    .eq('email', `cm-handover:${staffId}`).eq('endpoint', 'cm-handover-code').eq('succeeded', false).gte('created_at', since)
  return (count ?? 0) >= CODE_MAX_WRONG
}

async function recordWrongCode(db: SupabaseClient, staffId: string, req: NextRequest) {
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  await db.from('rate_limit_attempts').insert({ ip, endpoint: 'cm-handover-code', email: `cm-handover:${staffId}`, succeeded: false })
}

// POST — the incoming PT takes over with the QR token or the typed code, after signing in
// with their OWN PIN. The server picks the spot-check SKUs and returns only the lines to
// count: no quantity, no expected figure.
export async function POST(req: NextRequest) {
  const db = await createServiceClient()
  const kiosk = await kioskFor(req, db)
  if (kiosk instanceof Response) return kiosk
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Scan the QR code or type the code.' }, { status: 400 })
  const body = parsed.data

  const me = await cmSession(req, db, body.incoming_staff_id)
  if (!me) return Response.json({ error: 'Sign in with your own PIN first.' }, { status: 401 })

  let h: HandoverRow | null
  if (body.token !== undefined) {
    h = isHandoverTokenShape(body.token) ? await loadHandoverByTokenHash(db, kiosk.id, body.token) : null
    if (!h) return Response.json({ error: 'This handover link is not valid. Ask the outgoing PT to show the code again.' }, { status: 404 })
  } else {
    if (await codeLocked(db, me.id)) {
      return Response.json({ error: 'Too many wrong codes. Wait 10 minutes and try again.' }, { status: 429 })
    }
    const code = normalizeShortCode(body.short_code ?? '')
    h = code ? await loadOpenHandoverByCode(db, kiosk.id, code) : null
    if (!h) {
      await recordWrongCode(db, me.id, req)
      return Response.json({ error: 'No open handover has that code. Check the code, or ask the outgoing PT to tap Hand over again.' }, { status: 404 })
    }
  }

  // Resuming: this PT already joined (a reload), so nothing changes.
  if (h.incoming_staff_id === me.id && h.round_no > 0) {
    return Response.json(await incomingViewFor(db, h))
  }

  const state = stateOf(h, await loadCurrentRound(db, h))
  const closed = handoverClosedMessage(state)
  if (closed) return Response.json({ error: closed }, { status: 409 })
  if (isExpired(h)) return Response.json({ error: handoverClosedMessage('expired') }, { status: 409 })
  if (h.is_test !== me.is_test) {
    return Response.json({ error: 'That handover is for the other mode (real or test). Sign in as a PT in the same mode.' }, { status: 409 })
  }
  if (h.incoming_staff_id) return Response.json({ error: 'Another PT is already taking over this shift.' }, { status: 409 })
  if (h.outgoing_staff_id === me.id) return Response.json({ error: 'The outgoing and incoming PT must be different people.' }, { status: 400 })

  // The spot check. The outgoing counts and the zone's expected DISPLAY are read here and
  // never sent. The picks come from the server's crypto RNG.
  const settings = await handoverSettings(db)
  const outgoingCount = new Map((h.outgoing_payload as OutgoingPayload).display.map((d) => [d.product_id, d.counted]))
  const lines: SpotLine[] = (await activeZoneRows(db, h.kiosk_id, h.is_test))
    .filter((z) => outgoingCount.has(z.product_id))
    .map((z) => ({ product_id: z.product_id, expected: z.expected, outgoing: outgoingCount.get(z.product_id) as number }))
  const picked = pickSpotSkus(lines, settings.spotSkus, cryptoRand)

  const { error } = await db.rpc('cm_handover_join', { p_kiosk: kiosk.id,
    p_handover_id: h.id, p_incoming_staff_id: me.id, p_picked: picked,
  })
  if (error) {
    const mapped = rpcError(error.message, kiosk.name)
    return Response.json({ error: mapped.error }, { status: mapped.status })
  }
  const joined = await loadHandoverById(db, kiosk.id, h.id)
  if (!joined) return Response.json({ error: 'Handover not found.' }, { status: 404 })
  return Response.json(await incomingViewFor(db, joined))
}
