// Central Market offline sync. Queued writes go to the server ONE AT A TIME, in the
// order they were made. Each carries its client_id, so a retry never records twice.
//   - network error, 401 (sign in again) or 5xx/408/429: stop, keep everything, retry later
//     (a 5xx that keeps failing for MAX_RETRIES attempts is moved to needs_attention)
//   - 409 HANDOVER_PENDING: a handover is open on the shift. Stop and keep the item pending,
//     with no attempt counted. It is never moved to needs_attention for this reason.
//   - any other 4xx: the server refused it. Mark it needs_attention with the message and
//     keep going. It is never silently dropped.
import { cmCall } from './client-api'
import { isHandoverPendingRefusal } from './errors'
import { cachePut, queueAll, queueDelete, queuePut, salesAll, salesDelete, salesPut } from './offline-queue'
import type { CmPayment, EndPayload, EndResponse, ExchangePayload, LastResult, QueueItem, QueueKind, QueuePayload, RefillPayload, SalePayload, VoidPayload, WriteoffPayload } from './client-types'

export const QUEUE_EVENT = 'cm:queue'
const MAX_RETRIES = 8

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
    ...extra,
  }
  await queuePut(item)
  notifyQueue()
  return item
}

type SendOutcome =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: 'network' | 'signin' | 'retry' | 'paused' | 'refused'; message: string }

/** How a server refusal (not a network failure) is handled. Pure, so it is tested. */
export function refusalKind(status: number, message: string): 'signin' | 'paused' | 'retry' | 'refused' {
  if (status === 401) return 'signin'
  if (isHandoverPendingRefusal(status, message)) return 'paused'
  if (status === 408 || status === 429 || status >= 500) return 'retry'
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
export async function sendItem(kind: QueueKind, payload: QueuePayload, timeoutMs?: number): Promise<SendOutcome> {
  const { url, body } = endpointFor(kind, payload)
  const r = await cmCall<Record<string, unknown>>(url, { method: 'POST', body, timeoutMs })
  if (r.ok) return { ok: true, data: r.data }
  if (r.network) return { ok: false, reason: 'network', message: r.error }
  const why = refusalKind(r.status, r.error)
  if (why === 'signin') return { ok: false, reason: 'signin', message: 'Sign in again to send this.' }
  if (why === 'paused') return { ok: false, reason: 'paused', message: 'Waiting for the handover on this shift to finish. It sends after that.' }
  if (why === 'retry') return { ok: false, reason: 'retry', message: r.error }
  return { ok: false, reason: 'refused', message: r.error }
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

    const out = await sendItem(item.kind, item.payload)
    if (out.ok) {
      await applySuccess(item.kind, item.payload, out.data)
      await queueDelete(item.id)
      synced += 1
      notifyQueue()
      continue
    }
    if (out.reason === 'network') return { result: 'network', synced }
    if (out.reason === 'signin') return { result: 'signin', synced }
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

/** Retry one refused item after the cause is fixed. It goes back in line. */
export async function requeue(id: string) {
  const item = (await queueAll()).find((i) => i.id === id)
  if (!item) return
  await queuePut({ ...item, status: 'pending', message: undefined, attempts: 0 })
  notifyQueue()
}

/**
 * Remove one item the server refused, on the PT's say-so (e.g. a sale rung up after the PT
 * left the shift). Only items that need attention can be removed; a removed sale is also
 * dropped from this phone's sale list. Nothing is ever removed automatically.
 */
export async function removeQueued(id: string): Promise<boolean> {
  const item = (await queueAll()).find((i) => i.id === id)
  if (!item || item.status !== 'needs_attention') return false
  await queueDelete(id)
  if (item.kind === 'sale') await salesDelete(item.payload.client_id)
  notifyQueue()
  return true
}
