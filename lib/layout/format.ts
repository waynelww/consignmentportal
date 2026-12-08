// Event Layout Builder — display helpers and CSV export. Pure.
import type { LayoutUnit } from './types'
import type { LayoutOutputs } from './outputs'
import { EVENT_SIZE_LABELS } from './event-size'

const UNIT_SHORT: Record<LayoutUnit, string> = { m: 'm', ft: 'ft', cm: 'cm', cells: 'squares' }

export function formatMeasure(value: number, unit: LayoutUnit): string {
  const v = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)))
  return `${v} ${UNIT_SHORT[unit]}`
}

export function formatMoney(n: number): string {
  return n.toLocaleString('en-MY')
}

/** RFC 4180 cell: quoted when it holds a comma, quote or line break. */
export function csvCell(v: string | number): string {
  const s = String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function csvLines(rows: (string | number)[][]): string {
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

/** Fixtures list as CSV: one row per fixture, then accessories totals. */
export function fixturesCsv(out: LayoutOutputs): string {
  const rows: (string | number)[][] = [['Fixture', 'Used', 'Owned', 'Over owned?', 'Display capacity (pairs each)', 'Patches (no count)']]
  for (const f of out.fixtures) {
    rows.push([f.name, f.used, f.owned, f.over ? 'YES' : 'no', f.capacity, f.patches_used > 0 ? `yes (${f.patches_used})` : 'no'])
  }
  rows.push([])
  rows.push(['Accessories', 'Total'])
  for (const a of out.accessories) rows.push([a.item, a.qty])
  return csvLines(rows)
}

/** Stock list as CSV: by type and colour, with subtotals and grand total. */
export function stockCsv(out: LayoutOutputs): string {
  const rows: (string | number)[][] = [
    ['Event size', EVENT_SIZE_LABELS[out.formula.event_size], out.formula.size_method.text],
    ['Type', 'SKU', 'Colour', 'Display qty', 'Backup qty', 'Total to bring', 'Backup basis', 'Pairs per day'],
  ]
  for (const g of out.stock) {
    for (const r of g.rows) {
      rows.push([g.label, r.sku, r.name, r.display, r.backup, r.total, basisLabel(r.basis), Number(r.pairs_per_day.toFixed(2))])
    }
    rows.push([`${g.label} subtotal`, '', '', g.display, g.backup, g.total, '', ''])
  }
  rows.push(['Grand total', '', '', out.totals.display, out.totals.backup, out.totals.total, '', ''])
  return csvLines(rows)
}

export function basisLabel(b: 'history' | 'type_average' | 'none'): string {
  return b === 'history' ? 'Own history' : b === 'type_average' ? 'Type average (no history)' : 'No history'
}
