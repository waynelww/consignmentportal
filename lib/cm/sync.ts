// Central Market offline sync. Queued writes go to the server ONE AT A TIME, in the
// order they were made. Each carries its client_id, so a retry never records twice.
//   - network error, 401 (sign in again) or 5xx/408/429: stop, keep everything, retry later
//     (a 5xx that keeps failing for MAX_RETRIES attempts is moved to needs_attention)
//   - 409 HANDOVER_PENDING: a handover is open on the shift. Stop and keep the item pending,
//     with no attempt counted. It is never moved to needs_attention for this reason.
//   - 409 NO_OPEN_SHIFT / NOT_ON_SHIFT / MODE_MISMATCH: it can never reach its shift. It is
//     PARKED: sent to the admin's parked list (/api/cm/parked). It leaves this phone only
//     after the server confirms the parked copy is saved; until then it stays in the queue.
//   - any other 4xx: the server refused it. Mark it needs_attention with the message and
//     keep going. It is never silently dropped.
// A PT never deletes a sync item (Vaernand): dead items go to the admin, who applies or
// discards them (Central Market → Parked sync).
import { cmCall } from './client-api'
import { currentKiosk } from './client-kiosk'
import { DEFAULT_KIOSK } from './kiosks'
import { isHandoverPendingRefusal, parkableRefusal, STILL_SENDABLE_MESSAGE, type ParkCode } from './errors'
import { cacheGet, cachePut, queueAll, queueDelete, queuePut, salesAll, salesDelete, salesPut } from './offline-queue'
import type { CmPayment, EndPayload, EndResponse, ExchangePayload, LastResult, ParkedNote, QueueItem, QueueKind, QueuePayload, RefillPayload, SalePayload, VoidPayload, WriteoffPayload } from './client-types'

export const QUEUE_EVENT = 'cm:queue'
const MAX_RETRIES = 8
/** How long this phone remembers what it handed to the admin (for the Sync list note). */
const PARKED_NOTE_MS = 24 * 60 * 60 * 1000

export function notifyQueue() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(QUEUE_EVENT))
}

let lastStamp = 0
/** Monotonic order key: two taps in the same millisecond still sort in tap order. */
export function nextStamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return lastStamp
}

export const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`

export async function enqueue(
  kind: QueueKind,
  payload: QueuePayload,
  shiftId: string | null,
  summary: string,
  extra: { total?: number; payment?: CmPayment } = {},
): Promise<QueueItem> {
  // Replays of sales, write-offs and exchanges are never refused for stock (the SQL records any shortfall).
  const stored: QueuePayload =
    kind === 'sale' ? { ...(payload as SalePayload), offline: true }
    : kind === 'writeoff' ? { ...(payload as WriteoffPayload), offline: true }
    : kind === 'exchange' ? { ...(payload as ExchangePayload), offline: true }
    : payload
  const item: QueueItem = {
    id: payload.client_id,
    kind,
    payload: stored,
    shiftId,
    createdAt: nextStamp(),
    attempts: 0,
    status: 'pending',
    summary,
    kiosk: currentKiosk(),
    ...extra,
  }
  await queuePut(item)
  notifyQueue()
  return item
}

type SendOutcome =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: 'network' | 'signin' | 'retry' | 'paused' | 'refused'; message: string }
  | { ok: false; reason: 'park'; code: ParkCode; message: string }

/** How a server refusal (not a network failure) is handled. Pure, so it is tested. */
export function refusalKind(status: number, message: string): 'signin' | 'paused' | 'retry' | 'park' | 'refused' {
  if (status === 401) return 'signin'
  if (isHandoverPendingRefusal(status, message)) return 'paused'
  if (status === 408 || status === 429 || status >= 500) return 'retry'
  if (parkableRefusal(status, message)) return 'park'
  return 'refused'
}

function endpointFor(kind: QueueKind, payload: QueuePayload): { url: string; body: unknown } {
  switch (kind) {
    case 'sale':
      return { url: '/api/cm/sales', body: payload }
    case 'void': {
      const { sale_id, ...body } = payload as VoidPayload
      return { url: `/api/cm/sales/${encodeURIComponent(sale_id)}/void`, body }
    }
    case 'refill':
      return { url: '/api/cm/refills', body: payload as RefillPayload }
    case 'end_shift':
      return { url: '/api/cm/shift/handover', body: payload as EndPayload }
    case 'writeoff':
      return { url: '/api/cm/writeoffs', body: payload as WriteoffPayload }
    case 'exchange':
      return { url: '/api/cm/exchanges', body: payload as ExchangePayload }
  }
}

/** One POST. Pass timeoutMs for a direct tap so the till never hangs on a slow link. */
export async function sendItem(kind: QueueKind, payload: QueuePayload, timeoutMs?: number, kiosk?: string): Promise<SendOutcome> {
  const { url, body } = endpointFor(kind, payload)
  const r = await cmCall<Record<string, unknown>>(url, { method: 'POST', body, timeoutMs, kiosk })
  if (r.ok) return { ok: true, data: r.data }
  if (r.network) return { ok: false, reason: 'network', message: r.error }
  const why = refusalKind(r.status, r.error)
  if (why === 'signin') return { ok: false, reason: 'signin', message: 'Sign in again to send this.' }
  if (why === 'paused') return { ok: false, reason: 'paused', message: 'Waiting for the handover on this shift to finish. It sends after that.' }
  if (why === 'retry') return { ok: false, reason: 'retry', message: r.error }
  if (why === 'park') return { ok: false, reason: 'park', code: parkableRefusal(r.status, r.error) as ParkCode, message: r.error }
  return { ok: false, reason: 'refused', message: r.error }
}

/** The kiosk a queued item belongs to. Items queued before kiosks existed have none: Central Market. */
export function itemKiosk(item: Pick<QueueItem, 'kiosk'>): string {
  return item.kiosk || DEFAULT_KIOSK
}

/** The shift a queued item was made in (null for none). */
function itemShiftId(item: QueueItem): string | null {
  const id = (item.payload as { shift_id?: unknown }).shift_id
  return typeof id === 'string' ? id : item.shiftId
}

/** The PT a queued item was made by. */
function itemStaffId(item: QueueItem): string | null {
  const p = item.payload as { staff_id?: unknown; outgoing_staff_id?: unknown }
  const id = item.kind === 'end_shift' ? p.outgoing_staff_id : p.staff_id
  return typeof id === 'string' ? id : null
}

/**
 * Hand one dead item to the admin's parked list. The answer carries only the parked id.
 * 'saved' means the server has the parked copy, so the phone may let go of the item.
 */
export async function parkItem(item: QueueItem, park: NonNullable<QueueItem['park']>): Promise<
  { ok: true } | { ok: false; reason: 'network' | 'signin' | 'retry' | 'sendable' | 'refused'; message: string }
> {
  const r = await cmCall<{ id: string }>('/api/cm/parked', {
    method: 'POST',
    body: {
      client_id: item.id,
      kind: item.kind,
      payload: item.payload,
      summary: item.summary,
      staff_id: itemStaffId(item),
      shift_id: itemShiftId(item),
      refusal_code: park.code,
      refusal_message: park.message,
      made_at: item.createdAt,
    },
    kiosk: itemKiosk(item),
  })
  if (r.ok && typeof r.data?.id === 'string') return { ok: true }
  if (r.ok) return { ok: false, reason: 'retry', message: 'The server did not confirm the parked copy.' }
  if (r.network) return { ok: false, reason: 'network', message: r.error }
  if (r.status === 401) return { ok: false, reason: 'signin', message: 'Sign in again to send this.' }
  if (r.status === 408 || r.status === 429 || r.status >= 500) return { ok: false, reason: 'retry', message: r.error }
  if (r.status === 409 && r.error === STILL_SENDABLE_MESSAGE) return { ok: false, reason: 'sendable', message: r.error }
  return { ok: false, reason: 'refused', message: r.error }
}

/** The items this phone handed to the admin in the last day (newest first). */
export async function parkedNotes(): Promise<ParkedNote[]> {
  const list = (await cacheGet<ParkedNote[]>('parked').catch(() => undefined)) ?? []
  const since = Date.now() - PARKED_NOTE_MS
  return list.filter((n) => n.parkedAt >= since).sort((a, b) => b.parkedAt - a.parkedAt)
}

async function rememberParked(item: QueueItem) {
  const kept = (await parkedNotes()).filter((n) => n.id !== item.id)
  const note: ParkedNote = { id: item.id, kind: item.kind, summary: item.summary, madeAt: item.createdAt, parkedAt: Date.now() }
  await cachePut('parked', [note, ...kept].slice(0, 50)).catch(() => undefined)
}

/** Local bookkeeping after the server accepted an item (direct or from the queue). */
export async function applySuccess(kind: QueueKind, payload: QueuePayload, data: Record<string, unknown>) {
  if (kind === 'sale') {
    const sale = payload as SalePayload
    const rec = (await salesAll()).find((s) => s.client_id === sale.client_id)
    if (rec) {
      await salesPut({
        ...rec,
        saleId: typeof data.sale_id === 'string' ? data.sale_id : rec.saleId,
        saleNo: typeof data.sale_no === 'number' ? data.sale_no : rec.saleNo,
        total: typeof data.total === 'number' ? data.total : rec.total,
      })
    }
  }
  if (kind === 'void') {
    const saleId = (payload as VoidPayload).sale_id
    const rec = (await salesAll()).find((s) => s.saleId === saleId)
    if (rec) await salesPut({ ...rec, voided: true })
  }
  if (kind === 'end_shift') {
    const shiftId = (payload as EndPayload).shift_id
    const last: LastResult = { shiftId, at: Date.now(), response: data as unknown as EndResponse }
    await cachePut('lastResult', last)
  }
}

export type FlushResult = 'done' | 'network' | 'signin' | 'retry'
let running: Promise<{ result: FlushResult; synced: number }> | null = null

/** Send everything waiting, oldest first. Only one run at a time. */
export function flushQueue(): Promise<{ result: FlushResult; synced: number }> {
  if (!running) running = runFlush().finally(() => { running = null })
  return running
}

async function runFlush(): Promise<{ result: FlushResult; synced: number }> {
  let synced = 0
  for (;;) {
    const item = (await queueAll()).find((i) => i.status === 'pending')
    if (!item) return { result: 'done', synced }

    // Its shift refused it for good: hand it to the admin instead of resending it.
    if (item.park) {
      const step = await parkOne(item, item.park)
      if (step === 'next') { synced += 1; continue }
      if (step === 'continue') continue
      return { result: step, synced }
    }

    const out = await sendItem(item.kind, item.payload, undefined, itemKiosk(item))
    if (out.ok) {
      await applySuccess(item.kind, item.payload, out.data)
      await queueDelete(item.id)
      synced += 1
      notifyQueue()
      continue
    }
    if (out.reason === 'network') return { result: 'network', synced }
    if (out.reason === 'signin') return { result: 'signin', synced }
    if (out.reason === 'park') {
      // Remember why first, so a lost connection mid-park still parks it next time.
      const park = { code: out.code, message: out.message }
      await queuePut({ ...item, park, message: parkingMessage(park.code) })
      notifyQueue()
      const step = await parkOne({ ...item, park }, park)
      if (step === 'next') { synced += 1; continue }
      if (step === 'continue') continue
      return { result: step, synced }
    }
    if (out.reason === 'paused') {
      // Not a failure: no attempt is counted, the item stays pending and goes first next time.
      await queuePut({ ...item, message: out.message })
      notifyQueue()
      return { result: 'retry', synced }
    }
    if (out.reason === 'retry') {
      const attempts = item.attempts + 1
      if (attempts < MAX_RETRIES) {
        await queuePut({ ...item, attempts, message: out.message })
        notifyQueue()
        return { result: 'retry', synced }
      }
      await queuePut({ ...item, attempts, status: 'needs_attention', message: `The server kept failing. ${out.message}` })
      notifyQueue()
      continue
    }
    // refused: keep it visible with the reason; later items still go in order
    await queuePut({ ...item, attempts: item.attempts + 1, status: 'needs_attention', message: out.message })
    notifyQueue()
  }
}

/** Shown on an item while it is on its way to the admin. No figures. */
export function parkingMessage(code: ParkCode): string {
  const why = code === 'NO_OPEN_SHIFT' ? 'Its shift has closed, so it cannot be added to it.'
    : code === 'NOT_ON_SHIFT' ? 'It was made by a PT who is no longer on the shift.'
    : 'It was made in the other mode (real or test).'
  return `${why} Sending it to the admin to sort out.`
}

/**
 * Park one item. 'next' = the server saved the parked copy and the phone let go of it;
 * 'continue' = it stays on the phone (needs attention) and the loop goes on;
 * otherwise the loop stops with that result and the item stays pending.
 */
async function parkOne(item: QueueItem, park: NonNullable<QueueItem['park']>): Promise<'next' | 'continue' | FlushResult> {
  const out = await parkItem(item, park)
  if (out.ok) {
    await rememberParked(item)
    await queueDelete(item.id)
    // The sale is with the admin now, not on any shift: it leaves this phone's void list.
    if (item.kind === 'sale') await salesDelete(item.payload.client_id).catch(() => undefined)
    notifyQueue()
    return 'next'
  }
  if (out.reason === 'network') return 'network'
  if (out.reason === 'signin') return 'signin'
  if (out.reason === 'retry') {
    const attempts = item.attempts + 1
    if (attempts < MAX_RETRIES) {
      await queuePut({ ...item, park, attempts, message: parkingMessage(park.code) })
      notifyQueue()
      return 'retry'
    }
    await queuePut({ ...item, park, attempts, status: 'needs_attention', message: `Could not send it to the admin yet. ${out.message}` })
    notifyQueue()
    return 'continue'
  }
  if (out.reason === 'sendable') {
    // The server says its shift can still take it: drop the park mark, keep it for Retry.
    await queuePut({ ...item, park: undefined, attempts: item.attempts + 1, status: 'needs_attention', message: out.message })
    notifyQueue()
    return 'continue'
  }
  await queuePut({ ...item, park, attempts: item.attempts + 1, status: 'needs_attention', message: `Could not send it to the admin. ${out.message}` })
  notifyQueue()
  return 'continue'
}

/**
 * Retry one item that needs attention. It goes back in line; an item already marked for the
 * admin keeps that mark, so Retry sends it to the admin again (never back to a closed shift).
 * There is no "remove": a PT never deletes a sync item.
 */
export async function requeue(id: string) {
  const item = (await queueAll()).find((i) => i.id === id)
  if (!item) return
  await queuePut({ ...item, status: 'pending', message: item.park ? parkingMessage(item.park.code) : undefined, attempts: 0 })
  notifyQueue()
}
