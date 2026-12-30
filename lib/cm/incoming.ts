// Central Market "Restock count": the PT on shift counts a delivery straight into BACK.
// Pure rules shared by the till screen, the PT route and the admin tab. Pinned by
// scripts/test-cm-incoming.ts.
//
// "From Office" / "From an event" is a label only: nothing reads or changes Office (HQ)
// stock or any event's stock. The socks are added to CM from nothing (like admin Add stock).
import { findByBarcode } from '../barcode/normalize'
import { formatBusinessDay } from './cash-count'

export type IncomingSource = 'event' | 'office' | 'other'

/** Shown on the scanner (and the server's refusal) for a SKU that is not on CM's list. */
export const notSoldAt = (kiosk: string) => `Not sold at ${kiosk} — put it aside and tell the admin`
export const NOT_SOLD_AT_CM = notSoldAt('Central Market')

export const INCOMING_SOURCES: { key: IncomingSource; label: string }[] = [
  { key: 'event', label: 'Past event' },
  { key: 'office', label: 'Office' },
  { key: 'other', label: 'Other' },
]

/** "Ankle - Pinkish" → "Ankle Pinkish": the sock name and colour on one line. */
export function lineName(name: string): string {
  return name.split(' - ').map((s) => s.trim()).filter(Boolean).join(' ')
}

/** The "From:" text, also used in the ledger reason (same wording as the SQL). */
export function sourceLabel(source: IncomingSource, eventName: string | null, note: string | null): string {
  if (source === 'office') return 'Office'
  if (source === 'other') return `Other: ${(note ?? '').trim()}`
  return eventName ? `${eventName} (event)` : 'Past event, not sure which'
}

export interface IncomingLine { product_id: string; name: string; qty: number }

/** Repeated SKUs merged, in the order first added; lines of 0 dropped. */
export function mergeLines<T extends IncomingLine>(lines: readonly T[]): T[] {
  const out = new Map<string, T>()
  for (const l of lines) {
    if (!(l.qty > 0)) continue
    const prev = out.get(l.product_id)
    out.set(l.product_id, prev ? { ...prev, qty: prev.qty + l.qty } : { ...l })
  }
  return [...out.values()]
}

export const totalPairs = (lines: readonly { qty: number }[]): number => lines.reduce((n, l) => n + (l.qty > 0 ? l.qty : 0), 0)

/** What stops Confirm, as a PT-readable reason, or null when it can be sent. */
export function incomingProblem(input: { source: IncomingSource | null; note: string; lines: readonly { qty: number }[] }): string | null {
  if (!input.source) return 'Pick where the socks came from'
  if (input.source === 'other' && !input.note.trim()) return 'Write a short note for Other'
  if (input.lines.length === 0) return 'Add the socks that arrived'
  if (input.lines.some((l) => !Number.isInteger(l.qty) || l.qty <= 0)) return 'Type how many pairs for every sock'
  return null
}

export interface RestockMessageInput {
  businessDay: string // YYYY-MM-DD (Malaysia business day)
  source: IncomingSource
  eventName: string | null
  note: string | null
  lines: readonly IncomingLine[]
  ptName: string
  /** The kiosk's name, e.g. "Central Market" or "Sunway Pyramid". */
  kioskName: string
  test?: boolean
}

/**
 * The WhatsApp message, in this exact layout:
 *   *Restock count*
 *   Central Market            (the kiosk's name)
 *   _16/12/2026_
 *   From: KL Bike (event)
 *   Ankle Pinkish - 12
 *   Total = 18 pairs
 *   Received by <PT>
 * A test count starts with "TEST — nothing is real", like the other test messages.
 */
export function buildRestockMessage(input: RestockMessageInput): string {
  const lines = mergeLines(input.lines)
  const out = [
    '*Restock count*',
    input.kioskName,
    `_${formatBusinessDay(input.businessDay)}_`,
    `From: ${sourceLabel(input.source, input.eventName, input.note)}`,
    ...lines.map((l) => `${lineName(l.name)} - ${l.qty}`),
    `Total = ${totalPairs(lines)} pair${totalPairs(lines) === 1 ? '' : 's'}`,
    `Received by ${input.ptName}`,
  ]
  return (input.test ? ['TEST — nothing is real', ...out] : out).join('\n')
}

/** A SKU the restock screen can take: CM's list (active zone rows). */
export interface IncomingPick { product_id: string; sku: string; name: string; barcode: string | null; image_url: string | null; category: string }

export type IncomingScan<T> = { state: 'added'; item: T } | { state: 'not_listed'; code: string }

/** A scan: the listed SKU with that barcode (same 12/13-digit rule as Sell), or "not sold here". */
export function resolveIncomingScan<T extends IncomingPick>(listed: readonly T[], code: string): IncomingScan<T> {
  const item = findByBarcode(listed.filter((t) => t.barcode), code)
  return item ? { state: 'added', item } : { state: 'not_listed', code }
}

/** Storage path (no extension) for the optional box photo. Test photos live under test/. */
export function incomingPhotoPath(clientId: string, test: boolean): string {
  return `${test ? 'test/' : ''}incoming/${clientId}`
}
