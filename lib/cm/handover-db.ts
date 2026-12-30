// Server only. Database side of the QR + spot-check handover: loads, round decisions and
// the closing result. The SQL functions (migration 20261215) do every write and check
// the agreement again; this file decides WHICH call to make.
import type { SupabaseClient } from '@supabase/supabase-js'
import { cmDbError } from './errors'
import { isCmEligible } from './eligibility'
import { classifyVariances } from './variance'
import { cmWhenLabel } from './day'
import { hashHandoverToken } from './handover-token'
import {
  cashAgrees, handoverState, mismatchedLines, readHandoverSettings, rmToSen, type HandoverState, type CashMode,
} from './handover-rules'
import type { EndResponse } from './client-types'
import type { HandoverLine } from './handover-view'
import { handoverLines } from './handover-view'

export interface CashIn { total_sen: number; breakdown?: Record<string, number> }
export interface OutgoingPayload {
  display: { product_id: string; counted: number }[]
  cash_counted: number
  cash_breakdown: Record<string, number>
  card_terminal_total: number
  keep_helper: boolean
}
export interface HandoverRow {
  id: string
  kiosk_id: string
  short_code: string
  shift_id: string
  outgoing_staff_id: string
  outgoing_payload: OutgoingPayload
  incoming_staff_id: string | null
  new_shift_id: string | null
  round_no: number
  recount_skus: string[]
  recount_cash: boolean
  ttl_minutes: number
  expires_at: string
  used_at: string | null
  cancelled_at: string | null
  is_test: boolean
}
export interface RoundRow {
  id: string
  handover_id: string
  round: number
  kind: 'spot' | 'recount'
  picked_skus: string[]
  cash_recount: boolean
  incoming_counts: { product_id: string; counted: number }[] | null
  incoming_cash: CashIn | null
  outgoing_counts: { product_id: string; counted: number }[] | null
  outgoing_cash: CashIn | null
  result: 'open' | 'match' | 'mismatch'
}

const HANDOVER_COLS = 'id, kiosk_id, short_code, shift_id, outgoing_staff_id, outgoing_payload, incoming_staff_id, new_shift_id, round_no, recount_skus, recount_cash, ttl_minutes, expires_at, used_at, cancelled_at, is_test'
const ROUND_COLS = 'id, handover_id, round, kind, picked_skus, cash_recount, incoming_counts, incoming_cash, outgoing_counts, outgoing_cash, result'

export async function handoverSettings(db: SupabaseClient) {
  const { data } = await db.from('settings').select('key, value')
    .in('key', ['cm_handover_token_minutes', 'cm_handover_spot_skus', 'cm_handover_cash_mode'])
  return readHandoverSettings((data ?? []) as { key: string; value: string | null }[])
}

// Every load is for one kiosk (cm_kiosks.id): a Sunway QR or code never opens a CM handover.
export async function loadHandoverByTokenHash(db: SupabaseClient, kiosk: string, token: string): Promise<HandoverRow | null> {
  const { data } = await db.from('cm_handover_tokens').select(HANDOVER_COLS).eq('kiosk_id', kiosk).eq('token_hash', hashHandoverToken(token)).maybeSingle()
  return (data as unknown as HandoverRow | null) ?? null
}

/** The open handover with this typed code (not used, not cancelled). Expiry is checked by the caller. */
export async function loadOpenHandoverByCode(db: SupabaseClient, kiosk: string, code: string): Promise<HandoverRow | null> {
  const { data } = await db.from('cm_handover_tokens').select(HANDOVER_COLS)
    .eq('kiosk_id', kiosk).eq('short_code', code).is('used_at', null).is('cancelled_at', null)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  return (data as unknown as HandoverRow | null) ?? null
}

export async function loadHandoverById(db: SupabaseClient, kiosk: string, id: string): Promise<HandoverRow | null> {
  const { data } = await db.from('cm_handover_tokens').select(HANDOVER_COLS).eq('kiosk_id', kiosk).eq('id', id).maybeSingle()
  return (data as unknown as HandoverRow | null) ?? null
}

export async function loadRound(db: SupabaseClient, handoverId: string, round: number): Promise<RoundRow | null> {
  const { data } = await db.from('cm_handover_checks').select(ROUND_COLS).eq('handover_id', handoverId).eq('round', round).maybeSingle()
  return (data as unknown as RoundRow | null) ?? null
}

export async function loadCurrentRound(db: SupabaseClient, h: HandoverRow): Promise<RoundRow | null> {
  if (h.round_no === 0) return null
  return loadRound(db, h.id, h.round_no)
}

export async function staffName(db: SupabaseClient, staffId: string | null): Promise<string | null> {
  if (!staffId) return null
  const { data } = await db.from('cm_staff').select('name').eq('id', staffId).maybeSingle()
  return data?.name ?? null
}

/** The live zone rows of a kiosk for a mode: active, eligible SKUs. Expected quantities stay on the server. */
export async function activeZoneRows(db: SupabaseClient, kiosk: string, isTest: boolean) {
  const table = isTest ? 'cm_test_stock_zones' : 'cm_stock_zones'
  const { data } = await db.from(table)
    .select('product_id, display_qty, active, products!inner(sku, name, category, image_url, is_active)')
    .eq('kiosk_id', kiosk).eq('active', true)
  type Row = { product_id: string; display_qty: number; products: { sku: string; name: string; category: string | null; image_url: string | null; is_active: boolean } }
  return ((data ?? []) as unknown as Row[])
    .filter((r) => r.products.is_active && isCmEligible(r.products.name, r.products.sku))
    .map((r) => ({
      product_id: r.product_id, expected: r.display_qty, sku: r.products.sku, name: r.products.name,
      category: r.products.category, image_url: r.products.image_url,
    }))
}

export function cashSenOf(cash: CashIn | null): number | null {
  return cash ? cash.total_sen : null
}

export function isExpired(h: HandoverRow, now = Date.now()): boolean {
  return Date.parse(h.expires_at) <= now
}

export function stateOf(h: HandoverRow, round: RoundRow | null): HandoverState {
  return handoverState({
    used: h.used_at !== null, cancelled: h.cancelled_at !== null, expired: h.used_at === null && isExpired(h),
    round: h.round_no, kind: round?.kind ?? null,
  })
}

/** Lines of a round as PT-facing rows: SKU, name, photo. No counts. */
export async function linesFor(db: SupabaseClient, kiosk: string, isTest: boolean, ids: string[]): Promise<HandoverLine[]> {
  const rows = await activeZoneRows(db, kiosk, isTest)
  return handoverLines(rows.map((r) => ({ product_id: r.product_id, sku: r.sku, name: r.name, category: r.category, image_url: r.image_url })), ids)
}

/**
 * Decides the next step for a round after a submission. Returns the outcome and, on a
 * mismatch, opens the next round through the SQL function. A RPC refusal (round changed,
 * already done, expired) is returned as `error` so the caller re-reads the state.
 */
export async function decideRound(db: SupabaseClient, h: HandoverRow, round: RoundRow):
  Promise<{ outcome: 'waiting' | 'checking' | 'recount' | 'done'; error?: string }> {
  const ref = new Map<string, number>()
  let referenceCash: number
  let incomingCashSen: number | null
  let picked = round.picked_skus
  let counted: Map<string, number>
  let referenceLines: Map<string, number>

  if (round.kind === 'spot') {
    if (!round.incoming_counts) return { outcome: 'checking' }
    for (const d of h.outgoing_payload.display) ref.set(d.product_id, d.counted)
    referenceLines = ref
    referenceCash = rmToSen(h.outgoing_payload.cash_counted)
    incomingCashSen = cashSenOf(round.incoming_cash)
  } else {
    if (!round.incoming_counts || !round.outgoing_counts) return { outcome: 'waiting' }
    for (const o of round.outgoing_counts) ref.set(o.product_id, o.counted)
    referenceLines = ref
    referenceCash = cashSenOf(round.outgoing_cash) ?? -1
    incomingCashSen = cashSenOf(round.incoming_cash)
  }
  counted = new Map((round.incoming_counts ?? []).map((c) => [c.product_id, c.counted]))

  const mismatch = mismatchedLines(picked, referenceLines, counted)
  const cashChecked = round.kind === 'spot' || round.cash_recount
  const cashOk = !cashChecked || cashAgrees(referenceCash, incomingCashSen)

  if (mismatch.length === 0 && cashOk) {
    const { error } = await db.rpc('cm_handover_complete', {
      p_kiosk: h.kiosk_id, p_handover_id: h.id, p_round: round.round, p_incoming_staff_id: h.incoming_staff_id,
    })
    if (error) return { outcome: 'waiting', error: error.message }
    return { outcome: 'done' }
  }

  // Spot: only the lines that differ, and cash if it differs. Recount: the same lines again.
  const nextSkus = round.kind === 'spot' ? mismatch : picked
  const nextCash = round.kind === 'spot' ? !cashOk : round.cash_recount
  const { error } = await db.rpc('cm_handover_mismatch', {
    p_kiosk: h.kiosk_id, p_handover_id: h.id, p_round: round.round, p_skus: nextSkus, p_cash: nextCash,
  })
  if (error) return { outcome: 'waiting', error: error.message }
  return { outcome: 'recount' }
}

/** The closing result for the outgoing PT, as the till has always shown after a submit. */
export async function closingResult(db: SupabaseClient, shiftId: string, ptName: string): Promise<EndResponse | null> {
  const { data: shift } = await db.from('cm_shifts')
    .select('id, kiosk_id, is_test, closing_day, cash_expected, cash_counted, card_expected, card_terminal_total, qr_total, cash_breakdown, business_day')
    .eq('id', shiftId).maybeSingle()
  if (!shift) return null
  const giftSets = await giftSetsFor(db, shift)
  const { data: counts } = await db.from('cm_shift_counts')
    .select('product_id, zone, expected, counted, variance, products(sku, name, category)')
    .eq('shift_id', shiftId)
  type CountRow = { product_id: string; zone: string; expected: number; counted: number; variance: number; products: { sku: string; name: string; category: string | null } }
  const rows = (counts ?? []) as unknown as CountRow[]
  const display = rows.filter((r) => r.zone === 'display')
  const classified = classifyVariances(display.map((r) => ({
    product_id: r.product_id, sku: r.products.sku, category: r.products.category ?? '', variance: r.variance,
  })))
  const back = rows.filter((r) => r.zone === 'back').map((r) => ({
    product_id: r.product_id, sku: r.products.sku, name: r.products.name, expected: r.expected, counted: r.counted, variance: r.variance,
  }))
  return {
    shift_id: shift.id,
    cash_expected: Number(shift.cash_expected ?? 0),
    cash_counted: Number(shift.cash_counted ?? 0),
    card_expected: Number(shift.card_expected ?? 0),
    card_terminal_total: Number(shift.card_terminal_total ?? 0),
    qr_total: Number(shift.qr_total ?? 0),
    when_label: cmWhenLabel(),
    pt_name: ptName,
    display: classified,
    back: back.sort((a, b) => a.sku.localeCompare(b.sku)),
    all_tally: classified.every((r) => r.variance === 0) && back.every((r) => r.variance === 0),
    is_test: Boolean(shift.is_test),
    cash_breakdown: (shift.cash_breakdown ?? undefined) as EndResponse['cash_breakdown'],
    business_day: shift.business_day,
    closed_day: Boolean(shift.closing_day),
    ...(giftSets == null ? {} : { gift_sets: giftSets }),
  }
}

/**
 * Gift sets sold, for the cash message: the whole business day when the day closed, else this
 * shift. Not voided. Null when the kiosk does not sell gift sets and none were sold (so the
 * message stays as it was). A read failure also gives null: the message never blocks the result.
 */
export async function giftSetsFor(
  db: SupabaseClient,
  shift: { id: string; kiosk_id: string; is_test: boolean; closing_day: boolean; business_day: string },
): Promise<number | null> {
  try {
    const { data: k } = await db.from('cm_kiosks').select('gift_set_enabled').eq('id', shift.kiosk_id).maybeSingle()
    let q = db.from('cm_sales').select('gift_sets').eq('kiosk_id', shift.kiosk_id).eq('is_test', Boolean(shift.is_test)).is('voided_at', null).gt('gift_sets', 0)
    q = shift.closing_day ? q.eq('business_day', shift.business_day) : q.eq('shift_id', shift.id)
    const { data, error } = await q
    if (error) return null
    const n = (data ?? []).reduce((s, r) => s + Number((r as { gift_sets: number }).gift_sets ?? 0), 0)
    return (k as { gift_set_enabled?: boolean } | null)?.gift_set_enabled || n > 0 ? n : null
  } catch {
    return null
  }
}

/** Maps a RPC error to the status and text a PT reads. */
export function rpcError(message: string, kiosk?: string) {
  return cmDbError(message, kiosk)
}

/** The codes that mean "the state moved under you": re-read the handover rather than fail. */
export const STALE_CODES = ['CM:ROUND_CHANGED', 'CM:ROUND_CLOSED', 'CM:HANDOVER_USED', 'CM:HANDOVER_CANCELLED', 'CM:HANDOVER_EXPIRED']
export const isStale = (message: string | undefined) => !!message && STALE_CODES.some((c) => message.includes(c))

export type { CashMode }
