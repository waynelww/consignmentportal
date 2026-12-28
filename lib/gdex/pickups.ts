// GDEX return pickups (CS AI step 2). A PERSON books every pickup: no code path here books on its
// own (the AI may suggest the card, never book). The customer's address and phone stay on the
// server and go only to GDEX: never into logs, events, call logs or errors shown in the browser.
//
//   savePickup      prepare / edit the pickup (status draft)
//   markProofSeen   change_design via GDEX = RM5.30 transfer: "Payment proof seen" (who / when)
//   bookPickup      CreateRCShipment, once. A timeout or unclear answer → booking_unclear_at set and
//                   Book stays blocked until lookupBooking asks GDEX, so we never book twice
//   fetchPdf        GetConsignmentNotePDF → private bucket gdex-cn
//   refreshStatus   GetShipmentStatusDetail → our status; delivered (to our office) → in-app alert
//   cancelPickup    CancelConsignment (+ CancelPickup) while booked (Pending); a reason is required
//   runGdexSync     the order-tracker slice: open pickups only, max 20 per run
import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyTeamInApp } from '@/lib/notify'
import { myState } from '@/lib/cs/address'
import { GdexClient, alreadyCancelled, gdexAnswered, isUnclear, type CreateRcBody, type GdexResult } from './client'
import { gdexConfig, type GdexEnv } from './env'

export const GDEX_BUCKET = 'gdex-cn'
export const PICKUP_STATUSES = ['draft', 'booked', 'picked_up', 'in_transit', 'delivered', 'cancelled', 'failed'] as const
export type PickupStatus = (typeof PICKUP_STATUSES)[number]
export const OPEN_STATUSES: PickupStatus[] = ['booked', 'picked_up', 'in_transit']
export type PickupReason = 'change_design' | 'return_refund' | 'other'
export type PaymentRule = 'free' | 'rm5_30_paid'
export type PickupChannel = 'web' | 'shopee' | 'tiktok' | 'other'

export const REASON_LABELS: Record<PickupReason, string> = {
  change_design: 'Change design',
  return_refund: 'Return / refund',
  other: 'Other',
}
export const PAYMENT_LABELS: Record<PaymentRule, string> = {
  free: 'Free (return within 7 days of delivery)',
  rm5_30_paid: 'RM5.30 paid by bank transfer (proof first)',
}
export const STATUS_LABELS: Record<PickupStatus, string> = {
  draft: 'Not booked yet',
  booked: 'Booked (Pending)',
  picked_up: 'Picked up',
  in_transit: 'On the way to us',
  delivered: 'Arrived at our office',
  cancelled: 'Cancelled',
  failed: 'Not booked',
}

export interface GdexPickup {
  id: string
  cs_conversation_id: string | null
  order_no: string
  channel: PickupChannel
  reason: PickupReason
  payment_rule: PaymentRule
  payment_proof_seen_by: string | null
  payment_proof_seen_at: string | null
  sender_name: string
  sender_mobile: string
  sender_email: string | null
  sender_address1: string
  sender_address2: string | null
  sender_address3: string | null
  sender_postcode: string
  sender_city: string
  sender_state: string
  weight_kg: number
  pickup_date: string | null
  consignment_no: string | null
  pickup_reference_no: string | null
  status: PickupStatus
  last_status_text: string | null
  last_checked_at: string | null
  env: GdexEnv
  booking_unclear_at: string | null
  booked_by: string | null
  booked_at: string | null
  cn_pdf_path: string | null
  cn_pdf_fetched_at: string | null
  delivered_at: string | null
  arrival_alerted_at: string | null
  created_by: string
  cancelled_by: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  created_at: string
  updated_at: string
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────

export const GDEX_SETTING_KEYS = {
  accountNo: 'gdex_account_no',
  weightKg: 'gdex_default_weight_kg',
  transport: 'gdex_transport',
  enabled: 'gdex_pickups_enabled',
} as const
export interface GdexSettings { accountNo: string; weightKg: number; transport: string; enabled: boolean }

export function gdexSettingsFromRows(rows: { key: string; value: string | null }[]): GdexSettings {
  const m = new Map(rows.map((r) => [r.key, (r.value ?? '').trim()]))
  const w = Number(m.get(GDEX_SETTING_KEYS.weightKg))
  return {
    accountNo: m.get(GDEX_SETTING_KEYS.accountNo) || '1323719',
    weightKg: Number.isFinite(w) && w > 0 && w <= 30 ? w : 0.3,
    transport: m.get(GDEX_SETTING_KEYS.transport) || 'Motorbike',
    enabled: m.get(GDEX_SETTING_KEYS.enabled) !== 'false',
  }
}
export async function loadGdexSettings(db: SupabaseClient): Promise<GdexSettings> {
  const { data } = await db.from('settings').select('key, value').in('key', Object.values(GDEX_SETTING_KEYS))
  return gdexSettingsFromRows((data ?? []) as { key: string; value: string | null }[])
}

// ── Pure helpers ─────────────────────────────────────────────────────────────────────────

const cut = (s: string | null | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

/** Malaysian mobile as GDEX expects it: digits, leading 0 (60123456789 / +60 12-345 6789 → 0123456789). */
export function normalizeMobile(raw: string | null | undefined): string {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('60')) d = d.slice(1)
  if (d && !d.startsWith('0')) d = `0${d}`
  return d
}

/** The order id we send GDEX (max 30 chars; "#28148" → "28148"). Also the key for the timeout lookup. */
export const gdexOrderId = (orderNo: string) => cut(orderNo.replace(/^#/, ''), 30)

/** note1 (max 50 chars): why the parcel comes back. */
export function gdexNote1(p: Pick<GdexPickup, 'reason' | 'order_no'>): string {
  return cut(`Return ${REASON_LABELS[p.reason]} order ${p.order_no}`, 50)
}

export interface PickupInput {
  order_no: string
  channel: PickupChannel
  reason: PickupReason
  payment_rule: PaymentRule
  sender_name: string
  sender_mobile: string
  sender_email: string | null
  sender_address1: string
  sender_address2: string | null
  sender_address3: string | null
  sender_postcode: string
  sender_city: string
  sender_state: string
  weight_kg: number
  pickup_date: string | null
}

/** Plain-words problems with a pickup's details (empty = fine). Never echoes the address itself. */
export function pickupProblems(i: Partial<PickupInput>): string[] {
  const out: string[] = []
  if (!cut(i.order_no, 40)) out.push('Order number is missing')
  if (!i.reason || !(i.reason in REASON_LABELS)) out.push('Choose a reason')
  if (!i.payment_rule || !(i.payment_rule in PAYMENT_LABELS)) out.push('Choose a payment rule')
  if (!cut(i.sender_name, 100)) out.push('Customer name is missing')
  const mobile = normalizeMobile(i.sender_mobile)
  if (!/^01\d{7,9}$/.test(mobile)) out.push('Mobile number must be a Malaysian mobile (01…)')
  if (i.sender_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.sender_email.trim())) out.push('Email looks wrong')
  if (!cut(i.sender_address1, 150) || cut(i.sender_address1, 150).length < 5) out.push('Address line 1 is missing')
  if (!/^\d{5}$/.test((i.sender_postcode ?? '').trim())) out.push('Postcode must be 5 digits')
  if (!cut(i.sender_city, 80)) out.push('City is missing')
  if (!cut(i.sender_state, 80) || !myState(i.sender_state ?? '')) out.push('State must be a Malaysian state')
  const w = Number(i.weight_kg)
  if (!Number.isFinite(w) || w <= 0 || w > 30) out.push('Weight must be between 0.01 and 30 kg')
  if (i.pickup_date && !/^\d{4}-\d{2}-\d{2}$/.test(i.pickup_date)) out.push('Pickup date is not a date')
  return out
}

/** The CreateRCShipment body. Receiver = our GDEX-registered address (GDEX fills it from the account). */
export function buildRcBody(p: GdexPickup, s: Pick<GdexSettings, 'transport'>): CreateRcBody {
  const state = myState(p.sender_state)?.name ?? cut(p.sender_state, 50)
  return {
    shipmentType: 'Parcel',
    totalPiece: 1,
    shipmentContent: 'Socks',
    shipmentWeight: Math.round(Number(p.weight_kg) * 100) / 100 || 0.3,
    isDangerousGoods: false,
    IsInsurance: false,
    senderName: cut(p.sender_name, 50),
    senderMobile: normalizeMobile(p.sender_mobile),
    senderEmail: cut(p.sender_email, 100),
    senderAddress1: cut(p.sender_address1, 100),
    senderAddress2: cut(p.sender_address2, 100),
    senderAddress3: cut(p.sender_address3, 100),
    senderPostcode: p.sender_postcode.trim(),
    senderCity: cut(p.sender_city, 50),
    senderState: state,
    senderCountry: 'Malaysia',
    orderID: gdexOrderId(p.order_no),
    note1: gdexNote1(p),
    havePickup: true,
    pickupDate: p.pickup_date ?? '',
    parcelReadyTime: '09:00:00',
    officeCloseTime: '17:00:00',
    transportationId: cut(s.transport, 30) || 'Motorbike',
    isTrolley: false,
    remarks: cut(`XCMS return pickup ${p.order_no}`, 100),
    consignmentPrintingSize: 'A5',
  }
}

/**
 * GDEX's status words → ours (null = keep ours). GDEX's exact status list isn't in the docs we
 * have, so this reads the words: delivered / cancelled / picked up / in transit / pending.
 */
export function mapGdexStatus(enumStatus: string | null, text: string | null): PickupStatus | null {
  const t = `${enumStatus ?? ''} ${text ?? ''}`.toLowerCase()
  if (!t.trim()) return null
  if (/cancel|void/.test(t)) return 'cancelled'
  if (/\bdelivered\b|successfully delivered|pod\b/.test(t) && !/undeliver|not delivered|fail|out for delivery/.test(t)) return 'delivered'
  if (/in.?transit|out for delivery|outbound|inbound|arriv|depart|hub|sorting|transfer|on the way|forward/.test(t)) return 'in_transit'
  if (/picked.?up|pick.?up (done|success)|collected|received from shipper|pickup completed/.test(t)) return 'picked_up'
  if (/pending|created|booked|open|new|awaiting/.test(t)) return 'booked'
  return null
}
const RANK: Record<PickupStatus, number> = { draft: 0, failed: 0, booked: 1, picked_up: 2, in_transit: 3, delivered: 4, cancelled: 5 }

/** Suggested payment rule: change_design = RM5.30 (proof first); return within 7 days of delivery = free. */
export function suggestPaymentRule(reason: PickupReason, deliveredAt: string | null, now: Date): { rule: PaymentRule; note: string | null } {
  if (reason === 'change_design') return { rule: 'rm5_30_paid', note: 'Change design by GDEX pickup: RM5.30 bank transfer, proof first.' }
  if (reason === 'return_refund') {
    if (!deliveredAt) return { rule: 'free', note: 'Delivery date not known: check it is within 7 days of delivery.' }
    const days = Math.floor((now.getTime() - Date.parse(deliveredAt)) / 86_400_000)
    return days <= 7
      ? { rule: 'free', note: `Delivered ${days} day${days === 1 ? '' : 's'} ago: free return pickup.` }
      : { rule: 'free', note: `Delivered ${days} days ago: OUTSIDE the 7-day window. Check before booking.` }
  }
  return { rule: 'free', note: null }
}

const todayMyt = (now: Date) => new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10)

// ── Deps + logging ───────────────────────────────────────────────────────────────────────

export interface GdexDeps {
  db: SupabaseClient
  now: Date
  /** A client whose calls are logged to gdex_calls against this pickup. */
  client: (pickupId: string | null) => GdexClient
}

/** The real client: env from Vercel, each call logged to gdex_calls (no secrets, no address). */
export function realGdexDeps(db: SupabaseClient, now = new Date()): GdexDeps {
  const config = gdexConfig()
  return {
    db,
    now,
    client: (pickupId) => new GdexClient({
      config,
      onCall: async (l) => {
        await db.from('gdex_calls').insert({
          env: l.env, operation: l.operation, ok: l.ok, http_status: l.httpStatus, error_text: l.error,
          consignment_no: l.consignmentNo, pickup_id: pickupId, ms: l.ms,
        })
      },
    }),
  }
}

export async function addEvent(db: SupabaseClient, pickupId: string, kind: 'created' | 'booked' | 'pdf_fetched' | 'status' | 'cancelled' | 'error', detail: string, by: string) {
  await db.from('gdex_pickup_events').insert({ pickup_id: pickupId, kind, detail: detail.slice(0, 500), by })
}

export async function loadPickup(db: SupabaseClient, id: string): Promise<GdexPickup | null> {
  const { data } = await db.from('gdex_pickups').select('*').eq('id', id).maybeSingle()
  return (data as GdexPickup | null) ?? null
}

async function patchPickup(db: SupabaseClient, id: string, patch: Partial<GdexPickup>, guard?: (q: any) => any): Promise<GdexPickup | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  let q = db.from('gdex_pickups').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
  if (guard) q = guard(q)
  const { data, error } = await q.select('*')
  if (error) throw new Error(`pickup not saved: ${error.message}`)
  return (data?.[0] as GdexPickup | undefined) ?? null
}

export type PickupResult = { ok: true; message: string; pickup: GdexPickup | null } | { ok: false; error: string; pickup?: GdexPickup | null }
const no = (error: string, pickup?: GdexPickup | null): PickupResult => ({ ok: false, error, pickup })

// ── Prepare ──────────────────────────────────────────────────────────────────────────────

export async function savePickup(deps: GdexDeps, input: PickupInput, actor: string, opts: { id?: string | null; conversationId?: string | null } = {}): Promise<PickupResult> {
  const s = await loadGdexSettings(deps.db)
  if (!s.enabled) return no('GDEX pickups are switched off (setting gdex_pickups_enabled)')
  const env = deps.client(null).env
  if (!env) return no(deps.client(null).config.missing.length ? `GDEX is not set up: missing ${deps.client(null).config.missing.join(', ')}` : 'GDEX is not set up')
  const problems = pickupProblems(input)
  if (problems.length) return no(problems.join('. '))
  const row = {
    order_no: cut(input.order_no, 40), channel: input.channel, reason: input.reason, payment_rule: input.payment_rule,
    sender_name: cut(input.sender_name, 100), sender_mobile: normalizeMobile(input.sender_mobile),
    sender_email: cut(input.sender_email, 120) || null,
    sender_address1: cut(input.sender_address1, 150), sender_address2: cut(input.sender_address2, 150) || null,
    sender_address3: cut(input.sender_address3, 150) || null, sender_postcode: input.sender_postcode.trim(),
    sender_city: cut(input.sender_city, 80), sender_state: myState(input.sender_state)?.name ?? cut(input.sender_state, 80),
    weight_kg: Math.round(Number(input.weight_kg) * 100) / 100, pickup_date: input.pickup_date || null,
  }
  if (opts.id) {
    const cur = await loadPickup(deps.db, opts.id)
    if (!cur) return no('Pickup not found')
    if (!['draft', 'failed'].includes(cur.status) || cur.consignment_no) return no('This pickup is already booked: cancel it to change the details')
    if (cur.booking_unclear_at) return no('The last booking was unclear: press "Look up booking" first')
    // A change of payment rule drops an old proof tick (proof is for RM5.30 only).
    const patch: Partial<GdexPickup> = { ...row, env }
    if (row.payment_rule !== 'rm5_30_paid') Object.assign(patch, { payment_proof_seen_by: null, payment_proof_seen_at: null })
    const saved = await patchPickup(deps.db, cur.id, patch, (q) => q.in('status', ['draft', 'failed']).is('consignment_no', null))
    if (!saved) return no('Pickup not saved (it changed meanwhile): reload')
    return { ok: true, message: 'Pickup details saved', pickup: saved }
  }
  const { data, error } = await deps.db.from('gdex_pickups').insert({
    ...row, cs_conversation_id: opts.conversationId ?? null, env, status: 'draft', created_by: actor,
  }).select('*')
  if (error || !data?.length) return no(`Pickup not saved: ${error?.message ?? 'no row'}`)
  const p = data[0] as GdexPickup
  await addEvent(deps.db, p.id, 'created', `Prepared (${env}) for ${p.order_no}: ${REASON_LABELS[p.reason]}, ${p.payment_rule === 'free' ? 'free' : 'RM5.30 paid'}`, actor)
  return { ok: true, message: 'Pickup prepared: check the details, then Book pickup', pickup: p }
}

export async function markProofSeen(deps: GdexDeps, id: string, actor: string, seen = true): Promise<PickupResult> {
  const p = await loadPickup(deps.db, id)
  if (!p) return no('Pickup not found')
  if (p.payment_rule !== 'rm5_30_paid') return no('Payment proof is only for the RM5.30 rule')
  if (p.consignment_no) return no('Already booked')
  const saved = await patchPickup(deps.db, id, seen
    ? { payment_proof_seen_by: actor, payment_proof_seen_at: deps.now.toISOString() }
    : { payment_proof_seen_by: null, payment_proof_seen_at: null }, (q) => q.is('consignment_no', null))
  if (!saved) return no('Not saved: reload')
  await addEvent(deps.db, id, 'status', seen ? 'Payment proof (RM5.30) seen' : 'Payment proof tick removed', actor)
  return { ok: true, message: seen ? 'Payment proof recorded' : 'Payment proof tick removed', pickup: saved }
}

// ── Book (never twice) ───────────────────────────────────────────────────────────────────

/** Why Book is not allowed right now (null = allowed). */
export function bookBlocker(p: GdexPickup, env: GdexEnv | null, now: Date): string | null {
  if (!env) return 'GDEX is not set up'
  if (p.env !== env) return `This pickup was prepared in ${p.env.toUpperCase()} but GDEX is now ${env.toUpperCase()}: save the details again`
  if (p.consignment_no || OPEN_STATUSES.includes(p.status) || p.status === 'delivered') return 'Already booked'
  if (p.status === 'cancelled') return 'This pickup was cancelled: prepare a new one'
  if (p.booking_unclear_at) return 'The last booking attempt was unclear: press "Look up booking" before trying again'
  if (p.payment_rule === 'rm5_30_paid' && !(p.payment_proof_seen_by && p.payment_proof_seen_at)) return 'Tick "Payment proof seen" (RM5.30) before booking'
  if (!p.pickup_date) return 'Choose a pickup date'
  if (p.pickup_date < todayMyt(now)) return 'The pickup date has passed: choose another'
  const problems = pickupProblems(p)
  if (problems.length) return problems.join('. ')
  return null
}

export async function bookPickup(deps: GdexDeps, id: string, actor: string, confirmEnv: string): Promise<PickupResult> {
  const s = await loadGdexSettings(deps.db)
  if (!s.enabled) return no('GDEX pickups are switched off (setting gdex_pickups_enabled)')
  const client = deps.client(id)
  const p = await loadPickup(deps.db, id)
  if (!p) return no('Pickup not found')
  if (confirmEnv !== client.env) return no(`The confirm dialog said ${String(confirmEnv).toUpperCase()} but GDEX is ${String(client.env).toUpperCase()}: open it again`, p)
  const blocker = bookBlocker(p, client.env, deps.now)
  if (blocker) return no(blocker, p)
  const { data: other } = await deps.db.from('gdex_pickups').select('id, consignment_no').eq('env', p.env).eq('order_no', p.order_no).in('status', OPEN_STATUSES).neq('id', id).limit(1)
  if (other?.length) return no(`Order ${p.order_no} already has a booked pickup (${other[0].consignment_no}): cancel that one first`, p)

  // Lock: booking_unclear_at is set BEFORE calling GDEX and cleared only on a clear answer. Two
  // clicks can't both pass, and a crash mid-call leaves it set (→ look up before another try).
  const locked = await patchPickup(deps.db, id, { booking_unclear_at: deps.now.toISOString() },
    (q) => q.is('booking_unclear_at', null).is('consignment_no', null).in('status', ['draft', 'failed']))
  if (!locked) return no('Someone is already booking this pickup: reload', p)

  const res = await client.createRcShipment(buildRcBody(locked, s))
  if (res.ok) {
    const booked = await patchPickup(deps.db, id, {
      status: 'booked', consignment_no: res.r.ConsignmentNumber, pickup_reference_no: res.r.pickupReferenceNo,
      pickup_date: res.r.pickupDate && /^\d{4}-\d{2}-\d{2}$/.test(res.r.pickupDate) ? res.r.pickupDate : locked.pickup_date,
      booked_by: actor, booked_at: deps.now.toISOString(), booking_unclear_at: null,
      last_status_text: 'Booked: waiting for the GDEX rider', last_checked_at: deps.now.toISOString(),
    })
    await addEvent(deps.db, id, 'booked', `Booked (${p.env}): CN ${res.r.ConsignmentNumber}${res.r.pickupReferenceNo ? `, pickup ref ${res.r.pickupReferenceNo}` : ''}, pickup date ${booked?.pickup_date ?? locked.pickup_date}`, actor)
    const pdf = await fetchPdf(deps, id, actor)
    const after = (await loadPickup(deps.db, id)) ?? booked
    return { ok: true, message: `Booked: CN ${res.r.ConsignmentNumber}${pdf.ok ? '' : ` (consignment note not fetched yet: ${pdf.error})`}`, pickup: after }
  }
  if (isUnclear(res)) {
    const kept = await patchPickup(deps.db, id, { status: 'failed', last_status_text: `Booking unclear: ${res.error}. Look up booking before trying again.` })
    await addEvent(deps.db, id, 'error', `CreateRCShipment unclear (${res.kind}): ${res.error}. Book blocked until "Look up booking".`, actor)
    return no(`GDEX did not give a clear answer (${res.error}). The pickup MAY be booked: press "Look up booking" before trying again.`, kept)
  }
  // A clear refusal: nothing was booked.
  const failed = await patchPickup(deps.db, id, { status: 'failed', booking_unclear_at: null, last_status_text: `GDEX refused: ${res.error}` })
  await addEvent(deps.db, id, 'error', `CreateRCShipment refused: ${res.error}`, actor)
  return no(`GDEX refused the booking: ${res.error}`, failed)
}

/**
 * After an unclear booking: ask GDEX (GetShipmentStatusDetail with our order id) whether the
 * pickup exists. Found → booked with that CN. GDEX answers "fail" → no shipment → Book allowed again.
 */
export async function lookupBooking(deps: GdexDeps, id: string, actor: string): Promise<PickupResult> {
  const p = await loadPickup(deps.db, id)
  if (!p) return no('Pickup not found')
  if (!p.booking_unclear_at) return no('Nothing to look up: the last booking had a clear answer', p)
  const orderId = gdexOrderId(p.order_no)
  const res = await deps.client(id).statusDetail(orderId)
  if (res.ok && res.r.consignmentNumber) {
    const cn = res.r.consignmentNumber
    const booked = await patchPickup(deps.db, id, {
      status: mapGdexStatus(res.r.latestEnumStatus, res.r.latestConsignmentNoteStatus) === 'cancelled' ? 'failed' : 'booked',
      consignment_no: cn, booking_unclear_at: null, booked_by: actor, booked_at: deps.now.toISOString(),
      last_status_text: res.r.latestConsignmentNoteStatus ?? 'Booked (found by look-up)', last_checked_at: deps.now.toISOString(),
    })
    await addEvent(deps.db, id, 'booked', `Look-up found the booking: CN ${cn}`, actor)
    if (booked?.status === 'booked') await fetchPdf(deps, id, actor)
    return { ok: true, message: `GDEX has this booking: CN ${cn}`, pickup: (await loadPickup(deps.db, id)) ?? booked }
  }
  if (res.ok) {
    await addEvent(deps.db, id, 'error', `Look-up: GDEX has a shipment for order ${orderId} but gave no CN. Book stays blocked.`, actor)
    return no(`GDEX has a shipment for order ${orderId} but gave no consignment number: check myGDEX before booking again`, p)
  }
  // Only GDEX's own "no such shipment" frees the Book button; an APIM 404/401 is not an answer.
  if (res.kind === 'fail' && gdexAnswered(res)) {
    const freed = await patchPickup(deps.db, id, { booking_unclear_at: null, status: 'draft', last_status_text: `Look-up: GDEX has no shipment for order ${orderId}` })
    await addEvent(deps.db, id, 'status', `Look-up: GDEX has no shipment for order ${orderId} (${res.error}). Book allowed again.`, actor)
    return { ok: true, message: `GDEX has no shipment for order ${orderId}: you can book again`, pickup: freed }
  }
  await addEvent(deps.db, id, 'error', `Look-up failed (${res.kind}): ${res.error}. Book stays blocked.`, actor)
  return no(`Look-up did not work (${res.error}): try again in a minute`, p)
}

// ── Consignment note PDF ─────────────────────────────────────────────────────────────────

export const pdfPath = (p: Pick<GdexPickup, 'env' | 'consignment_no'>) => `${p.env}/${String(p.consignment_no).replace(/[^\w-]/g, '_')}.pdf`
export const pdfFileName = (cn: string) => `GDEX-consignment-note-${cn.replace(/[^\w-]/g, '_')}.pdf`

export async function fetchPdf(deps: GdexDeps, id: string, actor: string): Promise<PickupResult> {
  const p = await loadPickup(deps.db, id)
  if (!p) return no('Pickup not found')
  if (!p.consignment_no) return no('Not booked yet', p)
  if (p.status === 'cancelled') return no('This pickup was cancelled', p)
  const s = await loadGdexSettings(deps.db)
  const res = await deps.client(id).consignmentNotePdf(p.consignment_no, s.accountNo, 'A5')
  if (!res.ok) {
    await addEvent(deps.db, id, 'error', `Consignment note not fetched: ${res.error}`, actor)
    return no(`Consignment note not fetched: ${res.error}`, p)
  }
  const path = pdfPath(p)
  const up = await deps.db.storage.from(GDEX_BUCKET).upload(path, res.r, { contentType: 'application/pdf', upsert: true })
  if (up.error) {
    await addEvent(deps.db, id, 'error', `Consignment note not stored: ${up.error.message.slice(0, 120)}`, actor)
    return no(`Consignment note not stored: ${up.error.message}`, p)
  }
  const saved = await patchPickup(deps.db, id, { cn_pdf_path: path, cn_pdf_fetched_at: deps.now.toISOString() })
  await addEvent(deps.db, id, 'pdf_fetched', `Consignment note PDF stored (${Math.round(res.r.length / 1024)} KB)`, actor)
  return { ok: true, message: 'Consignment note ready', pickup: saved }
}

/** A 5-minute signed URL for the PDF (admins only: the route checks access). */
export async function pdfSignedUrl(db: SupabaseClient, p: GdexPickup): Promise<string | null> {
  if (!p.cn_pdf_path) return null
  const { data } = await db.storage.from(GDEX_BUCKET).createSignedUrl(p.cn_pdf_path, 300)
  return data?.signedUrl ?? null
}

export async function pdfBytes(db: SupabaseClient, p: GdexPickup): Promise<Buffer | null> {
  if (!p.cn_pdf_path) return null
  const { data, error } = await db.storage.from(GDEX_BUCKET).download(p.cn_pdf_path)
  if (error || !data) return null
  return Buffer.from(await data.arrayBuffer())
}

// ── Status ───────────────────────────────────────────────────────────────────────────────

export async function refreshStatus(deps: GdexDeps, id: string, actor: string): Promise<PickupResult & { arrived?: boolean }> {
  const p = await loadPickup(deps.db, id)
  if (!p) return no('Pickup not found')
  if (!p.consignment_no) return no('Not booked yet: nothing to refresh', p)
  if (p.status === 'cancelled') return no('This pickup was cancelled', p)
  const res = await deps.client(id).statusDetail(p.consignment_no)
  if (!res.ok) {
    await patchPickup(deps.db, id, { last_checked_at: deps.now.toISOString() })
    await addEvent(deps.db, id, 'error', `Status not read: ${res.error}`, actor)
    return no(`Status not read: ${res.error}`, p)
  }
  const text = cut(res.r.latestConsignmentNoteStatus ?? res.r.latestEnumStatus ?? res.r.scans[0]?.status ?? '', 300) || null
  const mapped = mapGdexStatus(res.r.latestEnumStatus, res.r.latestConsignmentNoteStatus)
  const patch: Partial<GdexPickup> = { last_status_text: text, last_checked_at: deps.now.toISOString() }
  let changed = false
  if (mapped && mapped !== p.status && (mapped === 'cancelled' || RANK[mapped] > RANK[p.status])) {
    changed = true
    patch.status = mapped
    if (mapped === 'delivered') patch.delivered_at = deps.now.toISOString()
    if (mapped === 'cancelled') Object.assign(patch, { cancelled_by: 'GDEX', cancelled_at: deps.now.toISOString(), cancel_reason: `Cancelled at GDEX: ${text ?? ''}`.slice(0, 300) })
  }
  let saved = await patchPickup(deps.db, id, patch)
  if (changed) await addEvent(deps.db, id, 'status', `${STATUS_LABELS[p.status]} → ${STATUS_LABELS[patch.status!]}${text ? ` (GDEX: ${text})` : ''}`, actor)
  let arrived = false
  if (saved?.status === 'delivered' && !saved.arrival_alerted_at) {
    const claimed = await patchPickup(deps.db, id, { arrival_alerted_at: deps.now.toISOString() }, (q) => q.is('arrival_alerted_at', null))
    if (claimed) {
      arrived = true
      saved = claimed
      await notifyTeamInApp(deps.db, {
        title: `Return arrived: ${p.order_no}`,
        message: `The GDEX return pickup for ${p.order_no} (CN ${p.consignment_no}) arrived at our office. ${REASON_LABELS[p.reason]}: check the socks and continue the case.`,
        reference_id: id,
        reference_type: 'gdex_pickup',
      })
    }
  }
  return { ok: true, message: changed ? `Status: ${STATUS_LABELS[saved?.status ?? p.status]}` : `No change (${text ?? 'no status yet'})`, pickup: saved, arrived }
}

// ── Cancel ───────────────────────────────────────────────────────────────────────────────

export async function cancelPickup(deps: GdexDeps, id: string, actor: string, reason: string): Promise<PickupResult> {
  const why = cut(reason, 300)
  if (why.length < 3) return no('Give a reason to cancel')
  const p = await loadPickup(deps.db, id)
  if (!p) return no('Pickup not found')
  if (p.status === 'cancelled') return no('Already cancelled', p)
  // Not booked at GDEX: cancel in XCMS only (no GDEX call).
  if (!p.consignment_no && !p.booking_unclear_at && ['draft', 'failed'].includes(p.status)) {
    const saved = await patchPickup(deps.db, id, { status: 'cancelled', cancelled_by: actor, cancelled_at: deps.now.toISOString(), cancel_reason: why })
    await addEvent(deps.db, id, 'cancelled', `Cancelled before booking: ${why}`, actor)
    return { ok: true, message: 'Pickup cancelled (it was not booked at GDEX)', pickup: saved }
  }
  if (p.booking_unclear_at) return no('The last booking was unclear: press "Look up booking" first', p)
  if (p.status !== 'booked') return no(`Only a pickup that is still Pending can be cancelled (now: ${STATUS_LABELS[p.status]})`, p)
  const client = deps.client(id)
  const res = await client.cancelConsignment(p.consignment_no!)
  if (!res.ok) {
    await addEvent(deps.db, id, 'error', `CancelConsignment ${isUnclear(res) ? 'unclear' : 'refused'}: ${res.error}`, actor)
    return no(isUnclear(res) ? `GDEX did not answer clearly (${res.error}): press Refresh status to see if it was cancelled` : `GDEX refused to cancel: ${res.error}`, p)
  }
  // A booking found by look-up has no pickup reference (GDEX only gives it on CreateRCShipment).
  let note = p.pickup_reference_no ? '' : ' GDEX gave no pickup reference for this booking: call GDEX so no rider comes.'
  let pickupLeft = !p.pickup_reference_no
  if (p.pickup_reference_no) {
    // GDEX cancels only pickups dated tomorrow or later; a same-day refusal is shown in GDEX's words.
    // "Pick-up already cancelled." = CancelConsignment already took the pickup with it: success.
    const pk = await client.cancelPickup(p.pickup_reference_no, p.consignment_no)
    if (!pk.ok && !alreadyCancelled(pk)) {
      pickupLeft = true
      note = ` The consignment is cancelled, but GDEX did not cancel the pickup: "${pk.error}". Call GDEX to cancel the rider (pickup ${p.pickup_reference_no}).`
      await addEvent(deps.db, id, 'error', `CancelPickup ${isUnclear(pk) ? 'unclear' : 'refused'}: ${pk.error}`, actor)
    }
  }
  const saved = await patchPickup(deps.db, id, { status: 'cancelled', cancelled_by: actor, cancelled_at: deps.now.toISOString(), cancel_reason: why,
    last_status_text: pickupLeft ? 'Cancelled in XCMS; pickup NOT cancelled at GDEX: call GDEX' : 'Cancelled (consignment and pickup)' })
  await addEvent(deps.db, id, 'cancelled', `Cancelled at GDEX (CN ${p.consignment_no}): ${why}`, actor)
  return { ok: true, message: `Pickup cancelled.${note}`, pickup: saved }
}

// ── Order-tracker slice ──────────────────────────────────────────────────────────────────

export interface GdexSyncResult { checked: number; changed: number; arrived: number; errors: number; skipped?: string }

/** Refresh open pickups (booked / picked up / in transit), oldest check first, max 20 per run. */
export async function runGdexSync(deps: GdexDeps, opts: { deadline: number; max?: number }): Promise<GdexSyncResult> {
  const out: GdexSyncResult = { checked: 0, changed: 0, arrived: 0, errors: 0 }
  const env = deps.client(null).env
  if (!env) return { ...out, skipped: 'GDEX not set up' }
  const { data, error } = await deps.db.from('gdex_pickups').select('id, status').eq('env', env).in('status', OPEN_STATUSES)
    .not('consignment_no', 'is', null).order('last_checked_at', { ascending: true, nullsFirst: true }).limit(Math.min(opts.max ?? 20, 20))
  if (error) return { ...out, errors: 1, skipped: `gdex_pickups not readable: ${error.message.slice(0, 80)}` }
  for (const row of (data ?? []) as { id: string; status: PickupStatus }[]) {
    if (Date.now() > opts.deadline) break
    try {
      const r = await refreshStatus(deps, row.id, 'tracker')
      out.checked++
      if (!r.ok) out.errors++
      else if (r.pickup && r.pickup.status !== row.status) out.changed++
      if (r.arrived) out.arrived++
    } catch {
      out.errors++
    }
  }
  return out
}

/** The pickup rows a page may show (no customer address or phone: those stay on the server). */
export function publicPickup(p: GdexPickup) {
  return {
    id: p.id, cs_conversation_id: p.cs_conversation_id, order_no: p.order_no, channel: p.channel, reason: p.reason,
    payment_rule: p.payment_rule, payment_proof_seen_by: p.payment_proof_seen_by, payment_proof_seen_at: p.payment_proof_seen_at,
    sender_name: p.sender_name, sender_city: p.sender_city, sender_state: p.sender_state, pickup_date: p.pickup_date,
    consignment_no: p.consignment_no, pickup_reference_no: p.pickup_reference_no, status: p.status,
    status_label: STATUS_LABELS[p.status], last_status_text: p.last_status_text, last_checked_at: p.last_checked_at,
    env: p.env, booking_unclear: !!p.booking_unclear_at, booked_by: p.booked_by, booked_at: p.booked_at,
    has_pdf: !!p.cn_pdf_path, delivered_at: p.delivered_at, created_by: p.created_by, created_at: p.created_at,
    cancelled_by: p.cancelled_by, cancelled_at: p.cancelled_at, cancel_reason: p.cancel_reason, weight_kg: Number(p.weight_kg),
  }
}
export type PublicPickup = ReturnType<typeof publicPickup>

export type { GdexResult }
