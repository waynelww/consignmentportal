// Browser calls for the QR + spot-check handover. Every call goes through cmCall, so a
// network failure is reported in the result, never thrown. Online only: never queued.
import { cmCall } from './client-api'
import type { CashBreakdown } from './cash-count'
import type { IncomingView, OutgoingStatus } from './handover-view'

export interface StartedHandover {
  handover_id: string
  short_code: string
  expires_at: string
  is_test: boolean
  /** The path the QR encodes, e.g. /cm/handover/<token>. The token is shown once and never stored. */
  token_path: string
}

export interface StartBody {
  shift_id: string
  outgoing_staff_id: string
  display: { product_id: string; counted: number }[]
  cash_counted: number
  cash_breakdown: CashBreakdown
  card_terminal_total: number
  keep_helper: boolean
}

export function startHandover(body: StartBody) {
  return cmCall<StartedHandover>('/api/cm/handover/start', { method: 'POST', body, timeoutMs: 30000 })
}

export function handoverStatus(handoverId: string) {
  return cmCall<OutgoingStatus>(`/api/cm/handover/status?id=${encodeURIComponent(handoverId)}`)
}

export function cancelHandover(handoverId: string, outgoingStaffId: string) {
  return cmCall<{ ok: true; state: string }>('/api/cm/handover/cancel', {
    method: 'POST', body: { handover_id: handoverId, outgoing_staff_id: outgoingStaffId },
  })
}

export function recountSubmit(body: {
  handover_id: string
  outgoing_staff_id: string
  round: number
  counts: { product_id: string; counted: number }[]
  cash_breakdown?: CashBreakdown
}) {
  return cmCall<OutgoingStatus>('/api/cm/handover/recount', { method: 'POST', body, timeoutMs: 30000 })
}

export function joinHandover(body: { incoming_staff_id: string; token?: string; short_code?: string }) {
  return cmCall<IncomingView>('/api/cm/handover/join', { method: 'POST', body, timeoutMs: 30000 })
}

export function incomingStatus(handoverId: string, incomingStaffId: string) {
  const q = `id=${encodeURIComponent(handoverId)}&staff_id=${encodeURIComponent(incomingStaffId)}`
  return cmCall<IncomingView>(`/api/cm/handover/check?${q}`)
}

export function checkSubmit(body: {
  handover_id: string
  incoming_staff_id: string
  round: number
  counts: { product_id: string; counted: number }[]
  cash: { total_sen: number } | { breakdown: CashBreakdown }
}) {
  return cmCall<IncomingView>('/api/cm/handover/check', { method: 'POST', body, timeoutMs: 30000 })
}
