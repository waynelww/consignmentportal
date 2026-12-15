// Test events: events with events.is_test = true. They work normally in the event app
// (sign-in, till, stock, targets) but are left out of every history, similar-event,
// layout ranking, total, KPI, report and Shopify path. Same idea as test stores.
//
// This file is the only place that decides it. Callers load the ids once and then
// filter their rows with isTestEvent(). Do not add a second rule.

import type { SupabaseClient } from '@supabase/supabase-js'

/** Ids of every event flagged as a test event. */
export async function loadTestEventIds(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from('events').select('id').eq('is_test', true)
  if (error) throw new Error(error.message)
  return new Set((data ?? []).map((e) => e.id as string))
}

/** True when the event is a test event. Pass the set from loadTestEventIds. */
export function isTestEvent(testIds: ReadonlySet<string>, eventId: string | null | undefined): boolean {
  return eventId != null && testIds.has(eventId)
}

/** Minimum typed reason when a real event with sales is switched to a test event. */
export const MIN_REASON_LENGTH = 3

/**
 * Switching a real event to test needs a typed reason when it already has sales,
 * because its sales then stop counting. Returns the error text, or null when allowed.
 */
export function switchReasonError(args: { toTest: boolean; soldCount: number; reason: string | null | undefined }): string | null {
  if (!args.toTest || args.soldCount === 0) return null
  if ((args.reason ?? '').trim().length < MIN_REASON_LENGTH) {
    return `This event has ${args.soldCount} sale${args.soldCount === 1 ? '' : 's'}. Type the reason it is becoming a test event (at least ${MIN_REASON_LENGTH} letters).`
  }
  return null
}

/**
 * Stock for a test event moves only between nothing and its own location: added from NULL
 * into its location, or taken out of its location to NULL. Any other source or destination
 * (Office, a store, Central Market, another event) is refused. Returns the error text, or null.
 */
export function testStockMoveError(
  move: { fromLocationId: string | null; toLocationId: string | null },
  eventLocationId: string,
): string | null {
  const added = move.fromLocationId === null && move.toLocationId === eventLocationId
  const removed = move.fromLocationId === eventLocationId && move.toLocationId === null
  return added || removed
    ? null
    : 'A test event\'s stock only moves in from nowhere or out to nowhere, in its own location. Real locations are never used.'
}

/** Rows that are not from a test event. Used by history, similar-events and layout ranking. */
export function withoutTestRows<T extends { event_id: string | null | undefined }>(rows: T[], testIds: ReadonlySet<string>): T[] {
  return rows.filter((r) => !isTestEvent(testIds, r.event_id))
}

/** Shopify location fields for a new event. A test event never stores one (it never talks to Shopify). */
export function shopifyFieldsForNewEvent(isTest: boolean, shopify: { shopify_location_id: string | null; shopify_location_name: string | null }) {
  return isTest ? { shopify_location_id: null, shopify_location_name: null } : shopify
}
