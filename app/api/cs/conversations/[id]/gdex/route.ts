// The GDEX return pickup card on a CS conversation (admin + ops). Nothing here books on its own:
// "book" runs only when a person presses Book pickup and confirms the dialog.
import { json, requireOrdersAdmin } from '@/lib/orders/admin'
import { shopifyConfigured } from '@/lib/orders/shopify'
import { httpAddressDeps } from '@/lib/cs/address'
import { loadConversation } from '@/lib/cs/core'
import { realDeps } from '@/lib/cs/deps'
import { redact } from '@/lib/gdex/env'
import { gdexAnswered } from '@/lib/gdex/client'
import { cardState } from '@/lib/gdex/card'
import { makeGdexReply } from '@/lib/gdex/reply'
import {
  bookPickup, cancelPickup, fetchPdf, loadGdexSettings, loadPickup, lookupBooking, markProofSeen, realGdexDeps,
  refreshStatus, savePickup, type PickupInput,
} from '@/lib/gdex/pickups'

export const preferredRegion = 'sin1'
export const maxDuration = 300

const UUID = /^[0-9a-f-]{36}$/i

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  if (!UUID.test(id)) return json({ error: 'Not found' }, 404)
  const L = await loadConversation(auth.db, id)
  if (!L) return json({ error: 'Not found' }, 404)
  const shopify = shopifyConfigured() ? httpAddressDeps(auth.db).shopifyOrder : null
  return json(await cardState(realGdexDeps(auth.db), L.conv, shopify))
}

type Op =
  | { op: 'postcode'; postcode: string }
  | { op: 'dates'; postcode: string }
  | { op: 'save'; id?: string | null; input: PickupInput }
  | { op: 'proof'; id: string; seen: boolean }
  | { op: 'book'; id: string; env: string }
  | { op: 'lookup' | 'pdf' | 'reply' | 'refresh'; id: string }
  | { op: 'cancel'; id: string; reason: string }

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireOrdersAdmin()
  if ('error' in auth) return auth.error
  const { id: convId } = await params
  if (!UUID.test(convId)) return json({ error: 'Not found' }, 404)
  const body = (await request.json().catch(() => null)) as Op | null
  if (!body?.op) return json({ error: 'Bad request' }, 400)
  const L = await loadConversation(auth.db, convId)
  if (!L) return json({ error: 'Not found' }, 404)
  const deps = realGdexDeps(auth.db)
  const actor = auth.name
  try {
    if (body.op === 'postcode' || body.op === 'dates') {
      const postcode = String(body.postcode ?? '').trim()
      if (!/^\d{5}$/.test(postcode)) return json({ ok: false, error: 'Postcode must be 5 digits' }, 422)
      const client = deps.client(null)
      if (body.op === 'postcode') {
        const r = await client.postcodeValidity(postcode)
        if (r.ok) return json({ ok: true, checked: true, valid: r.r.valid, text: r.r.text, city: r.r.city, state: r.r.state })
        // GDEX said "not served": a real answer. Anything else (404 no such path, 401, timeout, not set
        // up) never blocks: the postcode is "not checked" and Get pickup dates checks it instead.
        if (gdexAnswered(r)) return json({ ok: true, checked: true, valid: false, text: r.error })
        return json({ ok: true, checked: false, valid: null, text: `Postcode not checked (${r.error}). Get pickup dates checks it.` })
      }
      const s = await loadGdexSettings(auth.db)
      const r = await client.pickupDates(s.accountNo, postcode)
      return r.ok ? json({ ok: true, dates: r.r }) : json({ ok: false, error: r.error }, 422)
    }
    if (body.op === 'save') {
      const r = await savePickup(deps, body.input, actor, { id: body.id ?? null, conversationId: convId })
      if (r.ok && body.id && r.pickup?.cs_conversation_id !== convId) return json({ ok: false, error: 'Pickup not found for this conversation' }, 404)
      return json(r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error }, r.ok ? 200 : 422)
    }
    if (!UUID.test(String(body.id ?? ''))) return json({ ok: false, error: 'Pickup not found' }, 404)
    const p = await loadPickup(auth.db, body.id)
    if (!p || p.cs_conversation_id !== convId) return json({ ok: false, error: 'Pickup not found for this conversation' }, 404)
    let r: { ok: boolean; message?: string; error?: string; reasons?: string[] }
    switch (body.op) {
      case 'proof': r = await markProofSeen(deps, p.id, actor, body.seen !== false); break
      case 'book': r = await bookPickup(deps, p.id, actor, String(body.env ?? '')); break
      case 'lookup': r = await lookupBooking(deps, p.id, actor); break
      case 'pdf': r = await fetchPdf(deps, p.id, actor); break
      case 'refresh': r = await refreshStatus(deps, p.id, actor); break
      case 'cancel': r = await cancelPickup(deps, p.id, actor, String(body.reason ?? '')); break
      case 'reply': r = await makeGdexReply(await realDeps(auth.db), deps, convId, p.id, actor); break
      default: return json({ ok: false, error: 'Unknown action' }, 400)
    }
    return json(r.ok ? { ok: true, message: r.message, reasons: r.reasons ?? [] } : { ok: false, error: r.error }, r.ok ? 200 : 422)
  } catch (e) {
    const msg = redact((e as Error).message).slice(0, 200)
    return json({ ok: false, error: `${body.op} failed: ${msg}` }, 500)
  }
}
