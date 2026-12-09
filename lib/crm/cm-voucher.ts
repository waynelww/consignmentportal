// Central Market side of Xocks Card: readable errors for the till, and the voucher lookup the till uses.
import type { SupabaseClient } from '@supabase/supabase-js'
import { isCardCode } from './codes'
import { checkVoucher, type CardVoucher } from './voucher-rules'

const MESSAGES: Record<string, { status: number; error: string }> = {
  'CRM:VOUCHER_NOT_FOUND': { status: 404, error: 'That Xocks Card code is not recognised. Check the code and try again.' },
  'CRM:ALREADY_USED': { status: 409, error: 'This Xocks Card has already been used.' },
  'CRM:NOT_ACTIVE': { status: 409, error: 'This Xocks Card is not active yet. Please try again shortly.' },
  'CRM:EXPIRED': { status: 400, error: 'This Xocks Card has expired.' },
  'CRM:BELOW_MIN': { status: 400, error: 'The cart is below the minimum spend for this Xocks Card.' },
  'CRM:AMOUNT_MISMATCH': { status: 400, error: 'The cart changed. Check the total and try again.' },
  'CRM:SALE_EXISTS_WITHOUT_VOUCHER': { status: 409, error: 'This sale was already recorded. Check the sales list.' },
}

/** Maps a CRM:CODE raised by crm_record_cm_sale to a till message. Returns null if it is not a CRM error. */
export function crmDbError(message: string): { status: number; error: string } | null {
  const m = message.match(/CRM:[A-Z_]+/)
  if (!m) return null
  return MESSAGES[m[0]] ?? { status: 400, error: 'The Xocks Card could not be used. Try again or ask an admin.' }
}

export type VoucherLookup =
  | { found: true; voucher: CardVoucher & { id: string } }
  | { found: false; error: string; status: number }

/** Reads the voucher by its typed code. Never reveals the member's details to the till. */
export async function lookupCardVoucher(db: SupabaseClient, rawCode: string): Promise<VoucherLookup> {
  const code = rawCode.trim().toUpperCase()
  if (!isCardCode(code)) return { found: false, status: 404, error: 'That Xocks Card code is not recognised. Check the code and try again.' }
  const { data } = await db
    .from('crm_vouchers')
    .select('id, code, percent, min_spend, valid_until, redeemed_at, deactivate_status')
    .eq('code', code)
    .maybeSingle()
  if (!data) return { found: false, status: 404, error: 'That Xocks Card code is not recognised. Check the code and try again.' }
  return {
    found: true,
    voucher: {
      id: data.id, code: data.code, percent: Number(data.percent), min_spend: Number(data.min_spend),
      valid_until: data.valid_until, redeemed_at: data.redeemed_at, deactivate_status: data.deactivate_status,
    },
  }
}

/** The till's pre-check: the same rules the sale re-checks. */
export function tillCheck(v: CardVoucher, subtotal: number, now = new Date()) {
  return checkVoucher(v, subtotal, now)
}
