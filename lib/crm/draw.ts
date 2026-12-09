// Monthly lucky draw. Winners are picked with Node's cryptographic RNG and committed by crm_commit_draw
// in one locked transaction. Gift socks are recorded in crm_draw_winners ONLY: this file never touches
// products, location_stock, stock_transfers or any Office (HQ) stock.
import { randomInt } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllCrm } from './paging'
import { logAdmin } from './admin-log'
import { DRAW_SETTING_KEYS, parseDrawSettings, type DrawSettings } from './config'
import { drawRunDecision, eligibleEntrants, mytMonth, pickWinners, type DrawMember } from './rules'

export class DrawError extends Error {
  constructor(public code: 'bad_month' | 'future_month' | 'exists' | 'not_eligible', message: string) { super(message) }
}

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

export async function loadDrawSettings(db: SupabaseClient): Promise<DrawSettings> {
  const { data } = await db.from('settings').select('key, value').in('key', [...DRAW_SETTING_KEYS])
  return parseDrawSettings((data ?? []) as { key: string; value: string | null }[])
}

/** Everyone who has ever been selected in any draw. They are never picked again. */
async function everWinnerIds(db: SupabaseClient): Promise<Set<string>> {
  const rows = await fetchAllCrm<{ member_id: string }>((from, to) =>
    db.from('crm_draw_winners').select('member_id').order('id').range(from, to))
  return new Set(rows.map((r) => r.member_id))
}

/** The entrants for a month, computed the same way the draw will compute them. */
export async function drawEntrants(db: SupabaseClient, month: string): Promise<string[]> {
  if (!MONTH_PATTERN.test(month)) throw new DrawError('bad_month', 'Pick a month like 2026-12.')
  const members = await fetchAllCrm<DrawMember>((from, to) =>
    db.from('crm_members')
      .select('id, created_at, lucky_draw_opt_in, anonymised_at')
      .eq('lucky_draw_opt_in', true)
      .is('anonymised_at', null)
      .order('id')
      .range(from, to))
  return eligibleEntrants(members, month, await everWinnerIds(db))
}

export interface DrawResult {
  draw_id: string
  attempt: number
  month: string
  entrants: number
  winners: { member_id: string; position: number }[]
  pairs_per_winner: number
}

export async function runDraw(
  db: SupabaseClient,
  input: { month: string; reason: string | null; actorId: string },
  rng: (max: number) => number = (max) => randomInt(max),
  now: Date = new Date(),
): Promise<DrawResult> {
  const { month, reason, actorId } = input
  if (!MONTH_PATTERN.test(month)) throw new DrawError('bad_month', 'Pick a month like 2026-12.')
  if (month > mytMonth(now)) throw new DrawError('future_month', 'A draw cannot run for a month that has not started yet.')

  const { data: active } = await db.from('crm_draws').select('id, attempt').eq('draw_month', month).is('superseded_at', null).maybeSingle()
  const decision = drawRunDecision({ activeExists: Boolean(active), reason })
  if (decision === 'refuse_exists') {
    throw new DrawError('exists', 'This month has already been drawn. To draw again, give a reason.')
  }

  const settings = await loadDrawSettings(db)
  const entrantIds = await drawEntrants(db, month)
  const picked = pickWinners(entrantIds, settings.winners, rng)

  const { data, error } = await db.rpc('crm_commit_draw', {
    p_month: month,
    p_winners: picked,
    p_entrant_count: entrantIds.length,
    p_winners_requested: settings.winners,
    p_pairs: settings.pairs,
    p_actor: actorId,
    p_reason: decision === 'redraw' ? reason!.trim() : null,
  })
  if (error) {
    if (/CRM:DRAW_EXISTS/.test(error.message)) throw new DrawError('exists', 'This month has already been drawn. To draw again, give a reason.')
    if (/CRM:NOT_ELIGIBLE/.test(error.message)) throw new DrawError('not_eligible', 'A selected member is no longer eligible. Nothing was saved. Try again.')
    throw new Error(error.message)
  }
  const res = data as { draw_id: string; attempt: number }
  await logAdmin(db, actorId, decision === 'redraw' ? 'draw.redraw' : 'draw.run', 'draw', res.draw_id,
    `${month} attempt ${res.attempt}, ${entrantIds.length} entrants, ${picked.length} winners${decision === 'redraw' ? `, reason: ${reason!.trim()}` : ''}`)
  return {
    draw_id: res.draw_id,
    attempt: res.attempt,
    month,
    entrants: entrantIds.length,
    winners: picked.map((member_id, i) => ({ member_id, position: i + 1 })),
    pairs_per_winner: settings.pairs,
  }
}

/** Tick a winner's contact and gift handover. Setting a tick records the date and who; clearing it removes both. */
export async function updateWinner(
  db: SupabaseClient,
  winnerId: string,
  actorId: string,
  patch: { contacted?: boolean; contacted_note?: string | null; gift_handed?: boolean; gift_note?: string | null },
  now: Date = new Date(),
): Promise<void> {
  const iso = now.toISOString()
  const row: Record<string, unknown> = {}
  if (patch.contacted !== undefined) {
    row.contacted_at = patch.contacted ? iso : null
    row.contacted_by = patch.contacted ? actorId : null
  }
  if (patch.contacted_note !== undefined) row.contacted_note = patch.contacted_note
  if (patch.gift_handed !== undefined) {
    row.gift_handed_at = patch.gift_handed ? iso : null
    row.gift_by = patch.gift_handed ? actorId : null
  }
  if (patch.gift_note !== undefined) row.gift_note = patch.gift_note
  if (!Object.keys(row).length) return
  const { error } = await db.from('crm_draw_winners').update(row).eq('id', winnerId)
  if (error) throw new Error(error.message)
  await logAdmin(db, actorId, 'winner.update', 'draw_winner', winnerId, `fields: ${Object.keys(row).join(', ')}`)
}
