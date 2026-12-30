// CM PT pay: database + outside services (Shopify read, Google Sheets write).
// Server only, service-role client. Admin pages and the cron call these.
// Bank account numbers are never logged.

import type { SupabaseClient } from '@supabase/supabase-js'
import { CM_TILL_START, kioskSourceFor, type PtShift } from './pt-pay-config'

const CM_TILL_START_TEXT = CM_TILL_START
import {
  addDays, combineKioskWeeks, computeWeek, isThursday, payoutList, weekDays, weekLabel,
  type HourlySale, type KioskFlag, type PayLine, type PtStaff, type RosterSlot, type WeekResult,
} from './pt-pay'
import { loadKiosks, type KioskRow } from './kiosk-db'
import { kioskShort } from './kiosks'
import { fetchShopifySales, PtSalesError } from './pt-pay-shopify'
import {
  mergeSources, salesSourceText, suggestRoster, tillToHourly,
  type DaySource, type ShopifyFetch, type SignIn, type Suggestion, type TillSaleRow,
} from './pt-pay-sources'
import {
  IMPORT_READ_RANGES, IMPORT_READ_START_COLS, WRITE_READ_RANGES, WRITE_READ_START_COLS,
  mergeRanges, nameKey, parseImport, planWrite, ptSheetId, tabRange, verifyWrite, type ImportRow,
} from './pt-pay-sheet'
import { batchGetValues, batchUpdateValues } from '@/lib/google/sheets'

export type PayWeekRow = {
  id: string
  week_start: string
  week_end: string
  status: 'draft' | 'approved'
  approved_by: string | null
  approved_at: string | null
  sales_source_note: string
  hourly_sales: HourlySale[]
  sales_fetched_at: string | null
  totals: Partial<WeekTotals>
  calculated_at: string | null
  calculated_by: string | null
  sheet_written_at: string | null
  sheet_written_by: string | null
  sheet_summary: { label_row: number; rows: number; label: string } | null
  created_at: string
  updated_at: string
}
export type WeekTotals = Pick<WeekResult, 'days' | 'per_pt' | 'total_pay' | 'total_sales' | 'total_commission' | 'unassigned_sales'> & {
  flags: KioskFlag[]
  /** Central Market's source per day (Shopify POS before CM_TILL_START, XCMS till from it). */
  day_sources?: DaySource[]
  /** Every kiosk's source per day (weeks calculated since kiosks). */
  kiosk_sources?: { kiosk: string; day_sources: DaySource[] }[]
  payout?: { staff_id: string; name: string; bank_name: string; bank_account_no: string; total: number }[]
}

const WEEK_COLS = 'id, week_start, week_end, status, approved_by, approved_at, sales_source_note, hourly_sales, sales_fetched_at, totals, calculated_at, calculated_by, sheet_written_at, sheet_written_by, sheet_summary, created_at, updated_at'
const STAFF_COLS = 'id, name, phone, active, is_test, bank_name, bank_account_no'

export async function loadStaff(db: SupabaseClient): Promise<(PtStaff & { phone: string | null; is_test: boolean })[]> {
  const { data, error } = await db.from('cm_staff').select(STAFF_COLS).order('name').order('id')
  if (error) throw error
  return (data ?? []).map((s) => ({ ...s, is_test: Boolean(s.is_test) })) as (PtStaff & { phone: string | null; is_test: boolean })[]
}

/** A kiosk's roster for the week (each kiosk has its own). */
export async function loadRoster(db: SupabaseClient, weekStart: string, kioskId: string): Promise<(RosterSlot & { note: string })[]> {
  const { data, error } = await db.from('cm_pt_roster').select('business_day, shift, staff_id, note')
    .eq('kiosk_id', kioskId).gte('business_day', weekStart).lte('business_day', addDays(weekStart, 6))
  if (error) throw error
  return (data ?? []) as (RosterSlot & { note: string })[]
}

export async function loadWeek(db: SupabaseClient, weekStart: string): Promise<PayWeekRow | null> {
  const { data, error } = await db.from('cm_pay_weeks').select(WEEK_COLS).eq('week_start', weekStart).maybeSingle()
  if (error) throw error
  return data as PayWeekRow | null
}

export async function loadLines(db: SupabaseClient, weekId: string): Promise<PayLine[]> {
  const { data, error } = await db.from('cm_pay_lines')
    .select('business_day, shift, staff_id, staff_name, hours, sales, base_pay, commission, commission_tier, pay, full_day, note, kiosk_id, cm_kiosks(code, sort)')
    .eq('pay_week_id', weekId).order('business_day').order('shift', { ascending: false })
  if (error) throw error
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  return (data ?? []).map((row) => {
    const { cm_kiosks: k, ...l } = row as typeof row & { cm_kiosks: { code: string; sort: number } | null }
    return {
      ...l, hours: n(l.hours), sales: Number(l.sales), base_pay: n(l.base_pay), commission: Number(l.commission),
      commission_tier: Number(l.commission_tier) as 0 | 20 | 50 | 100, pay: n(l.pay),
      kiosk: kioskShort(k?.code ?? 'cm'), sort: k?.sort ?? 0,
    }
  }).sort((a, b) => a.business_day.localeCompare(b.business_day) || a.sort - b.sort || (a.shift === b.shift ? 0 : a.shift === 'morning' ? -1 : 1))
    .map(({ sort: _sort, ...l }) => l) as PayLine[]
}

export async function loadEvents(db: SupabaseClient, weekId: string) {
  const { data, error } = await db.from('cm_pay_week_events').select('id, kind, actor, reason, detail, at').eq('pay_week_id', weekId).order('at', { ascending: false })
  if (error) throw error
  // The reopen snapshot carries the payout (bank numbers): the page only needs the money and the reason.
  return (data ?? []).map((e) => ({ id: e.id, kind: e.kind, actor: e.actor, reason: e.reason, at: e.at, total_pay: (e.detail as { total_pay?: number })?.total_pay ?? null }))
}

/** Names of admins for "approved by" / log lines. */
export async function profileNames(db: SupabaseClient, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => Boolean(x)))]
  if (!uniq.length) return {}
  const { data } = await db.from('profiles').select('id, full_name').in('id', uniq)
  return Object.fromEntries((data ?? []).map((p) => [p.id, (p.full_name as string | null) || 'Admin']))
}

const PAGE = 1000

/**
 * PT pay's clock. CM_PT_TEST_NOW (an ISO time) is for tests only, like the other CM_PT_*
 * overrides: it pins "now" for the 60-day Shopify window and the "day has ended" check.
 */
export function ptNow(): Date {
  const t = process.env.CM_PT_TEST_NOW
  const d = t ? new Date(t) : new Date()
  return Number.isFinite(d.getTime()) ? d : new Date()
}

type PayKiosk = { id: string; code: string; till_start: string | null }

/** First till day of a kiosk in the week (or null when its till has not started by the week's end). */
function tillFrom(kiosk: PayKiosk, weekStart: string): string | null {
  const end = addDays(weekStart, 6)
  const from = weekDays(weekStart).find((d) => kioskSourceFor(kiosk)(d) === 'till')
  return from && from <= end ? from : null
}

/** A kiosk's XCMS till sales (cm_sales) for the week's till days: not test, not voided → hourly. */
export async function loadTillHourly(db: SupabaseClient, weekStart: string, kiosk: PayKiosk): Promise<HourlySale[]> {
  const end = addDays(weekStart, 6)
  const from = tillFrom(kiosk, weekStart)
  if (!from) return []
  const rows: TillSaleRow[] = []
  for (let page = 0; ; page++) {
    const { data, error } = await db.from('cm_sales').select('id, business_day, created_at, total, is_test, voided_at')
      .eq('kiosk_id', kiosk.id).gte('business_day', from).lte('business_day', end).eq('is_test', false).is('voided_at', null)
      .order('created_at').order('id').range(page * PAGE, page * PAGE + PAGE - 1)
    if (error) throw error
    rows.push(...((data ?? []) as TillSaleRow[]))
    if ((data ?? []).length < PAGE) break
  }
  return tillToHourly(rows)
}

/** A kiosk's till sign-ins (cm_shifts + cm_shift_staff, not test) for the week's till days. */
export async function loadTillSignIns(db: SupabaseClient, weekStart: string, kiosk: PayKiosk, now = new Date()): Promise<SignIn[]> {
  const end = addDays(weekStart, 6)
  const from = tillFrom(kiosk, weekStart)
  if (!from) return []
  const { data: shifts, error } = await db.from('cm_shifts').select('id, business_day, ended_at')
    .eq('kiosk_id', kiosk.id).gte('business_day', from).lte('business_day', end).eq('is_test', false)
  if (error) throw error
  if (!shifts?.length) return []
  const byId = new Map(shifts.map((s) => [s.id as string, s]))
  const { data: staff, error: e2 } = await db.from('cm_shift_staff').select('shift_id, staff_id, joined_at, left_at').in('shift_id', [...byId.keys()])
  if (e2) throw e2
  return (staff ?? []).map((r) => {
    const sh = byId.get(r.shift_id as string)!
    return { staff_id: r.staff_id as string, business_day: sh.business_day as string, from: r.joined_at as string, to: (r.left_at ?? sh.ended_at ?? now.toISOString()) as string }
  })
}

/** "Suggested from till" for the roster page: never saved, never approved by itself. */
export async function rosterSuggestions(db: SupabaseClient, weekStart: string, kiosk: PayKiosk, testStaffIds: Set<string>, now = ptNow()): Promise<Suggestion[]> {
  const signins = (await loadTillSignIns(db, weekStart, kiosk, now)).filter((s) => !testStaffIds.has(s.staff_id))
  return suggestRoster(weekStart, signins, kioskSourceFor(kiosk))
}

export type SalesSources = {
  /** Central Market's Shopify POS (the only kiosk that was ever on Shopify). */
  shopify: (weekStart: string, now: Date) => Promise<ShopifyFetch>
  till: (db: SupabaseClient, weekStart: string, kiosk: PayKiosk) => Promise<HourlySale[]>
}
const DEFAULT_SOURCES: SalesSources = { shopify: fetchShopifySales, till: loadTillHourly }

/**
 * Calculate (or recalculate) a draft week, for every kiosk at once (one week, one payout per PT).
 * Each kiosk is worked out on its own sales and roster: Central Market reads Shopify POS orders
 * before CM_TILL_START and its till (cm_sales) from it; any other kiosk reads only its own till,
 * from its till_start. The lines (labelled by kiosk) are saved in one transaction
 * (cm_pay_save_week refuses an approved week).
 */
export async function calculateWeek(db: SupabaseClient, weekStart: string, actor: string | null, kind: 'calculated' | 'cron_draft', sources: SalesSources = DEFAULT_SOURCES, now: Date = ptNow()): Promise<{ week: PayWeekRow; result: WeekResult }> {
  if (!isThursday(weekStart)) throw Object.assign(new Error('A pay week starts on a Thursday.'), { status: 400 })
  const existing = await loadWeek(db, weekStart)
  if (existing?.status === 'approved') throw Object.assign(new Error('This pay week is approved and locked. Reopen it (with a reason) to change it.'), { status: 409 })
  const [kiosks, staff] = await Promise.all([loadKiosks(db), loadStaff(db)])
  const cm = kiosks.find((k) => k.code === 'cm')
  if (!cm) throw new Error('Central Market kiosk is missing')
  const shopify = await sources.shopify(weekStart, now)

  const parts: { kiosk: KioskRow; label: string; result: WeekResult; merged: ReturnType<typeof mergeSources> }[] = []
  for (const k of kiosks) {
    const sourceFor = kioskSourceFor(k)
    const days = weekDays(weekStart).map(sourceFor)
    const isCm = k.code === 'cm'
    // A kiosk that is not open at all this week (and was never on Shopify) adds nothing.
    if (!isCm && days.every((d) => d === 'none')) continue
    const [till, roster] = await Promise.all([sources.till(db, weekStart, k), loadRoster(db, weekStart, k.id)])
    if (isCm && 'error' in shopify && days.includes('shopify')) throw new PtSalesError(shopify.error)
    const merged = mergeSources({ weekStart, shopify: isCm ? shopify : null, till, now, sourceFor })
    const result = computeWeek({ weekStart, hourly: merged.hourly, roster, staff, sourceFlags: merged.flags })
    parts.push({ kiosk: k, label: kioskShort(k.code), result, merged })
  }
  const combined = combineKioskWeeks(parts.map((p) => ({ kiosk_id: p.kiosk.id, kiosk: p.label, result: p.result })), staff)
  const cmPart = parts.find((p) => p.kiosk.code === 'cm')!
  const fetchedAt = new Date().toISOString()
  const totals: WeekTotals = {
    days: combined.days, flags: combined.flags, per_pt: combined.per_pt, total_pay: combined.total_pay,
    total_sales: combined.total_sales, total_commission: combined.total_commission, unassigned_sales: combined.unassigned_sales,
    day_sources: cmPart.merged.day_sources,
    kiosk_sources: parts.map((p) => ({ kiosk: p.label, day_sources: p.merged.day_sources })),
  }
  const multi = parts.length > 1
  const parts2: string[] = []
  for (const p of parts) {
    const text = salesSourceText(p.merged.day_sources)
    parts2.push(multi ? `${p.label}: ${text}` : text)
  }
  const shopDays = cmPart.merged.day_sources.filter((d) => d.source === 'shopify').length
  if (!('error' in shopify)) parts2.push(`${shopify.method === 'orders' ? 'Shopify orders' : 'ShopifyQL'}${shopDays ? '' : ' (checked only for sales still rung on Shopify)'}: ${shopify.detail}`)
  else parts2.push(`Shopify check failed: ${shopify.error.slice(0, 200)}`)
  parts2.push(`XCMS till: cm_sales of each kiosk, not test, not voided, by MYT hour of created_at, from each kiosk's till start (${parts.map((p) => `${p.label} ${p.kiosk.code === 'cm' ? CM_TILL_START_TEXT : p.kiosk.till_start ?? '—'}`).join(', ')}).`)
  const hours = parts.reduce((n, p) => n + p.merged.hourly.length, 0)
  parts2.push(`${hours} hours with sales.`)
  const note = parts2.join(' · ')
  // The cached hourly sales, labelled by kiosk so an approved week keeps what it was paid on.
  const hourly = parts.flatMap((p) => p.merged.hourly.map((h) => (multi ? { ...h, k: p.label } : h)))
  const { error } = await db.rpc('cm_pay_save_week', {
    p_week_start: weekStart, p_lines: combined.lines, p_totals: totals, p_hourly: hourly,
    p_source_note: note, p_fetched_at: fetchedAt, p_actor: actor, p_kind: kind,
  })
  if (error) throw error
  const week = await loadWeek(db, weekStart)
  if (!week) throw new Error('Pay week was not saved')
  return { week, result: { ...combined, flags: combined.flags } }
}

export async function approveWeek(db: SupabaseClient, weekId: string, actor: string, calculatedAt: string) {
  const { data: w, error } = await db.from('cm_pay_weeks').select('id, totals').eq('id', weekId).maybeSingle()
  if (error) throw error
  if (!w) throw Object.assign(new Error('Pay week not found.'), { status: 404 })
  const staff = await loadStaff(db)
  const payout = payoutList((w.totals as WeekTotals).per_pt ?? [], staff)
  const res = await db.rpc('cm_pay_approve', { p_week_id: weekId, p_actor: actor, p_calculated_at: calculatedAt, p_payout: payout })
  if (res.error) throw res.error
}

export async function reopenWeek(db: SupabaseClient, weekId: string, actor: string, reason: string) {
  const res = await db.rpc('cm_pay_reopen', { p_week_id: weekId, p_actor: actor, p_reason: reason })
  if (res.error) throw res.error
}

/** Payout rows: the approval snapshot once approved; live staff bank details on a draft. */
export async function weekPayout(db: SupabaseClient, week: PayWeekRow) {
  if (week.status === 'approved' && week.totals.payout) return week.totals.payout
  return payoutList(week.totals.per_pt ?? [], await loadStaff(db))
}

// ── Google Sheet ────────────────────────────────────────────────────────────
export type SheetWriteResult = { written_at: string; cells: number; warnings: string[]; summary: { label_row: number; rows: number; label: string } }

export async function writeWeekToSheet(db: SupabaseClient, week: PayWeekRow, actor: string, now = new Date()): Promise<SheetWriteResult> {
  if (week.status !== 'approved') throw Object.assign(new Error('Only an approved week can be written to the sheet.'), { status: 409 })
  const sheetId = ptSheetId()
  const lines = await loadLines(db, week.id)
  const payout = await weekPayout(db, week)
  const read = await batchGetValues(sheetId, WRITE_READ_RANGES.map((r) => tabRange(r)), 'FORMATTED_VALUE')
  const grid = mergeRanges(read.map((values, i) => ({ startCol: WRITE_READ_START_COLS[i], values })))
  const plan = planWrite({ grid, weekStart: week.week_start, lines, payout, now, prevSummary: week.sheet_summary })
  const cells = await batchUpdateValues(sheetId, plan.updates)
  // Read back exactly what is there now (formulas as text, numbers as numbers) and compare.
  const back = await batchGetValues(sheetId, WRITE_READ_RANGES.map((r) => tabRange(r)), 'FORMULA')
  const backGrid = mergeRanges(back.map((values, i) => ({ startCol: WRITE_READ_START_COLS[i], values })))
  const bad = verifyWrite(backGrid, plan.expect)
  if (bad.length) {
    const e = new Error(`Wrote to the sheet but the read-back does not match: ${bad.slice(0, 5).join('; ')}${bad.length > 5 ? ` (+${bad.length - 5} more)` : ''}`)
    throw Object.assign(e, { status: 502 })
  }
  const { error } = await db.rpc('cm_pay_mark_sheet', {
    p_week_id: week.id, p_actor: actor, p_summary: plan.summary,
    p_detail: { cells, warnings: plan.warnings, summary_row: plan.summary.label_row, label: plan.summary.label },
  })
  if (error) throw error
  return { written_at: new Date().toISOString(), cells, warnings: plan.warnings, summary: plan.summary }
}

// ── Import PTs from the sheet (preview, then confirm) ───────────────────────
export type ImportPreviewRow = ImportRow & { existing_id: string | null; fills: ('phone' | 'bank_name' | 'bank_account_no')[] }

export async function importPreview(db: SupabaseClient, now = new Date()): Promise<ImportPreviewRow[]> {
  const read = await batchGetValues(ptSheetId(), IMPORT_READ_RANGES.map((r) => tabRange(r)), 'FORMATTED_VALUE')
  const grid = mergeRanges(read.map((values, i) => ({ startCol: IMPORT_READ_START_COLS[i], values })))
  const rows = parseImport(grid, now)
  const staff = await loadStaff(db)
  const byKey = new Map(staff.map((s) => [nameKey(s.name), s]))
  return rows.map((r) => {
    const s = byKey.get(r.key)
    const fills: ImportPreviewRow['fills'] = []
    if (s) {
      if (!s.phone?.trim() && r.phone) fills.push('phone')
      if (!s.bank_name?.trim() && r.bank_name) fills.push('bank_name')
      if (!s.bank_account_no?.trim() && r.bank_account_no) fills.push('bank_account_no')
    }
    return { ...r, existing_id: s?.id ?? null, fills }
  })
}

/** Save the ticked names: new PTs are added, existing PTs only get their EMPTY fields filled. */
export async function importConfirm(db: SupabaseClient, keys: string[], now = new Date()): Promise<{ added: number; updated: number; skipped: number }> {
  const preview = await importPreview(db, now)
  const want = new Set(keys)
  let added = 0, updated = 0, skipped = 0
  for (const r of preview) {
    if (!want.has(r.key)) continue
    if (!r.existing_id) {
      const { error } = await db.from('cm_staff').insert({ name: r.name.slice(0, 60), phone: r.phone || null, bank_name: r.bank_name || null, bank_account_no: r.bank_account_no || null })
      if (error) throw error
      added++
    } else if (r.fills.length) {
      const patch: Record<string, string> = {}
      for (const f of r.fills) patch[f] = r[f]
      const { data, error } = await db.from('cm_staff').update(patch).eq('id', r.existing_id).select('id')
      if (error) throw error
      if (data?.length) updated++
    } else skipped++
  }
  return { added, updated, skipped }
}

// ── Roster ──────────────────────────────────────────────────────────────────
export async function saveRosterSlot(db: SupabaseClient, kioskId: string, slot: { business_day: string; shift: PtShift; staff_id: string | null; note: string }, actor: string) {
  const { error } = await db.from('cm_pt_roster').upsert(
    { ...slot, kiosk_id: kioskId, updated_by: actor, updated_at: new Date().toISOString() },
    { onConflict: 'kiosk_id,business_day,shift' },
  )
  if (error) throw error
}

export { weekDays, weekLabel }
