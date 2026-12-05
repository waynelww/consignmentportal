import type { SupabaseClient } from '@supabase/supabase-js'
import { assignTickets } from './tickets'
import { grantFirstTimerCodes } from './first-timer'
import { normalizeOrderNumber } from './order-number'

export interface UploadOrdersResult {
  uploaded: number
  matched: number
  stillPending: number
  perksGranted: number
}

export interface UploadOrderInput {
  order_number: string
  platform?: string
  // What was actually bought — powers a member's lifetime pairs/top-products
  // stats. Optional since a plain pasted order-number list (no spreadsheet)
  // can't carry this.
  items?: { product_name: string; quantity: number }[]
}

// Records the day's confirmed order numbers and flips matching pending
// submissions to valid, then grants the Shopify perk for every member with
// a valid order who doesn't have one yet — covers members matched just now
// AND anyone whose grant attempt failed on a previous run (self-healing).
// Shared by the bot-authenticated route and the admin-session route so
// there's exactly one implementation of this reconciliation logic.
export async function uploadGangOrderNumbers(
  supabase: SupabaseClient,
  orderNumbers: UploadOrderInput[],
  batchDate?: string,
): Promise<UploadOrdersResult> {
  const date = batchDate ?? new Date().toISOString().slice(0, 10)
  const rows = orderNumbers.map((o) => ({
    order_number: normalizeOrderNumber(o.order_number),
    platform: o.platform ?? null,
    batch_date: date,
  }))

  const { error: upsertErr } = await supabase.from('gang_valid_orders').upsert(rows, { onConflict: 'order_number' })
  if (upsertErr) throw new Error(upsertErr.message)

  const orderNumberList = rows.map((r) => r.order_number)

  // Replace (not append) each order's item rows, so re-uploading the same
  // day's file twice by mistake doesn't double-count pairs bought.
  const withItems = orderNumbers.filter((o) => o.items?.length)
  if (withItems.length) {
    const { error: delErr } = await supabase
      .from('gang_order_items')
      .delete()
      .in('order_number', withItems.map((o) => normalizeOrderNumber(o.order_number)))
    if (delErr) throw new Error(delErr.message)

    const itemRows = withItems.flatMap((o) =>
      (o.items ?? []).map((item) => ({
        order_number: normalizeOrderNumber(o.order_number),
        product_name: item.product_name.trim(),
        quantity: item.quantity,
      })),
    )
    if (itemRows.length) {
      const { error: itemErr } = await supabase.from('gang_order_items').insert(itemRows)
      if (itemErr) throw new Error(itemErr.message)
    }
  }
  // Snapshot BEFORE flipping: members who already had a valid order are
  // returning customers — their reward is a new lucky-draw ticket, never
  // a second set of first-timer codes.
  const { data: preValid } = await supabase
    .from('gang_order_submissions')
    .select('member_id')
    .eq('status', 'valid')
  const alreadyValidMembers = new Set((preValid ?? []).map((r) => r.member_id))

  const { data: matched, error: matchErr } = await supabase
    .from('gang_order_submissions')
    .update({ status: 'valid', verified_at: new Date().toISOString() })
    .eq('status', 'pending')
    .in('order_number', orderNumberList)
    .select('id, member_id')
  if (matchErr) throw new Error(matchErr.message)

  // Every freshly verified order gets its lucky-draw ticket number for
  // this month's draw.
  await assignTickets(supabase, (matched ?? []).map((m) => m.id))

  const { count: stillPending } = await supabase
    .from('gang_order_submissions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')

  // First-timers (their first-ever verified order is in this batch) get
  // their two personal codes: one-time RM14 free pair + lifetime 10%.
  const firstTimerIds = [...new Set(
    (matched ?? []).map((m) => m.member_id).filter((id) => !alreadyValidMembers.has(id)),
  )]

  let perksGranted = 0
  for (const memberId of firstTimerIds) {
    const codes = await grantFirstTimerCodes(supabase, memberId)
    if (codes?.lifetime_code || codes?.freepair_code) perksGranted++
  }

  // Self-heal: members verified on an earlier run whose grant failed then
  // (Shopify hiccup, email/phone conflict) still have null code columns —
  // retry a capped batch each upload so the backlog drains automatically.
  const RETRY_CAP = 25
  const { data: missingCodes } = await supabase
    .from('gang_members')
    .select('id')
    .or('freepair_code.is.null,lifetime_code.is.null,buy5_code.is.null')
  const attemptedThisRun = new Set(firstTimerIds)
  const validMembers = new Set([...alreadyValidMembers, ...(matched ?? []).map((m) => m.member_id)])
  const retryIds = (missingCodes ?? [])
    .map((m) => m.id)
    .filter((id) => validMembers.has(id) && !attemptedThisRun.has(id))
    .slice(0, RETRY_CAP)
  for (const memberId of retryIds) {
    const codes = await grantFirstTimerCodes(supabase, memberId)
    if (codes?.lifetime_code || codes?.freepair_code) perksGranted++
  }

  return { uploaded: rows.length, matched: matched?.length ?? 0, stillPending: stillPending ?? 0, perksGranted }
}

// Flips remaining pre-cutoff pending submissions to invalid — a deliberately
// separate, explicit action so a partial/staggered upload doesn't wrongly
// invalidate orders that just haven't had their platform's list uploaded yet.
export async function closeOutGangOrders(supabase: SupabaseClient, beforeDate?: string): Promise<number> {
  const cutoff = beforeDate ?? new Date().toISOString().slice(0, 10)
  const { data, error } = await supabase
    .from('gang_order_submissions')
    .update({ status: 'invalid' })
    .eq('status', 'pending')
    .lte('submitted_date', cutoff)
    .select('id')
  if (error) throw new Error(error.message)
  return data?.length ?? 0
}
