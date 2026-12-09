// Xocks Card rules that are pure: no database, no network, no randomness unless passed in.
// Everything money- or identity-related is decided here and pinned by scripts/test-crm.ts.

export const DAY_MS = 86_400_000
const MYT = 'Asia/Kuala_Lumpur'

/** The moment a voucher stops being valid: registration + N days. */
export function expiresAt(registeredAt: Date, days: number): Date {
  return new Date(registeredAt.getTime() + days * DAY_MS)
}

/** Calendar month in Malaysian time, as YYYY-MM. */
export function mytMonth(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: MYT, year: 'numeric', month: '2-digit' }).formatToParts(at)
  const y = parts.find((p) => p.type === 'year')?.value
  const m = parts.find((p) => p.type === 'month')?.value
  return `${y}-${m}`
}

export interface VoucherState {
  redeemed_at: string | null
  redeemed_channel: string | null
  shopify_status: 'pending' | 'active' | 'failed'
  valid_until: string
  expired_at?: string | null
}

export type VoucherStatus =
  | 'active' | 'redeemed_online' | 'redeemed_cm' | 'redeemed_other' | 'expired' | 'shopify_pending' | 'shopify_failed'

/** One status per voucher, for the admin lists and the funnel. Redeemed wins over expired. */
export function voucherStatus(v: VoucherState, now: Date): VoucherStatus {
  if (v.redeemed_at) {
    if (v.redeemed_channel === 'cm') return 'redeemed_cm'
    if (v.redeemed_channel === 'online') return 'redeemed_online'
    return 'redeemed_other'
  }
  if (v.shopify_status === 'failed') return 'shopify_failed'
  if (v.shopify_status === 'pending') return 'shopify_pending'
  if (v.expired_at || new Date(v.valid_until).getTime() <= now.getTime()) return 'expired'
  return 'active'
}

export interface IdentityRow { id: string; whatsapp: string | null; email: string | null }
export type IdentityMatch =
  | { kind: 'none' }
  | { kind: 'match'; memberId: string; viaWhatsapp: boolean; conflictingMemberIds: string[] }

/**
 * One card per WhatsApp AND one per email. Anything already registered under either is "the same person".
 * Returns the member to show. If the two identifiers point at different members, the WhatsApp match wins
 * and the other id is reported so an admin flag can be raised.
 */
export function classifyIdentity(rows: IdentityRow[], whatsapp: string, email: string): IdentityMatch {
  if (!rows.length) return { kind: 'none' }
  const byWa = rows.find((r) => r.whatsapp === whatsapp)
  const primary = byWa ?? rows.find((r) => r.email === email) ?? rows[0]
  const conflicting = rows.filter((r) => r.id !== primary.id).map((r) => r.id)
  return { kind: 'match', memberId: primary.id, viaWhatsapp: Boolean(byWa), conflictingMemberIds: conflicting }
}

export interface RedemptionState { redeemed_at: string | null; redeemed_channel: string | null; redeemed_order_id: string | null }
export type RedemptionOutcome = 'record' | 'already_recorded' | 'conflict'

/**
 * First channel wins. Used by the online webhook (the CM function enforces the same rule in SQL):
 *  - unused voucher            -> record it
 *  - used by this same order    -> already recorded (webhook retry), do nothing
 *  - used by anything else      -> conflict: flag it, never overwrite the first redemption
 */
export function redemptionOutcome(v: RedemptionState, orderId: string): RedemptionOutcome {
  if (!v.redeemed_at) return 'record'
  if (v.redeemed_order_id === orderId) return 'already_recorded'
  return 'conflict'
}

/**
 * Central Market till: is this sale allowed to mark a real voucher, or is it a test sale?
 * Test PTs sell with the Xocks Card flow, but the real voucher is never marked and Shopify is never called.
 */
export function cmMarkDecision(input: { isTest: boolean; hasVoucher: boolean }): 'mark' | 'simulate' | 'none' {
  if (!input.hasVoucher) return 'none'
  return input.isTest ? 'simulate' : 'mark'
}

export interface DrawMember {
  id: string
  created_at: string
  lucky_draw_opt_in: boolean
  anonymised_at: string | null
}

/** Entrants for a MYT calendar month: joined that month, opted in, not anonymised, never a winner before. */
export function eligibleEntrants(members: DrawMember[], month: string, everWinnerIds: ReadonlySet<string>): string[] {
  return members
    .filter((m) => m.lucky_draw_opt_in && !m.anonymised_at && mytMonth(new Date(m.created_at)) === month && !everWinnerIds.has(m.id))
    .map((m) => m.id)
}

/** Random pick without replacement (Fisher–Yates on a copy). rng(max) must return an integer in [0, max). */
export function pickWinners(ids: string[], n: number, rng: (max: number) => number): string[] {
  const pool = [...ids]
  const picked: string[] = []
  while (pool.length && picked.length < n) {
    const j = rng(pool.length)
    picked.push(pool[j])
    pool[j] = pool[pool.length - 1]
    pool.pop()
  }
  return picked
}

/**
 * Run-once rule. No active draw for the month: run it. An active one exists: refuse, unless this is a
 * redraw with a reason, which supersedes the old result (kept on record).
 */
export function drawRunDecision(input: { activeExists: boolean; reason: string | null }): 'run' | 'refuse_exists' | 'redraw' {
  if (!input.activeExists) return 'run'
  if (!input.reason || !input.reason.trim()) return 'refuse_exists'
  return 'redraw'
}

/** Successful new registrations per IP in the window: allowed while the count is below the cap. */
export function underCap(count: number, cap: number): boolean {
  return count < cap
}

export interface FunnelMember {
  created_at: string
  source_store_id: string | null
  voucher: VoucherState | null
}
export interface FunnelRow { registrations: number; codes: number; redeemed_online: number; redeemed_cm: number; expired: number }
export interface Funnel {
  months: ({ month: string; scans: number } & FunnelRow)[]
  stores: ({ store_id: string | null } & FunnelRow)[]
}

const emptyRow = (): FunnelRow => ({ registrations: 0, codes: 0, redeemed_online: 0, redeemed_cm: 0, expired: 0 })

/**
 * Scans → registrations → codes → redeemed online / CM → expired. Months come from the MYT calendar.
 * A code counts as issued once its Shopify code is active. A redeemed voucher is never also counted as expired.
 */
export function buildFunnel(members: FunnelMember[], scans: { scanned_at: string }[], now: Date): Funnel {
  const months = new Map<string, { month: string; scans: number } & FunnelRow>()
  const stores = new Map<string | null, FunnelRow>()
  const monthRow = (m: string) => {
    if (!months.has(m)) months.set(m, { month: m, scans: 0, ...emptyRow() })
    return months.get(m)!
  }
  for (const s of scans) monthRow(mytMonth(new Date(s.scanned_at))).scans++
  for (const m of members) {
    const key = mytMonth(new Date(m.created_at))
    const row = monthRow(key)
    const storeRow = stores.get(m.source_store_id) ?? emptyRow()
    stores.set(m.source_store_id, storeRow)
    const add = (k: keyof FunnelRow) => { row[k]++; storeRow[k]++ }
    add('registrations')
    if (!m.voucher) continue
    if (m.voucher.shopify_status === 'active') add('codes')
    const st = voucherStatus(m.voucher, now)
    if (st === 'redeemed_online') add('redeemed_online')
    if (st === 'redeemed_cm') add('redeemed_cm')
    if (st === 'expired') add('expired')
  }
  return {
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    stores: [...stores.entries()].map(([store_id, r]) => ({ store_id, ...r })),
  }
}
