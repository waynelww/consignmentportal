// Central Market handover by QR and spot check: the pure rules. No database, no Node
// APIs, so the till (browser) and the server share one copy. The server adds the random
// token and its hash in handover-token.ts; the database work is in handover-db.ts.
//
// Blind-count rule: nothing in this file returns a quantity to a PT. Counts are compared
// here and only the SKU ids that differ leave the function (see handover-view.ts).

/** 31 characters: no 0, 1, I, L or O, so a code read aloud or typed is hard to misread. */
export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const SHORT_CODE_LENGTH = 6
/** Matches the CHECK on cm_handover_tokens.short_code. */
export const SHORT_CODE_PATTERN = /^[2-9A-HJKMNP-Z]{6}$/

/** The ten denominations the till counts (RM notes, then 50 to 5 sen), keyed as the server stores them. */
export const CASH_DENOMS = ['100', '50', '20', '10', '5', '1', '0.5', '0.2', '0.1', '0.05'] as const
export const DENOM_SEN: Record<(typeof CASH_DENOMS)[number], number> = {
  '100': 10000, '50': 5000, '20': 2000, '10': 1000, '5': 500, '1': 100, '0.5': 50, '0.2': 20, '0.1': 10, '0.05': 5,
}

export const CASH_MODES = ['total', 'denominations'] as const
export type CashMode = (typeof CASH_MODES)[number]

export const SETTING_DEFAULTS = { tokenMinutes: 10, spotSkus: 5, cashMode: 'total' as CashMode }

/** Reads the three handover settings, clamped to safe ranges. Missing or bad values use the defaults. */
export function readHandoverSettings(rows: { key: string; value: string | null }[]): {
  tokenMinutes: number; spotSkus: number; cashMode: CashMode
} {
  const get = (k: string) => rows.find((r) => r.key === k)?.value ?? null
  const minutes = Number(get('cm_handover_token_minutes'))
  const spot = Number(get('cm_handover_spot_skus'))
  const mode = get('cm_handover_cash_mode')
  return {
    tokenMinutes: Number.isInteger(minutes) && minutes >= 1 && minutes <= 60 ? minutes : SETTING_DEFAULTS.tokenMinutes,
    spotSkus: Number.isInteger(spot) && spot >= 1 && spot <= 20 ? spot : SETTING_DEFAULTS.spotSkus,
    cashMode: mode === 'denominations' ? 'denominations' : 'total',
  }
}

/** Typed codes: spaces and dashes are ignored, case does not matter. Null when it cannot be a code. */
export function normalizeShortCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '')
  return SHORT_CODE_PATTERN.test(code) ? code : null
}

/** A short code from `rand(n)`, which returns an integer in [0, n). Pass crypto randomInt on the server. */
export function randomShortCode(rand: (n: number) => number): string {
  let out = ''
  for (let i = 0; i < SHORT_CODE_LENGTH; i++) out += SHORT_CODE_ALPHABET[rand(SHORT_CODE_ALPHABET.length)]
  return out
}

/** Sen in a breakdown: the sum of count x denomination. Keys outside the ten are ignored. */
export function breakdownSen(b: Partial<Record<string, number>>): number {
  return CASH_DENOMS.reduce((sum, k) => sum + (b[k] ?? 0) * DENOM_SEN[k], 0)
}

/** True when the breakdown has exactly the ten keys, each a whole count of 0 or more. */
export function isCompleteBreakdown(b: unknown): b is Record<(typeof CASH_DENOMS)[number], number> {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false
  const keys = Object.keys(b)
  if (keys.length !== CASH_DENOMS.length) return false
  return CASH_DENOMS.every((k) => {
    const v = (b as Record<string, unknown>)[k]
    return typeof v === 'number' && Number.isInteger(v) && v >= 0
  })
}

/** RM text ("12", "12.5", "12.50") to whole sen. Null for anything else (more than two decimals, letters). */
export function rmTextToSen(text: string): number | null {
  const t = text.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  const [whole, frac = ''] = t.split('.')
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'))
}

/** The outgoing cash in sen, from RM to the sen (no float drift). */
export function rmToSen(rm: number): number {
  return Math.round(rm * 100)
}

/** Fisher-Yates with an injected random source. */
export function shuffle<T>(items: readonly T[], rand: (n: number) => number): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1)
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export interface SpotLine {
  product_id: string
  /** DISPLAY on the shift's zone, from the server. Never leaves the server. */
  expected: number
  /** The outgoing PT's blind DISPLAY count. Never leaves the server. */
  outgoing: number
}

/**
 * The spot check: `size` SKUs. About half (rounded down) go to the SKUs where the outgoing
 * count differs most from expected (ties broken at random); the rest are random from the
 * whole list. If fewer SKUs differ, random ones fill the gap. The result is shuffled, so
 * neither the order nor the choice shows why a SKU was picked.
 */
export function pickSpotSkus(lines: readonly SpotLine[], size: number, rand: (n: number) => number): string[] {
  const n = Math.min(Math.max(0, Math.floor(size)), lines.length)
  if (n === 0) return []
  const shuffled = shuffle(lines, rand)
  const diffCount = Math.floor(n / 2)
  const differing = shuffled
    .filter((l) => l.outgoing !== l.expected)
    .sort((a, b) => Math.abs(b.outgoing - b.expected) - Math.abs(a.outgoing - a.expected))
  const picked = new Set<string>()
  for (const l of differing.slice(0, diffCount)) picked.add(l.product_id)
  for (const l of shuffled) {
    if (picked.size >= n) break
    picked.add(l.product_id)
  }
  return shuffle([...picked], rand)
}

/** The picked SKUs whose two counts differ (or are missing on either side). Returns SKU ids only. */
export function mismatchedLines(
  picked: readonly string[],
  reference: ReadonlyMap<string, number>,
  counted: ReadonlyMap<string, number>,
): string[] {
  return picked.filter((id) => {
    const r = reference.get(id)
    const c = counted.get(id)
    return r === undefined || c === undefined || r !== c
  })
}

/** Cash agrees only when both sides counted the same sen. */
export function cashAgrees(outgoingSen: number, incomingSen: number | null): boolean {
  return incomingSen !== null && outgoingSen === incomingSen
}

/** A PT-facing state. `expired` is only for a token that was not used or cancelled. */
export type HandoverState = 'waiting' | 'checking' | 'recount' | 'done' | 'cancelled' | 'expired'

export function handoverState(h: {
  used: boolean; cancelled: boolean; expired: boolean; round: number; kind: 'spot' | 'recount' | null
}): HandoverState {
  if (h.used) return 'done'
  if (h.cancelled) return 'cancelled'
  if (h.expired) return 'expired'
  if (h.round === 0 || h.kind === null) return 'waiting'
  return h.kind === 'recount' ? 'recount' : 'checking'
}

/** The message for a PT who hits a closed or expired handover. */
export function handoverClosedMessage(state: HandoverState): string | null {
  switch (state) {
    case 'done': return 'This handover is already done. Nothing more to do here.'
    case 'cancelled': return 'The outgoing PT cancelled this handover. Ask them to tap Hand over again.'
    case 'expired': return 'This handover code has expired. Ask the outgoing PT to tap Hand over again.'
    default: return null
  }
}
