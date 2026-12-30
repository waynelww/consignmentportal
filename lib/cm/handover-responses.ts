// Server only. Builds what each side of a handover is sent. Both builders pass through the
// PT-safe shapes in handover-view.ts, so no count reaches a phone.
import type { SupabaseClient } from '@supabase/supabase-js'
import { handoverSettings, linesFor, closingResult, loadCurrentRound, staffName, stateOf, type HandoverRow, type RoundRow } from './handover-db'
import { incomingView, outgoingStatus, handoverInfo, type IncomingView, type OutgoingStatus } from './handover-view'

/** The outgoing PT's view: waiting, checking, the recount (names only), or done with the closing result. */
export async function outgoingStatusFor(db: SupabaseClient, h: HandoverRow, round?: RoundRow | null): Promise<OutgoingStatus> {
  const current = round === undefined ? await loadCurrentRound(db, h) : round
  const state = stateOf(h, current)
  const incomingName = await staffName(db, h.incoming_staff_id)
  let recount: OutgoingStatus['recount'] = null
  let handedTo: string | null = null
  let result: OutgoingStatus['result'] = null

  if (state === 'recount' && current) {
    recount = {
      lines: await linesFor(db, h.kiosk_id, h.is_test, current.picked_skus),
      cash_required: current.cash_recount,
      you_submitted: current.outgoing_counts !== null,
      they_submitted: current.incoming_counts !== null,
    }
  }
  if (state === 'done') {
    handedTo = incomingName
    const outgoingName = await staffName(db, h.outgoing_staff_id)
    result = await closingResult(db, h.shift_id, outgoingName ?? 'Outgoing PT')
  }
  return outgoingStatus({
    handover_id: h.id,
    state,
    is_test: h.is_test,
    expires_at: h.expires_at,
    round: h.round_no,
    kind: current?.kind ?? null,
    incoming_name: incomingName,
    recount,
    handed_over_to: handedTo,
    result,
  })
}

/** The incoming PT's view: the lines to count this round, whether cash is asked, and whether they have sent it. */
export async function incomingViewFor(db: SupabaseClient, h: HandoverRow, round?: RoundRow | null): Promise<IncomingView> {
  const current = round === undefined ? await loadCurrentRound(db, h) : round
  const state = stateOf(h, current)
  const settings = await handoverSettings(db)
  const open = state === 'checking' || state === 'recount'
  return incomingView({
    handover_id: h.id,
    state,
    is_test: h.is_test,
    outgoing_name: (await staffName(db, h.outgoing_staff_id)) ?? 'Outgoing PT',
    expires_at: h.expires_at,
    round: h.round_no,
    kind: current?.kind ?? null,
    cash_mode: settings.cashMode,
    cash_required: current ? current.kind === 'spot' || current.cash_recount : false,
    lines: open && current ? await linesFor(db, h.kiosk_id, h.is_test, current.picked_skus) : [],
    you_submitted: current ? current.incoming_counts !== null : false,
  })
}

/** What someone with only the link or code learns: a state, the outgoing PT's name, and the mode. */
export async function handoverInfoFor(db: SupabaseClient, h: HandoverRow) {
  const current = await loadCurrentRound(db, h)
  return handoverInfo({
    state: stateOf(h, current),
    is_test: h.is_test,
    outgoing_name: (await staffName(db, h.outgoing_staff_id)) ?? 'Outgoing PT',
    expires_at: h.expires_at,
  })
}
