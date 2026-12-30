// Maps the "CM:<CODE>:<detail>" errors raised by the cm_ SQL functions (and the
// zone trigger) to HTTP status + a message a PT can read.

type Mapper = { status: number; message: (detail: string[], kiosk: string) => string }

/** Shown for a sale, refill, void, write-off or exchange refused while a handover is pending. */
export const HANDOVER_PENDING_MESSAGE = 'A handover is in progress. Sales and stock changes are paused until it is finished or cancelled.'

/** True for the refusal a queued item gets while a handover is pending: keep it, never park it. */
export function isHandoverPendingRefusal(status: number, message: string): boolean {
  return status === 409 && message === HANDOVER_PENDING_MESSAGE
}

/** Shown when a PT who is not the owner or a helper of the open shift tries to record on it. */
export const NOT_ON_SHIFT_MESSAGE = 'You are not on this shift. Sign in as the PT who is on it.'

/** True for an item refused because its PT is not on the shift (e.g. rung up after leaving at a handover). */
export function isNotOnShiftRefusal(message: string | undefined): boolean {
  return message === NOT_ON_SHIFT_MESSAGE
}

/** Shown when the shift an item was made in is no longer open (closed, or wiped by Reset test data). */
export const NO_OPEN_SHIFT_MESSAGE = 'There is no open shift for you. Start or resume your shift first.'
/** Shown when the shift and the PT are in different modes (real / test). */
export const MODE_MISMATCH_MESSAGE = 'That shift belongs to the other mode (real or test). Sign in as a PT in the same mode.'

/** The refusals a queued item can never get past: its shift is gone, or its PT / mode no longer fits it. */
export type ParkCode = 'NO_OPEN_SHIFT' | 'NOT_ON_SHIFT' | 'MODE_MISMATCH'

/**
 * The one test for "this queued item can never be sent": the server refused it with
 * NO_OPEN_SHIFT, NOT_ON_SHIFT or MODE_MISMATCH. Such an item is parked for the admin
 * (never deleted by a PT, never retried forever). Null for any other answer.
 */
export function parkableRefusal(status: number, message: string | undefined): ParkCode | null {
  if (status !== 409 || !message) return null
  if (message === NO_OPEN_SHIFT_MESSAGE) return 'NO_OPEN_SHIFT'
  if (message === NOT_ON_SHIFT_MESSAGE) return 'NOT_ON_SHIFT'
  if (message === MODE_MISMATCH_MESSAGE) return 'MODE_MISMATCH'
  return null
}

/** cm_park_item refused: the item's shift is open with its PT on it, so it must sync normally. */
export const STILL_SENDABLE_MESSAGE = 'This item can still be sent to its shift. Sync again.'

const MAP: Record<string, Mapper> = {
  NOT_LIVE: { status: 409, message: (_d, k) => `${k} is not live yet: the go-live opening count has not been confirmed.` },
  KIOSK_UNKNOWN: { status: 404, message: () => 'Unknown kiosk.' },
  // The shift, sale or handover belongs to another kiosk (e.g. a CM shift id sent from /sunway).
  KIOSK_MISMATCH: { status: 409, message: (_d, k) => `That belongs to another kiosk, not ${k}. Reload the till. / Itu milik kiosk lain, bukan ${k}. Muat semula till.` },
  // A PT is on an open shift at one kiosk at a time (owner or helper).
  OPEN_AT_OTHER_KIOSK: { status: 409, message: ([other]) => `You are still on a shift at ${other || 'another kiosk'}. Hand over or end that shift first. / Anda masih dalam syif di ${other || 'kiosk lain'}. Serahkan atau tamatkan syif itu dahulu.` },
  NO_OPEN_SHIFT: { status: 409, message: () => NO_OPEN_SHIFT_MESSAGE },
  SHIFT_OPEN: { status: 409, message: () => 'Another shift is still open. Its PT must end it first.' },
  FLOAT_REQUIRED: { status: 400, message: () => 'Enter the opening float.' },
  HANDOVER_MISSING: { status: 409, message: () => 'No previous handover count was found.' },
  RECOUNT_INCOMPLETE: { status: 400, message: () => 'Every flagged SKU must be recounted by both PTs.' },
  RECOUNT_NOT_FLAGGED: { status: 400, message: () => 'A recount was sent for a SKU that was not flagged.' },
  RECOUNT_MISMATCH: { status: 409, message: () => 'The two counts do not match. Both PTs count that SKU again.' },
  RECOUNT_SAME_PERSON: { status: 400, message: () => 'The second counter must be a different PT.' },
  RECOUNT_SECOND_UNKNOWN: { status: 400, message: () => 'The second counter is not an active PT.' },
  BAD_PAYMENT: { status: 400, message: () => 'Unknown payment method.' },
  EMPTY_CART: { status: 400, message: () => 'The cart is empty.' },
  // No quantities in PT-facing messages: the PT never sees the stock figures.
  SHORT_DISPLAY: { status: 409, message: () => 'Not enough on display. Refill first.' },
  // Gift sets: refused at a kiosk with them off (Central Market); a malformed set never records.
  GIFT_SET_OFF: { status: 403, message: () => 'Gift set tak dijual di kiosk ini. / Gift sets are not sold at this kiosk.' },
  GIFT_SET_INVALID: { status: 400, message: () => 'The gift set price changed or a set is incomplete. Reload the till and add the sets again. / Harga gift set berubah atau set tidak lengkap. Muat semula till.' },
  SALE_NOT_FOUND: { status: 404, message: () => 'Sale not found.' },
  ALREADY_VOIDED: { status: 409, message: () => 'That sale is already voided.' },
  REASON_REQUIRED: { status: 400, message: () => 'A reason is required.' },
  VOID_OTHER_SHIFT: { status: 409, message: () => 'Only sales from the open shift can be voided here. Ask an admin.' },
  EMPTY_REFILL: { status: 400, message: () => 'Nothing to refill.' },
  BAD_QTY: { status: 400, message: () => 'Quantities must be more than 0.' },
  SHORT_BACK: { status: 409, message: () => 'Not enough in back stock for that refill. Check with the admin.' },
  COUNT_INCOMPLETE: { status: 400, message: ([zone]) => `Every SKU must be counted (${zone ?? 'display'}).` },
  NOT_ON_LIST: { status: 400, message: (_d, k) => `That SKU is not on the ${k} list.` },
  BAD_COUNT: { status: 400, message: () => 'Counts must be 0 or more.' },
  CASH_REQUIRED: { status: 400, message: () => 'Enter the cash counted.' },
  CASH_MISMATCH: { status: 400, message: () => 'The cash count by note and coin does not add up to the cash total. Count the drawer again.' },
  CASH_BREAKDOWN_INVALID: { status: 400, message: () => 'The cash count is not valid. Count each note and coin again.' },
  CARD_REQUIRED: { status: 400, message: () => 'Enter the card terminal total.' },
  BASELINE_DONE: { status: 409, message: ([mode]) => mode === 'test' ? 'The practice opening count is already confirmed. Reset test data to practise again.' : 'The go-live opening count is already confirmed.' },
  STAFF_INACTIVE: { status: 403, message: () => 'This PT is not active. Ask an admin.' },
  DUPLICATE_SKU: { status: 400, message: () => 'Each SKU can appear only once in the count.' },
  BAD_ACTOR: { status: 400, message: () => 'The count must be confirmed by one admin or one PT.' },
  NOT_ELIGIBLE: { status: 400, message: (_d, k) => `That product cannot be sold at ${k}.` },
  BAD_ZONE: { status: 400, message: () => 'Zone must be display or back.' },
  ADJUST_NEGATIVE: { status: 409, message: ([zone, have]) => `That adjustment would take ${zone} below 0 (it has ${have}).` },
  NOT_ON_SHIFT: { status: 409, message: () => NOT_ON_SHIFT_MESSAGE },
  OWNER_ON_SHIFT: { status: 409, message: () => 'You own the open shift. Do the handover before logging out.' },
  SAME_PT: { status: 400, message: () => 'The outgoing and incoming PT must be different people.' },
  INCOMING_UNKNOWN: { status: 400, message: () => 'The incoming PT is not an active kiosk PT.' },
  BACK_ON_HANDOVER: { status: 400, message: () => 'Back stock is counted only when the day closes, not at a normal handover.' },
  BACK_SHORT: { status: 409, message: () => 'That change would take BACK below 0. Stock on display cannot be moved out this way.' },
  // Write-offs and online exchanges. No quantities: the PT never sees stock figures.
  SHORT_ZONE: { status: 409, message: ([zone]) => (zone === 'back' ? 'Not enough on back' : 'Not enough on display') },
  BAD_REASON: { status: 400, message: () => 'Pick a reason.' },
  NOTE_REQUIRED: { status: 400, message: () => 'Write a note for "Other".' },
  PHOTO_REQUIRED: { status: 400, message: () => 'A photo is required.' },
  WRITEOFF_NOT_FOUND: { status: 404, message: () => 'Write-off not found.' },
  EXCHANGE_NOT_FOUND: { status: 404, message: () => 'Exchange not found.' },
  RECORD_VOIDED: { status: 409, message: () => 'That record is already voided.' },
  CUSTOMER_REQUIRED: { status: 400, message: () => "Enter the customer's first name." },
  EXCHANGE_EMPTY: { status: 400, message: () => 'Add the pairs returned and the pairs given.' },
  EXCHANGE_UNEVEN: { status: 400, message: () => 'Pairs given must equal pairs returned.' },
  EXCHANGE_SAME_SKU: { status: 400, message: () => 'Give a different colour or length, not the same SKU.' },
  MODE_MISMATCH: { status: 409, message: () => MODE_MISMATCH_MESSAGE },
  // QR + spot-check handover. PT-safe: no stock figures, and no hint of which SKU was picked.
  HANDOVER_PENDING: { status: 409, message: () => HANDOVER_PENDING_MESSAGE },
  HANDOVER_NOT_FOUND: { status: 404, message: () => 'That handover code was not found. Check the code, or ask the outgoing PT to show it again.' },
  HANDOVER_USED: { status: 409, message: () => 'That handover code has already been used.' },
  HANDOVER_CANCELLED: { status: 409, message: () => 'That handover was cancelled. Ask the outgoing PT for a new code.' },
  HANDOVER_EXPIRED: { status: 409, message: () => 'That handover code has expired. Ask the outgoing PT for a new code.' },
  HANDOVER_TAKEN: { status: 409, message: () => 'Another PT has already taken this handover.' },
  ROUND_CHANGED: { status: 409, message: () => 'The count moved on. Your screen has been refreshed; count again.' },
  ROUND_CLOSED: { status: 409, message: () => 'This count round is already closed.' },
  ROUND_INCOMPLETE: { status: 400, message: () => 'Both PTs must finish their count first.' },
  ALREADY_SUBMITTED: { status: 409, message: () => 'You have already sent your count for this round.' },
  NOT_RECOUNT: { status: 400, message: () => 'This round is not a recount.' },
  BAD_RECOUNT: { status: 400, message: () => 'Nothing needs a recount.' },
  BAD_SIDE: { status: 400, message: () => 'Unknown handover side.' },
  // Restock count (cm_receive_incoming / cm_void_incoming).
  BAD_SOURCE: { status: 400, message: () => 'Pick where the socks came from.' },
  EVENT_NOT_FOUND: { status: 400, message: () => 'That event was not found. Pick it again or choose "Not sure".' },
  INCOMING_EMPTY: { status: 400, message: () => 'Add the socks that arrived.' },
  INCOMING_NOT_FOUND: { status: 404, message: () => 'Restock count not found.' },
  // Parked sync items (cm_park_item: PT phone; cm_resolve_parked: admin only).
  STILL_SENDABLE: { status: 409, message: () => STILL_SENDABLE_MESSAGE },
  PARKED_BAD_KIND: { status: 400, message: () => 'That item cannot be parked.' },
  PARKED_BAD_ACTION: { status: 400, message: () => 'Choose Apply or Discard.' },
  PARKED_NOT_FOUND: { status: 404, message: () => 'Parked item not found.' },
  PARKED_RESOLVED: { status: 409, message: ([status]) => `This item was already ${status ?? 'resolved'}.` },
  PARKED_NOTE_REQUIRED: { status: 400, message: () => 'Write a note (at least 3 letters) saying why it is discarded.' },
  PARKED_NOT_APPLICABLE: { status: 409, message: ([kind]) => (kind === 'sale'
    ? 'A sale cannot be applied: its money belongs to the shift that closed. Discard it with a note (for example "cash already in drawer, recorded in shift note").'
    : 'An end-of-shift count cannot be applied to another shift. Discard it with a note.') },
  PARKED_NO_STAFF: { status: 409, message: () => 'The PT who made this item no longer exists. Discard it with a note, or adjust the stock by hand.' },
  PARKED_NO_SHIFT: { status: 409, message: ([mode]) => `No ${mode === 'test' ? 'test' : 'real'} shift is open right now. Apply it while a shift is open.` },
  PARKED_VOID_CLOSED: { status: 409, message: () => 'The sale this void is for belongs to a shift that has closed. Discard it with a note, and use a stock adjustment if the pairs came back.' },
  // Admin only (the void is never a PT action), so it may name the figures.
  INCOMING_BACK_SHORT: { status: 409, message: ([sku, have, need]) => `Cannot void: back stock for ${sku} holds ${have}, this restock added ${need}. Move or count the stock first.` },
  // CM PT pay (admin only).
  PAY_LOCKED: { status: 409, message: () => 'This pay week is approved and locked. Reopen it (with a reason) to change it.' },
  PAY_NOT_THURSDAY: { status: 400, message: () => 'A pay week starts on a Thursday.' },
  PAY_BAD_KIND: { status: 400, message: () => 'Unknown calculation kind.' },
  PAY_LINE_OUTSIDE_WEEK: { status: 400, message: () => 'A pay line falls outside the pay week.' },
  PAY_NO_ACTOR: { status: 400, message: () => 'Sign in again: no admin on this request.' },
  PAY_NOT_FOUND: { status: 404, message: () => 'Pay week not found.' },
  PAY_ALREADY_APPROVED: { status: 409, message: () => 'This pay week is already approved.' },
  PAY_NOT_CALCULATED: { status: 409, message: () => 'Calculate the week before approving it.' },
  PAY_STALE: { status: 409, message: () => 'The week was recalculated since you opened it. Check the new figures, then approve.' },
  PAY_NO_LINES: { status: 409, message: () => 'Nothing to approve: no PT worked this week.' },
  PAY_REASON: { status: 400, message: () => 'Write a reason (at least 5 letters) for reopening this week.' },
  PAY_NOT_APPROVED: { status: 409, message: () => 'Only an approved week can do this.' },
  PAY_LOG_READ_ONLY: { status: 409, message: () => 'The pay week log cannot be changed.' },
}

/** `kiosk` = the kiosk name the PT or admin is working at (messages name it). Default Central Market. */
export function cmDbError(message: string, kiosk = 'Central Market'): { status: number; error: string } {
  const m = /CM:([A-Z_]+):([^\n]*)/.exec(message)
  if (!m) return { status: 500, error: message }
  const mapper = MAP[m[1]]
  if (!mapper) return { status: 500, error: message }
  const detail = m[2].trim().split(':').filter((s) => s !== '')
  return { status: mapper.status, error: mapper.message(detail, kiosk) }
}
