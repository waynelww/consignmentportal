// What a PT's phone receives during a handover. Built here, from data the routes have
// already loaded, and nothing else. No DISPLAY/BACK quantity, no expected figure, no
// per-line count: only SKU, name and photo of the lines to count, the state, and who
// submitted. The one exception is the closing result the OUTGOING PT gets after the
// handover completes (variance and cash, as the till has always shown after a submit).
// scripts/test-cm-handover.ts scans these shapes for quantity keys.
import type { CashMode, HandoverState } from './handover-rules'
import type { EndResponse } from './client-types'

export interface HandoverLine {
  product_id: string
  sku: string
  name: string
  category: string
  image_url: string | null
}

export interface IncomingView {
  handover_id: string
  state: HandoverState
  is_test: boolean
  outgoing_name: string
  expires_at: string
  round: number
  kind: 'spot' | 'recount' | null
  cash_mode: CashMode
  /** Spot: always. Recount: only when the mismatch flagged the cash. */
  cash_required: boolean
  /** The SKUs to count this round (a recount may have none when only cash differed). */
  lines: HandoverLine[]
  you_submitted: boolean
}

export interface OutgoingStatus {
  handover_id: string
  state: HandoverState
  is_test: boolean
  expires_at: string
  round: number
  kind: 'spot' | 'recount' | null
  incoming_name: string | null
  /** Only in a recount: the lines and cash both PTs count again, and who has counted. */
  recount: {
    lines: HandoverLine[]
    cash_required: boolean
    you_submitted: boolean
    they_submitted: boolean
  } | null
  /** Only when done: who took over. */
  handed_over_to: string | null
  /** Only when done: the closing result (variance, cash), as the till has always shown after a submit. */
  result: EndResponse | null
}

export interface HandoverInfo {
  state: HandoverState
  is_test: boolean
  outgoing_name: string
  expires_at: string
}

/** Lines in SKU order, with names and photos only. `zones` must already be the lines' rows. */
export function handoverLines(
  rows: { product_id: string; sku: string; name: string; category: string | null; image_url: string | null }[],
  ids: readonly string[],
): HandoverLine[] {
  const want = new Set(ids)
  return rows
    .filter((r) => want.has(r.product_id))
    .map((r) => ({ product_id: r.product_id, sku: r.sku, name: r.name, category: r.category ?? '', image_url: r.image_url }))
    .sort((a, b) => a.sku.localeCompare(b.sku))
}

export function incomingView(v: IncomingView): IncomingView {
  return {
    handover_id: v.handover_id,
    state: v.state,
    is_test: v.is_test,
    outgoing_name: v.outgoing_name,
    expires_at: v.expires_at,
    round: v.round,
    kind: v.kind,
    cash_mode: v.cash_mode,
    cash_required: v.cash_required,
    lines: v.lines,
    you_submitted: v.you_submitted,
  }
}

export function outgoingStatus(v: OutgoingStatus): OutgoingStatus {
  return {
    handover_id: v.handover_id,
    state: v.state,
    is_test: v.is_test,
    expires_at: v.expires_at,
    round: v.round,
    kind: v.kind,
    incoming_name: v.incoming_name,
    recount: v.recount,
    handed_over_to: v.handed_over_to,
    result: v.result,
  }
}

export function handoverInfo(v: HandoverInfo): HandoverInfo {
  return { state: v.state, is_test: v.is_test, outgoing_name: v.outgoing_name, expires_at: v.expires_at }
}
