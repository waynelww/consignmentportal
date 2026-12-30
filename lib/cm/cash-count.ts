// Central Market cash count by denomination, and the WhatsApp cash message.
// Pure: safe in the browser, in the route and in tests.
// Cash is held in sen (integers) while adding up, so the total is exact. Nothing is rounded.
import { formatRm } from './money'

export type CashKey = '100' | '50' | '20' | '10' | '5' | '1' | '0.5' | '0.2' | '0.1' | '0.05'

export interface Denomination {
  key: CashKey
  /** Value in sen. */
  sen: number
  kind: 'note' | 'coin'
  /** How it reads on screen and in the message: "RM 50", "50 sen". */
  label: string
}

/** Notes (RM1 to RM100), then coins (50 to 5 sen). This is the order on screen and in the message. */
export const DENOMINATIONS: readonly Denomination[] = [
  { key: '1', sen: 100, kind: 'note', label: 'RM 1' },
  { key: '5', sen: 500, kind: 'note', label: 'RM 5' },
  { key: '10', sen: 1000, kind: 'note', label: 'RM 10' },
  { key: '20', sen: 2000, kind: 'note', label: 'RM 20' },
  { key: '50', sen: 5000, kind: 'note', label: 'RM 50' },
  { key: '100', sen: 10000, kind: 'note', label: 'RM 100' },
  { key: '0.5', sen: 50, kind: 'coin', label: '50 sen' },
  { key: '0.2', sen: 20, kind: 'coin', label: '20 sen' },
  { key: '0.1', sen: 10, kind: 'coin', label: '10 sen' },
  { key: '0.05', sen: 5, kind: 'coin', label: '5 sen' },
]

/** Count per denomination. Whole numbers, 0 or more. */
export type CashBreakdown = Record<CashKey, number>

export const CASH_KEYS: readonly CashKey[] = DENOMINATIONS.map((d) => d.key)

export function emptyBreakdown(): CashBreakdown {
  return { '100': 0, '50': 0, '20': 0, '10': 0, '5': 0, '1': 0, '0.5': 0, '0.2': 0, '0.1': 0, '0.05': 0 }
}

/** Total of a breakdown in sen. A missing key counts as 0. */
export function breakdownSen(b: Partial<Record<string, number>>): number {
  return DENOMINATIONS.reduce((sum, d) => sum + (b[d.key] ?? 0) * d.sen, 0)
}

/** The server's rule: the breakdown must add up to the cash counted, to the sen. */
export function breakdownMatchesCash(b: Partial<Record<string, number>>, cashCountedRm: number): boolean {
  return breakdownSen(b) === Math.round(cashCountedRm * 100)
}

/**
 * RM amount for a line or total, without float noise.
 * Whole ringgit has no decimals ("RM600", "RM0"); otherwise two decimals ("RM1.50").
 */
export function formatAmount(sen: number, space = false): string {
  const sign = space ? 'RM ' : 'RM'
  const whole = Math.trunc(sen / 100)
  const cents = Math.abs(sen % 100)
  return cents === 0 ? `${sign}${whole}` : `${sign}${whole}.${String(cents).padStart(2, '0')}`
}

/** "9/12/2026" from "2026-12-09": day and month without leading zeros. */
export function formatBusinessDay(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) throw new Error(`Not a business day: ${ymd}`)
  return `${Number(m[3])}/${Number(m[2])}/${Number(m[1])}`
}

export interface CashMessageInput {
  /** closing = end of day (no incoming PT); handover = the shift passed to the next PT. */
  kind: 'closing' | 'handover'
  /** The shift's business day, Malaysia time, YYYY-MM-DD. */
  businessDay: string
  breakdown: Partial<Record<string, number>>
  /** The kiosk's name, e.g. "Central Market" or "Sunway Pyramid". */
  kioskName: string
  /**
   * Gift sets sold (closing: the whole day; handover: this shift). Only for a kiosk that sells
   * gift sets; left out, the message has no gift set line (Central Market's text is unchanged).
   */
  giftSets?: number
}

/**
 * The WhatsApp cash message. Plain ASCII; WhatsApp bold (*...*) and italic (_..._).
 * Exact layout: see the test in scripts/test-cm-cash.ts.
 */
export function buildCashMessage(input: CashMessageInput): string {
  const lines: string[] = [
    '*Cash*',
    `${input.kind === 'closing' ? 'Closing' : 'Handover'} ${input.kioskName}`,
    `_${formatBusinessDay(input.businessDay)}_`,
    '',
  ]
  const notes = DENOMINATIONS.filter((d) => d.kind === 'note')
  const coins = DENOMINATIONS.filter((d) => d.kind === 'coin')
  for (const d of notes) {
    const qty = input.breakdown[d.key] ?? 0
    lines.push(`${d.label} - ${qty} (${formatAmount(qty * d.sen)})`)
  }
  lines.push('')
  for (const d of coins) {
    const qty = input.breakdown[d.key] ?? 0
    lines.push(`${d.label} - ${qty} (${formatAmount(qty * d.sen)})`)
  }
  lines.push('')
  lines.push(`Total = ${formatAmount(breakdownSen(input.breakdown), true)}`)
  if (input.giftSets != null) lines.push(`Gift sets: ${input.giftSets}`)
  return lines.join('\n')
}

/** For the screen: "RM795.50" with two decimals, never rounded. */
export function cashTotalLabel(sen: number): string {
  return formatRm(sen / 100)
}
