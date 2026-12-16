// Central Market parked sync items: pure rules shared by the park route, the admin page
// and scripts/test-cm.ts. A parked item is a queued till action the server could never
// accept (its shift closed or was wiped, or its PT / mode no longer fits). A PT never
// deletes one; the admin applies it to the shift open now, or discards it with a note.

export type ParkedKind = 'sale' | 'void' | 'refill' | 'writeoff' | 'exchange' | 'end_shift' | 'incoming'
export type ParkedStatus = 'parked' | 'applied' | 'discarded'

export const PARKED_KIND_LABEL: Record<ParkedKind, string> = {
  sale: 'Sale',
  void: 'Void',
  refill: 'Refill',
  writeoff: 'Damaged sock',
  exchange: 'Online exchange',
  end_shift: 'End-of-shift count',
  incoming: 'Restock count',
}

export const PARKED_REFUSAL_LABEL: Record<string, string> = {
  NO_OPEN_SHIFT: 'Its shift had closed (or was wiped by Reset test data)',
  NOT_ON_SHIFT: 'The PT was no longer on the shift',
  MODE_MISMATCH: 'Real / test mode did not match',
}

/**
 * Sales and end-of-shift counts cannot be applied: their money and counts belong to the
 * shift that closed. They can only be discarded with a note. Mirrors cm_resolve_parked.
 */
export function canApplyParked(kind: string): boolean {
  return kind === 'refill' || kind === 'writeoff' || kind === 'exchange' || kind === 'void' || kind === 'incoming'
}

/** A discard note needs at least 3 letters (mirrors cm_resolve_parked). */
export function discardNoteOk(note: string | null | undefined): boolean {
  return ((note ?? '').match(/\p{L}/gu) ?? []).length >= 3
}

/** Every product a parked payload names (refill, write-off, exchange, restock lines). */
export function parkedProductIds(payload: Record<string, unknown> | null | undefined): string[] {
  if (!payload) return []
  const ids = new Set<string>()
  const add = (v: unknown) => { if (typeof v === 'string') ids.add(v) }
  add(payload.product_id)
  for (const key of ['items', 'returned', 'given', 'display', 'back']) {
    const list = payload[key]
    if (Array.isArray(list)) for (const row of list) add((row as { product_id?: unknown })?.product_id)
  }
  return [...ids]
}

/** A short "iPhone · Safari (signed in: A, B)" label for the device that handed the item over. */
export function deviceLabel(userAgent: string | null | undefined, signedIn: string[]): string {
  const ua = userAgent ?? ''
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Device'
  const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Edg\//.test(ua) ? 'Edge'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ''
  const who = signedIn.length > 0 ? ` (signed in: ${signedIn.join(', ')})` : ''
  return `${device}${browser ? ` · ${browser}` : ''}${who}`.slice(0, 200)
}
