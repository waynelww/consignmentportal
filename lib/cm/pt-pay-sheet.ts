// Google Sheet "Faiz Sheets (Event Management)", tab "CM PT": find a pay week's
// rows, plan the write, check the read-back, and read PT names for the one-time
// import. PURE: the caller fetches and writes the cells (lib/google/sheets.ts).
//
// Layout (see docs/OPERATOR_HANDBOOK.md, "CM PT pay"):
//   * Month blocks stacked down: a month header in column A ("DEC", "DECEMBER",
//     "SEPT", "March", optionally with a year), then a "DATE" header row, then
//     two rows per day (row 1 morning, row 2 evening). Column A holds the day
//     number on row 1 only (sometimes "30*").
//   * A date, B day, C name, D phone, E IC, F bank acc, G bank, H hours, I sales,
//     J pay, K note.
//   * Weekly summary in O–R: the week label "D/M - D/M" in O on the row above the
//     week's first row, then one row per PT: O name, P bank account, Q bank, R =SUM(J…).
//   * Other kiosks (Sunway Pyramid): the day rows are Central Market's, so a shift at another
//     kiosk goes below the weekly summary, one row per shift, prefixed with the kiosk:
//     O "Sunway · Thu 1/1 · Morning", P PT name, Q "6h · RM450.00", R pay. The PT's
//     summary R adds those R cells: =SUM(J…,R…). Still one tab and one payout per PT.
//
// We never read column E (IC numbers): the caller fetches A:D, F:G, H:K and O:R only.

import { dayOfWeek, weekDays, weekLabel, type PayLine, type PayoutRow } from './pt-pay'

export const PT_SHEET_ID_DEFAULT = '1drG4Ho1DHSKXHTG4kjVUJd0jkds-zOwugo2clUaa8HU'
export const PT_SHEET_TAB = 'CM PT'
export const ptSheetId = (): string => process.env.CM_PT_SHEET_ID?.trim() || PT_SHEET_ID_DEFAULT
export const tabRange = (a1: string) => `'${PT_SHEET_TAB}'!${a1}`

/** Ranges the write reads (never column E). */
export const WRITE_READ_RANGES = ['A1:C', 'H1:K', 'O1:R'] as const
export const WRITE_READ_START_COLS = [0, 7, 14] as const
/** Ranges the import reads (never column E). */
export const IMPORT_READ_RANGES = ['A1:D', 'F1:G'] as const
export const IMPORT_READ_START_COLS = [0, 5] as const

export type Cell = string | number | boolean | null | undefined
export type Grid = Cell[][] // grid[row0][col0]

export const COL = { A: 0, B: 1, C: 2, D: 3, F: 5, G: 6, H: 7, I: 8, J: 9, K: 10, O: 14, P: 15, Q: 16, R: 17 } as const
const LETTER = (c: number) => String.fromCharCode(65 + c)

/** Put the separately-fetched column ranges back into one grid. */
export function mergeRanges(parts: { startCol: number; values: Cell[][] }[]): Grid {
  const grid: Grid = []
  for (const p of parts) {
    p.values.forEach((row, r) => {
      if (!grid[r]) grid[r] = []
      row.forEach((v, i) => { grid[r][p.startCol + i] = v })
    })
  }
  for (let r = 0; r < grid.length; r++) if (!grid[r]) grid[r] = []
  return grid
}

const str = (v: Cell): string => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim()
const at = (g: Grid, r: number, c: number): string => str(g[r]?.[c])

// ── Month blocks ────────────────────────────────────────────────────────────
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER']
const MON3 = MONTHS.map((m) => m.slice(0, 3))
const DAY3 = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

/** "DEC" / "December" / "SEPT" / "DEC 2026" → { month: 12, year: 2026|null }. */
export function monthHeader(text: string): { month: number; year: number | null } | null {
  const m = text.trim().toUpperCase().match(/^([A-Z]{3,9})\.?(?:\s+(\d{4}))?$/)
  if (!m) return null
  const i = MONTHS.findIndex((full) => full.startsWith(m[1]))
  if (i < 0) return null
  return { month: i + 1, year: m[2] ? Number(m[2]) : null }
}

export type MonthBlock = { month: number; year: number; headerRow: number; firstRow: number; lastRow: number } // 0-based rows

/**
 * Month blocks, in sheet order, with a year each. A header with a year sets it;
 * otherwise years count up each time the month goes back (blocks are stacked in
 * time order) and the last block is anchored to the latest month on or before
 * `now` + 45 days (the sheet is prepared at most a month ahead).
 */
export function findBlocks(g: Grid, now: Date): MonthBlock[] {
  const raw: { month: number; year: number | null; headerRow: number; firstRow: number }[] = []
  for (let r = 0; r < g.length; r++) {
    const h = monthHeader(at(g, r, COL.A))
    if (!h) continue
    let dateRow = -1
    for (let k = r + 1; k <= r + 3 && k < g.length; k++) if (at(g, k, COL.A).toUpperCase() === 'DATE') { dateRow = k; break }
    if (dateRow < 0) continue
    raw.push({ month: h.month, year: h.year, headerRow: r, firstRow: dateRow + 1 })
  }
  if (!raw.length) return []
  const rel: number[] = []
  let y = 0
  raw.forEach((b, i) => { if (i > 0 && b.month <= raw[i - 1].month) y++; rel.push(y) })
  let offset: number
  const lastExplicit = [...raw.keys()].reverse().find((i) => raw[i].year !== null)
  if (lastExplicit !== undefined) offset = raw[lastExplicit].year! - rel[lastExplicit]
  else {
    const t = new Date(now.getTime() + 45 * 86_400_000)
    const tY = t.getUTCFullYear(), tM = t.getUTCMonth() + 1
    const last = raw[raw.length - 1]
    offset = (last.month <= tM ? tY : tY - 1) - rel[rel.length - 1]
  }
  return raw.map((b, i) => ({
    month: b.month,
    year: b.year ?? rel[i] + offset,
    headerRow: b.headerRow,
    firstRow: b.firstRow,
    lastRow: (i + 1 < raw.length ? raw[i + 1].headerRow : g.length) - 1,
  }))
}

const dayNum = (a: string): number | null => {
  const m = a.replace(/[*\s]/g, '').match(/^(\d{1,2})(?:\D|$)/)
  return m ? Number(m[1]) : null
}

export type DayRows = { business_day: string; row1: number; row2: number } // 0-based

export class SheetLayoutError extends Error {}

/** The two rows of every day of the week. Throws SheetLayoutError with a plain message. */
export function locateWeek(g: Grid, weekStart: string, now: Date): DayRows[] {
  const blocks = findBlocks(g, now)
  if (!blocks.length) throw new SheetLayoutError(`No month blocks found in the "${PT_SHEET_TAB}" tab (a month name in column A, then a DATE row).`)
  const out: DayRows[] = []
  for (const day of weekDays(weekStart)) {
    const yr = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7)), dn = Number(day.slice(8, 10))
    const matches = blocks.filter((b) => b.year === yr && b.month === mo)
    if (!matches.length) throw new SheetLayoutError(`No ${MON3[mo - 1]} ${yr} block in the "${PT_SHEET_TAB}" tab yet. Add the month block (header, DATE row, two rows per day) first.`)
    const b = matches[matches.length - 1]
    let row1 = -1
    for (let r = b.firstRow; r <= b.lastRow; r++) if (dayNum(at(g, r, COL.A)) === dn) { row1 = r; break }
    if (row1 < 0) throw new SheetLayoutError(`No row for ${dn} ${MON3[mo - 1]} ${yr} in column A of the "${PT_SHEET_TAB}" tab.`)
    const dayName = at(g, row1, COL.B).toUpperCase()
    if (dayName && dayName.slice(0, 3) !== DAY3[dayOfWeek(day)]) {
      throw new SheetLayoutError(`Row ${row1 + 1}: ${dn} ${MON3[mo - 1]} ${yr} should be ${DAY3[dayOfWeek(day)]} but column B says "${at(g, row1, COL.B)}". Check the month block's year.`)
    }
    const row2 = row1 + 1
    if (row2 > b.lastRow || at(g, row2, COL.A)) throw new SheetLayoutError(`Row ${row2 + 1}: expected the evening row of ${dn} ${MON3[mo - 1]} (column A empty).`)
    out.push({ business_day: day, row1, row2 })
  }
  return out
}

// ── Write plan ──────────────────────────────────────────────────────────────
export type Expect = { row: number; col: number; value: string | number }
export type SheetPlan = {
  updates: { range: string; values: (string | number)[][] }[]
  expect: Expect[]
  warnings: string[]
  summary: { label_row: number; rows: number; label: string } // 1-based label_row
}
const rangeRow = (c1: number, c2: number, r: number) => tabRange(`${LETTER(c1)}${r + 1}:${LETTER(c2)}${r + 1}`)

/**
 * Plan the week's write. `prevSummary` is what XCMS wrote last time (cm_pay_weeks.sheet_summary):
 * if the label is still there, those rows are XCMS's and are rewritten in place.
 */
export function planWrite(input: {
  grid: Grid
  weekStart: string
  lines: PayLine[]
  payout: PayoutRow[]
  now: Date
  prevSummary?: { label_row: number; rows: number; label: string } | null
}): SheetPlan {
  const { grid: g, weekStart, lines, payout } = input
  const rows = locateWeek(g, weekStart, input.now)
  const byDay = new Map(rows.map((d) => [d.business_day, d]))
  const updates: SheetPlan['updates'] = []
  const expect: Expect[] = []
  const warnings: string[] = []
  const payRowsByStaff = new Map<string, number[]>()

  const isCm = (l: PayLine) => !l.kiosk || l.kiosk === 'CM'
  const otherLines = lines.filter((l) => !isCm(l))
  for (const l of lines) {
    if (!isCm(l)) continue
    const d = byDay.get(l.business_day)
    if (!d) continue
    const r = l.shift === 'morning' ? d.row1 : d.row2
    const existing = at(g, r, COL.C)
    if (!existing) {
      updates.push({ range: rangeRow(COL.C, COL.C, r), values: [[l.staff_name]] })
      expect.push({ row: r, col: COL.C, value: l.staff_name })
    } else if (existing.toLowerCase() !== l.staff_name.trim().replace(/\s+/g, ' ').toLowerCase()) {
      warnings.push(`Row ${r + 1} (${l.business_day} ${l.shift}): NAME in the sheet is "${existing}", XCMS has "${l.staff_name}". Left the sheet's name as it is.`)
    }
    const vals: (string | number)[] = [l.hours ?? '', l.sales, l.pay ?? '', l.note]
    updates.push({ range: rangeRow(COL.H, COL.K, r), values: [vals] })
    vals.forEach((v, i) => expect.push({ row: r, col: COL.H + i, value: v }))
    if (l.pay !== null) {
      if (!payRowsByStaff.has(l.staff_id)) payRowsByStaff.set(l.staff_id, [])
      payRowsByStaff.get(l.staff_id)!.push(r + 1)
    }
  }

  // Weekly summary in O–R.
  const label = weekLabel(weekStart)
  const need = payout.length + 1 + otherLines.length
  const cleared = new Set<number>()
  const prev = input.prevSummary
  if (prev && at(g, prev.label_row - 1, COL.O) === label) {
    for (let r = prev.label_row - 1; r < prev.label_row - 1 + prev.rows; r++) cleared.add(r)
  } else {
    for (let r = 0; r < g.length; r++) {
      if (at(g, r, COL.O) === label) throw new SheetLayoutError(`The "${PT_SHEET_TAB}" tab already has a summary for ${label} at row ${r + 1} (O–R) that XCMS did not write. Clear those cells first, then write again.`)
    }
  }
  const emptyOR = (r: number) => cleared.has(r) || [COL.O, COL.P, COL.Q, COL.R].every((c) => !at(g, r, c))
  let start = rows[0].row1 - 1
  if (start < 0) start = 0
  for (;;) {
    let ok = true
    for (let r = start; r < start + need; r++) if (!emptyOR(r)) { ok = false; start = r + 1; break }
    if (ok) break
  }
  if (start !== rows[0].row1 - 1) warnings.push(`O–R next to ${label} were not empty; the weekly summary went to rows ${start + 1}–${start + need} instead.`)

  // Clear XCMS's old rows that the new summary does not cover.
  for (const r of cleared) {
    if (r >= start && r < start + need) continue
    updates.push({ range: rangeRow(COL.O, COL.R, r), values: [['', '', '', '']] })
    ;[COL.O, COL.P, COL.Q, COL.R].forEach((c) => expect.push({ row: r, col: c, value: '' }))
  }
  updates.push({ range: rangeRow(COL.O, COL.R, start), values: [[label, '', '', '']] })
  expect.push({ row: start, col: COL.O, value: label }, { row: start, col: COL.P, value: '' }, { row: start, col: COL.Q, value: '' }, { row: start, col: COL.R, value: '' })
  // Shifts at other kiosks: below the PT rows, one row each, kiosk first.
  const otherRowsByStaff = new Map<string, number[]>()
  otherLines.forEach((l, i) => {
    const r = start + 1 + payout.length + i
    const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dayOfWeek(l.business_day)]
    const dm = `${Number(l.business_day.slice(8, 10))}/${Number(l.business_day.slice(5, 7))}`
    const o = `${l.kiosk} · ${DOW3} ${dm} · ${l.shift === 'morning' ? 'Morning' : 'Evening'}`
    const q = `${l.hours ?? 0}h · RM${l.sales.toFixed(2)}${l.full_day && l.pay === null ? ' · full day (pay on morning)' : ''}`
    const pay: string | number = l.pay ?? ''
    updates.push({ range: rangeRow(COL.O, COL.R, r), values: [[o, l.staff_name, q, pay]] })
    expect.push({ row: r, col: COL.O, value: o }, { row: r, col: COL.P, value: l.staff_name }, { row: r, col: COL.Q, value: q }, { row: r, col: COL.R, value: pay })
    if (l.pay !== null) {
      if (!otherRowsByStaff.has(l.staff_id)) otherRowsByStaff.set(l.staff_id, [])
      otherRowsByStaff.get(l.staff_id)!.push(r + 1)
    }
  })
  payout.forEach((p, i) => {
    const r = start + 1 + i
    const cells = [...(payRowsByStaff.get(p.staff_id) ?? []).map((x) => `J${x}`), ...(otherRowsByStaff.get(p.staff_id) ?? []).map((x) => `R${x}`)]
    const formula = cells.length ? `=SUM(${cells.join(',')})` : '0'
    const acct = p.bank_account_no ? `'${p.bank_account_no}` : ''
    updates.push({ range: rangeRow(COL.O, COL.R, r), values: [[p.name, acct, p.bank_name, formula]] })
    expect.push({ row: r, col: COL.O, value: p.name }, { row: r, col: COL.P, value: p.bank_account_no }, { row: r, col: COL.Q, value: p.bank_name }, { row: r, col: COL.R, value: formula })
  })

  return { updates, expect, warnings, summary: { label_row: start + 1, rows: need, label } }
}

/**
 * Compare the read-back (FORMULA render: numbers as numbers, formulas as text)
 * with what we wrote. Returns the mismatches as plain lines.
 */
export function verifyWrite(readBack: Grid, expect: Expect[]): string[] {
  const bad: string[] = []
  for (const e of expect) {
    const raw = readBack[e.row]?.[e.col]
    const cell = `${LETTER(e.col)}${e.row + 1}`
    if (typeof e.value === 'number') {
      const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/[^0-9.-]/g, ''))
      if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n) || Math.abs(n - e.value) > 0.005) bad.push(`${cell}: expected ${e.value}, sheet has "${str(raw)}"`)
    } else if (e.value.startsWith('=')) {
      const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase()
      if (norm(str(raw)) !== norm(e.value)) bad.push(`${cell}: expected ${e.value}, sheet has "${str(raw)}"`)
    } else if (str(raw).replace(/^'/, '') !== e.value.trim().replace(/\s+/g, ' ')) {
      bad.push(`${cell}: expected "${e.value}", sheet has "${str(raw)}"`)
    }
  }
  return bad
}

// ── One-time import of PT names ─────────────────────────────────────────────
export type ImportRow = { key: string; name: string; phone: string; bank_account_no: string; bank_name: string; shifts: number; last_row: number; recent: boolean }

export const nameKey = (name: string): string => name.replace(/\s+/g, ' ').trim().toLowerCase()

const HEADER_WORDS = new Set(['name', 'date', 'day', 'total', 'nobody', 'off', 'closed', 'tutup', '-', 'n/a', 'na'])

/**
 * Unique PT names from every month block (rows after the DATE row): latest
 * non-empty phone / bank per name. `recent` = seen in the last two blocks.
 */
export function parseImport(g: Grid, now: Date): ImportRow[] {
  const blocks = findBlocks(g, now)
  const recentFrom = blocks.length >= 2 ? blocks[blocks.length - 2].firstRow : (blocks[0]?.firstRow ?? 0)
  const map = new Map<string, ImportRow>()
  for (const b of blocks) {
    for (let r = b.firstRow; r <= b.lastRow; r++) {
      const name = at(g, r, COL.C)
      if (!name || HEADER_WORDS.has(name.toLowerCase()) || !/[a-z]/i.test(name) || name.length > 60) continue
      const key = nameKey(name)
      const cur = map.get(key) ?? { key, name, phone: '', bank_account_no: '', bank_name: '', shifts: 0, last_row: r, recent: false }
      cur.shifts++
      cur.last_row = r
      cur.name = name
      const phone = at(g, r, COL.D), acct = at(g, r, COL.F).replace(/^'/, ''), bank = at(g, r, COL.G)
      if (phone) cur.phone = phone
      if (acct) cur.bank_account_no = acct
      if (bank) cur.bank_name = bank
      if (r >= recentFrom) cur.recent = true
      map.set(key, cur)
    }
  }
  return [...map.values()].sort((a, b) => Number(b.recent) - Number(a.recent) || a.name.localeCompare(b.name))
}

