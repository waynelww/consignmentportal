// Central Market PT pay calculator. PURE: no database, no network, no clock.
// Every rule is in docs/OPERATOR_HANDBOOK.md ("CM PT pay"); the numbers are in
// lib/cm/pt-pay-config.ts. Money is added up in sen (integers) and only turned
// back into RM (2 decimals) at the end, so totals are exact.

import {
  BASE_PAY_PER_HOUR, COMMISSION_TIERS, FULL_DAY_HOURS, PAY_WEEK_START_DOW, PT_SHIFTS,
  PT_TZ_OFFSET_HOURS, shiftHours, type DayKind, type PtSalesSource, type PtShift,
} from './pt-pay-config'

/** h = UTC hour start, ISO "YYYY-MM-DDTHH:00:00Z"; src = where that hour's sales came from (cached per week). */
export type HourlySale = { h: string; s: number; src?: PtSalesSource }
export type RosterSlot = { business_day: string; shift: PtShift; staff_id: string | null; note?: string | null }
export type PtStaff = { id: string; name: string; bank_name?: string | null; bank_account_no?: string | null; active?: boolean }

export type PayLine = {
  business_day: string
  shift: PtShift
  staff_id: string
  staff_name: string
  hours: number | null
  sales: number
  base_pay: number | null
  commission: number
  commission_tier: 0 | 20 | 50 | 100
  pay: number | null
  full_day: boolean
  note: string
  /** The kiosk the shift was at (cm_kiosks.id) and its short label (CM, Sunway). Missing = Central Market. */
  kiosk_id?: string
  kiosk?: string
}

export type PayFlag =
  | { kind: 'no_pt'; business_day: string; shift: PtShift; sales: number }
  | { kind: 'zero_sales'; business_day: string; shift: PtShift; staff_id: string; staff_name: string }
  | { kind: 'missing_bank'; staff_id: string; staff_name: string }
  | { kind: 'inactive_pt'; staff_id: string; staff_name: string }
  | { kind: 'unknown_pt'; business_day: string; shift: PtShift; staff_id: string }
  | { kind: 'outside_hours'; business_day: string; sales: number }
  | { kind: 'till_no_sales'; business_day: string }
  | { kind: 'shopify_after_till'; business_day: string; sales: number }
  | { kind: 'shopify_check_failed'; message: string }
  | { kind: 'two_kiosks'; business_day: string; shift: PtShift; staff_id: string; staff_name: string }

export type SlotView = {
  shift: PtShift
  start: number
  end: number
  sales: number
  staff_id: string | null
  staff_name: string | null
  tier: 0 | 20 | 50 | 100
}
export type DayView = { business_day: string; kind: DayKind; overlap_sales: number; outside_sales: number; slots: SlotView[]; kiosk_id?: string; kiosk?: string }
/** A flag with the kiosk it is about (short label), when it is about one. */
export type KioskFlag = PayFlag & { kiosk?: string }

export type PtTotal = { staff_id: string; staff_name: string; shifts: number; hours: number; sales: number; commission: number; pay: number }

export type WeekResult = {
  week_start: string
  week_end: string
  days: DayView[]
  lines: PayLine[]
  flags: PayFlag[]
  per_pt: PtTotal[]
  total_pay: number
  total_sales: number
  total_commission: number
  unassigned_sales: number
}

// ── Dates (YYYY-MM-DD, calendar days in MYT) ────────────────────────────────
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const dayOfWeek = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay()
export const dayKind = (day: string): DayKind => {
  const w = dayOfWeek(day)
  return w === 0 || w === 6 ? 'weekend' : 'weekday'
}
export const isThursday = (day: string): boolean => isDay(day) && dayOfWeek(day) === PAY_WEEK_START_DOW
/** The Thursday on or before `day`. */
export function weekStartOf(day: string): string {
  const back = (dayOfWeek(day) - PAY_WEEK_START_DOW + 7) % 7
  return addDays(day, -back)
}
export const weekDays = (weekStart: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
/** Today's date in MYT for a given instant. */
export const mytDay = (at: Date): string => new Date(at.getTime() + PT_TZ_OFFSET_HOURS * 3600_000).toISOString().slice(0, 10)
/**
 * The most recent pay week whose Wednesday evening shift has ended (22:00 MYT).
 * Used by the cron, which runs Wednesday 22:10 MYT.
 */
export function lastFinishedWeek(at: Date): string {
  const myt = new Date(at.getTime() + PT_TZ_OFFSET_HOURS * 3600_000)
  const today = myt.toISOString().slice(0, 10)
  const thisWeek = weekStartOf(today)
  const wedEnd = addDays(thisWeek, 6)
  // This week has finished only once Wednesday 22:00 MYT has passed.
  if (today === wedEnd && myt.getUTCHours() >= PT_SHIFTS.weekday.evening.end) return thisWeek
  return addDays(thisWeek, -7)
}

// ── Money ───────────────────────────────────────────────────────────────────
const sen = (rm: number): number => Math.round(rm * 100)
const rm = (s: number): number => s / 100

export function commissionFor(salesRm: number): 0 | 20 | 50 | 100 {
  const s = sen(salesRm)
  for (const t of COMMISSION_TIERS) if (s >= sen(t.minSales)) return t.bonus
  return 0
}
export const incentiveNote = (tier: number): string => (tier > 0 ? `${tier} incentive` : '')

// ── Hourly sales → MYT day / hour buckets (in sen) ──────────────────────────
/** Parse a Shopify hour stamp. No zone given = UTC (ShopifyQL hours come back in UTC). */
export function parseHour(h: string): Date | null {
  if (typeof h !== 'string' || !h) return null
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(h) ? h : `${h.replace(' ', 'T')}Z`
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}
export function bucketByMytHour(hourly: HourlySale[]): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const row of hourly) {
    const d = parseHour(row.h)
    if (!d) continue
    const myt = new Date(d.getTime() + PT_TZ_OFFSET_HOURS * 3600_000)
    const day = myt.toISOString().slice(0, 10)
    const hour = myt.getUTCHours()
    if (!out.has(day)) out.set(day, Array(24).fill(0))
    out.get(day)![hour] += sen(Number(row.s) || 0)
  }
  return out
}

/**
 * Each shift's sales for one day, in sen. Weekend overlap hours (in both shifts)
 * are added together and split 50/50; an odd sen goes to the morning shift so
 * the two halves always add back to the overlap exactly.
 */
export function shiftSalesSen(hours: number[], kind: DayKind): { morning: number; evening: number; overlap: number; outside: number } {
  const m = PT_SHIFTS[kind].morning
  const e = PT_SHIFTS[kind].evening
  let morning = 0, evening = 0, overlap = 0, outside = 0
  for (let h = 0; h < 24; h++) {
    const v = hours[h] ?? 0
    const inM = h >= m.start && h < m.end
    const inE = h >= e.start && h < e.end
    if (inM && inE) overlap += v
    else if (inM) morning += v
    else if (inE) evening += v
    else outside += v
  }
  const eveningHalf = Math.floor(overlap / 2)
  return { morning: morning + (overlap - eveningHalf), evening: evening + eveningHalf, overlap, outside }
}

// ── The week ────────────────────────────────────────────────────────────────
export function computeWeek(input: { weekStart: string; hourly: HourlySale[]; roster: RosterSlot[]; staff: PtStaff[]; sourceFlags?: PayFlag[] }): WeekResult {
  const { weekStart } = input
  if (!isThursday(weekStart)) throw new Error('Pay week must start on a Thursday')
  const days = weekDays(weekStart)
  const buckets = bucketByMytHour(input.hourly)
  const staffById = new Map(input.staff.map((s) => [s.id, s]))
  const rosterMap = new Map(input.roster.map((r) => [`${r.business_day}|${r.shift}`, r]))

  const dayViews: DayView[] = []
  const lines: PayLine[] = []
  // Source flags (no till sales, sales still on Shopify, …) go first: they matter most.
  const flags: PayFlag[] = [...(input.sourceFlags ?? [])]
  let totalSalesSen = 0
  let unassignedSen = 0

  for (const day of days) {
    const kind = dayKind(day)
    const split = shiftSalesSen(buckets.get(day) ?? Array(24).fill(0), kind)
    totalSalesSen += split.morning + split.evening + split.outside
    if (split.outside > 0) {
      unassignedSen += split.outside
      flags.push({ kind: 'outside_hours', business_day: day, sales: rm(split.outside) })
    }
    const slotSen: Record<PtShift, number> = { morning: split.morning, evening: split.evening }

    const who: Record<PtShift, PtStaff | null> = { morning: null, evening: null }
    for (const shift of ['morning', 'evening'] as PtShift[]) {
      const r = rosterMap.get(`${day}|${shift}`)
      if (!r?.staff_id) continue
      const s = staffById.get(r.staff_id)
      if (!s) { flags.push({ kind: 'unknown_pt', business_day: day, shift, staff_id: r.staff_id }); continue }
      who[shift] = s
    }

    dayViews.push({
      business_day: day, kind, overlap_sales: rm(split.overlap), outside_sales: rm(split.outside),
      slots: (['morning', 'evening'] as PtShift[]).map((shift) => ({
        shift, start: PT_SHIFTS[kind][shift].start, end: PT_SHIFTS[kind][shift].end, sales: rm(slotSen[shift]),
        staff_id: who[shift]?.id ?? null, staff_name: who[shift]?.name ?? null, tier: commissionFor(rm(slotSen[shift])),
      })),
    })

    for (const shift of ['morning', 'evening'] as PtShift[]) {
      if (!who[shift] && slotSen[shift] > 0) {
        unassignedSen += slotSen[shift]
        flags.push({ kind: 'no_pt', business_day: day, shift, sales: rm(slotSen[shift]) })
      }
      if (who[shift] && slotSen[shift] === 0) {
        flags.push({ kind: 'zero_sales', business_day: day, shift, staff_id: who[shift]!.id, staff_name: who[shift]!.name })
      }
    }

    const fullDay = who.morning && who.evening && who.morning.id === who.evening.id
    if (fullDay) {
      const p = who.morning!
      const mTier = commissionFor(rm(slotSen.morning))
      const eTier = commissionFor(rm(slotSen.evening))
      const baseSen = sen(FULL_DAY_HOURS * BASE_PAY_PER_HOUR)
      lines.push({
        business_day: day, shift: 'morning', staff_id: p.id, staff_name: p.name, hours: FULL_DAY_HOURS,
        sales: rm(slotSen.morning), base_pay: rm(baseSen), commission: mTier, commission_tier: mTier,
        pay: rm(baseSen + sen(mTier) + sen(eTier)), full_day: true, note: incentiveNote(mTier),
      })
      lines.push({
        business_day: day, shift: 'evening', staff_id: p.id, staff_name: p.name, hours: null,
        sales: rm(slotSen.evening), base_pay: null, commission: eTier, commission_tier: eTier,
        pay: null, full_day: true, note: incentiveNote(eTier),
      })
    } else {
      for (const shift of ['morning', 'evening'] as PtShift[]) {
        const p = who[shift]
        if (!p) continue
        const hours = shiftHours(kind, shift)
        const tier = commissionFor(rm(slotSen[shift]))
        const baseSen = sen(hours * BASE_PAY_PER_HOUR)
        lines.push({
          business_day: day, shift, staff_id: p.id, staff_name: p.name, hours, sales: rm(slotSen[shift]),
          base_pay: rm(baseSen), commission: tier, commission_tier: tier, pay: rm(baseSen + sen(tier)),
          full_day: false, note: incentiveNote(tier),
        })
      }
    }
  }

  const perPt = perPtTotals(lines)
  flags.push(...staffFlags(perPt, staffById))

  return {
    week_start: weekStart,
    week_end: addDays(weekStart, 6),
    days: dayViews,
    lines,
    flags,
    per_pt: perPt,
    total_pay: rm(perPt.reduce((s, p) => s + sen(p.pay), 0)),
    total_sales: rm(totalSalesSen),
    total_commission: rm(perPt.reduce((s, p) => s + sen(p.commission), 0)),
    unassigned_sales: rm(unassignedSen),
  }
}

// Per-PT totals, in first-worked order.
function perPtTotals(lines: PayLine[]): PtTotal[] {
  const per = new Map<string, { t: PtTotal; paySen: number; salesSen: number; commSen: number }>()
  for (const l of lines) {
    if (!per.has(l.staff_id)) per.set(l.staff_id, { t: { staff_id: l.staff_id, staff_name: l.staff_name, shifts: 0, hours: 0, sales: 0, commission: 0, pay: 0 }, paySen: 0, salesSen: 0, commSen: 0 })
    const e = per.get(l.staff_id)!
    e.t.shifts += 1
    e.t.hours += l.hours ?? 0
    e.salesSen += sen(l.sales)
    e.commSen += sen(l.commission)
    e.paySen += sen(l.pay ?? 0)
  }
  return [...per.values()].map((e) => ({ ...e.t, sales: rm(e.salesSen), commission: rm(e.commSen), pay: rm(e.paySen) }))
}

function staffFlags(perPt: PtTotal[], staffById: Map<string, PtStaff>): PayFlag[] {
  const flags: PayFlag[] = []
  for (const p of perPt) {
    const s = staffById.get(p.staff_id)
    if (!s?.bank_name?.trim() || !s?.bank_account_no?.trim()) flags.push({ kind: 'missing_bank', staff_id: p.staff_id, staff_name: p.staff_name })
    if (s && s.active === false) flags.push({ kind: 'inactive_pt', staff_id: p.staff_id, staff_name: p.staff_name })
  }
  return flags
}

/**
 * One pay week across kiosks. Each kiosk's week is computed on its own (its own sales, roster,
 * shifts, overlap split and tiers, reset per shift per kiosk); this joins them: every day,
 * line and kiosk flag is labelled with its kiosk, the per-PT totals and the bank/inactive flags
 * are worked out once over all lines (one payout per PT per week), and a PT rostered on the same
 * shift at two kiosks is flagged.
 */
export function combineKioskWeeks(
  parts: { kiosk_id: string; kiosk: string; result: WeekResult }[],
  staff: PtStaff[],
): Omit<WeekResult, 'flags'> & { flags: KioskFlag[] } {
  if (!parts.length) throw new Error('No kiosk to pay')
  const staffById = new Map(staff.map((s) => [s.id, s]))
  const lines: PayLine[] = []
  const days: DayView[] = []
  const flags: KioskFlag[] = []
  let totalSalesSen = 0
  let unassignedSen = 0
  for (const p of parts) {
    lines.push(...p.result.lines.map((l) => ({ ...l, kiosk_id: p.kiosk_id, kiosk: p.kiosk })))
    days.push(...p.result.days.map((d) => ({ ...d, kiosk_id: p.kiosk_id, kiosk: p.kiosk })))
    for (const f of p.result.flags) if (f.kind !== 'missing_bank' && f.kind !== 'inactive_pt') flags.push({ ...f, kiosk: p.kiosk })
    totalSalesSen += sen(p.result.total_sales)
    unassignedSen += sen(p.result.unassigned_sales)
  }
  const seen = new Map<string, PayLine>()
  for (const l of lines) {
    const key = `${l.business_day}|${l.shift}|${l.staff_id}`
    const other = seen.get(key)
    if (other && other.kiosk_id !== l.kiosk_id) flags.push({ kind: 'two_kiosks', business_day: l.business_day, shift: l.shift, staff_id: l.staff_id, staff_name: l.staff_name })
    else seen.set(key, l)
  }
  lines.sort((a, b) => a.business_day.localeCompare(b.business_day) || (a.shift === b.shift ? 0 : a.shift === 'morning' ? -1 : 1))
  const perPt = perPtTotals(lines)
  flags.push(...staffFlags(perPt, staffById))
  return {
    week_start: parts[0].result.week_start,
    week_end: parts[0].result.week_end,
    days,
    lines,
    flags,
    per_pt: perPt,
    total_pay: rm(perPt.reduce((s, p) => s + sen(p.pay), 0)),
    total_sales: rm(totalSalesSen),
    total_commission: rm(perPt.reduce((s, p) => s + sen(p.commission), 0)),
    unassigned_sales: rm(unassignedSen),
  }
}

// ── Payout list, masking, CSV ───────────────────────────────────────────────
export type PayoutRow = { staff_id: string; name: string; bank_name: string; bank_account_no: string; total: number }
export function payoutList(perPt: PtTotal[], staff: PtStaff[]): PayoutRow[] {
  const byId = new Map(staff.map((s) => [s.id, s]))
  return perPt.map((p) => ({
    staff_id: p.staff_id,
    name: byId.get(p.staff_id)?.name ?? p.staff_name,
    bank_name: byId.get(p.staff_id)?.bank_name?.trim() ?? '',
    bank_account_no: byId.get(p.staff_id)?.bank_account_no?.trim() ?? '',
    total: p.pay,
  }))
}

/** Lists show only the last 4 digits. Full numbers only on the payout list and export. */
export function maskAccount(no: string | null | undefined): string {
  const s = (no ?? '').replace(/\s+/g, '')
  if (!s) return ''
  return s.length <= 4 ? `•••• ${s}` : `•••• ${s.slice(-4)}`
}

const FLAG_TEXT: Record<PayFlag['kind'], string> = {
  no_pt: 'Sales with no PT rostered',
  zero_sales: 'RM0 sales (base pay still paid)',
  missing_bank: 'Missing bank details',
  inactive_pt: 'PT is marked inactive',
  unknown_pt: 'Rostered PT not found',
  outside_hours: 'Sales outside shift hours (not on any shift)',
  till_no_sales: 'No XCMS till sales at all on this day',
  shopify_after_till: 'Shopify POS sales at Central Market (Kiosk) after the till switch: someone may still be ringing sales on Shopify (not counted)',
  shopify_check_failed: 'Could not check Shopify for sales still rung there',
  two_kiosks: 'PT is rostered at two kiosks on the same shift',
}
export const flagText = (f: PayFlag): string => FLAG_TEXT[f.kind]

export const weekLabel = (weekStart: string): string => {
  const f = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`
  return `${f(weekStart)} - ${f(addDays(weekStart, 6))}`
}
