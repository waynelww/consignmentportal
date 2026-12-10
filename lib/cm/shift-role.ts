// Who the signed-in PT is on the open shift. A PT who is neither the owner nor a helper
// (for example the outgoing PT signing back in after a handover) cannot record anything
// on it: the till says so and greys out the buttons instead of letting the server refuse.
import type { CmState, QueueItem, EndPayload } from './client-types'

export type ShiftRole = 'no_shift' | 'owner' | 'helper' | 'not_on_shift'

export function shiftRole(shift: CmState['open_shift'] | null | undefined, me: string | null | undefined): ShiftRole {
  if (!shift) return 'no_shift'
  if (!me) return 'not_on_shift'
  if (shift.staff_id === me) return 'owner'
  if (shift.helpers.some((h) => h.staff_id === me)) return 'helper'
  return 'not_on_shift'
}

/** The PT a queued item was recorded by. */
export function queuedStaffId(item: Pick<QueueItem, 'kind' | 'payload'>): string | null {
  if (item.kind === 'end_shift') return (item.payload as EndPayload).outgoing_staff_id ?? null
  const id = (item.payload as { staff_id?: unknown }).staff_id
  return typeof id === 'string' ? id : null
}

export function notOnShiftNotice(ptName: string): string {
  return `Rung up by ${ptName} after they left the shift. Remove it, or ask the shift owner to hand over to them and retry.`
}
