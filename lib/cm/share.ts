// "Share to WhatsApp" text for a finished shift. Pure. No phone number: wa.me opens
// the chat picker, so the PT chooses the recipient.
import { formatRm } from './money'
import { tallySummary } from './variance'

export interface ShareInput {
  ptName: string
  whenLabel: string         // e.g. "7 Dec 2:05pm"
  kind: 'stock' | 'cash'    // stock check (end shift) or cash result
  rows?: { sku: string; variance: number }[]
  cash?: { expected: number; counted: number }
  test?: boolean            // test shift: the text says so first
}

export function buildShareText(input: ShareInput): string {
  const head = `CM ${input.kind === 'stock' ? 'stock check' : 'cash check'} — ${input.ptName} — ${input.whenLabel}`
  const lines = input.test ? ['TEST — nothing is real', head] : [head]
  if (input.kind === 'stock') {
    const { allTally, off } = tallySummary(input.rows ?? [])
    lines.push(allTally ? 'All tally ✅' : `Off: ${off.join(', ')}`)
  }
  if (input.cash) {
    const diff = Math.round((input.cash.counted - input.cash.expected) * 100) / 100
    const result = diff === 0 ? 'cash ✅' : `cash ${diff > 0 ? 'over' : 'short'} ${formatRm(Math.abs(diff))}`
    lines.push(`Expected ${formatRm(input.cash.expected)} · Counted ${formatRm(input.cash.counted)} · ${result}`)
  }
  return lines.join('\n')
}

export const whatsappUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`
