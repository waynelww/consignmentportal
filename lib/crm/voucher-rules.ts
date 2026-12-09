// Xocks Card voucher rules, shared by the public page, the online webhook and the Central Market till.
// Pure. The database re-checks the same rules inside crm_record_cm_sale (see the migration).
import { evaluateDiscount, type DiscountLine } from '@/lib/pos/discounts'

export interface CardVoucher {
  code: string
  percent: number          // e.g. 10
  min_spend: number        // RM, subtotal must be >= this
  valid_until: string      // ISO timestamp
  redeemed_at: string | null
  deactivate_status: 'pending' | 'done' | 'failed' | null
  expired_at?: string | null
}

export type VoucherCheck =
  | { ok: true }
  | { ok: false; error: string; reason: 'redeemed' | 'expired' | 'below_min' | 'not_active' }

/** Can this voucher be used now for a cart of this subtotal (RM)? */
export function checkVoucher(v: CardVoucher, subtotal: number, now: Date = new Date()): VoucherCheck {
  if (v.redeemed_at) return { ok: false, reason: 'redeemed', error: 'This Xocks Card has already been used.' }
  if (v.expired_at || new Date(v.valid_until).getTime() <= now.getTime()) {
    return { ok: false, reason: 'expired', error: 'This Xocks Card has expired.' }
  }
  if (subtotal + 1e-9 < v.min_spend) {
    return { ok: false, reason: 'below_min', error: `The cart must be at least RM${v.min_spend.toFixed(2)} to use this Xocks Card.` }
  }
  return { ok: true }
}

/** The voucher's RM discount on a cart, using the event engine's rounding (to the sen). */
export function cardDiscountAmount(percent: number, lines: DiscountLine[]): number {
  return evaluateDiscount({ type: 'percent', params: { pct: percent } }, lines).amount
}

export function cardLabel(percent: number): string {
  return `Xocks Card ${percent}%`
}
