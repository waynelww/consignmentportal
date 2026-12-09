// Xocks Card registration: one member per WhatsApp number AND per email, one personal Shopify code each.
// Order of work: member + consents in the database, voucher row (pending), then the Shopify code,
// then the voucher is marked active. If Shopify is down the voucher stays pending and the next
// submit finishes it (same code, or the existing Shopify code if the first create did land).
import type { SupabaseClient } from '@supabase/supabase-js'
import { generateCardCode, maskCardCode } from './codes'
import { CARD_SETTING_KEYS, parseCardSettings, type CardSettings } from './config'
import { NOTICE_VERSION } from './privacy-notice'
import { createCardDiscount, findCardDiscountByCode } from './shopify'

export const CARD_SHOP_URL = (code: string) => `https://xocks.co/discount/${encodeURIComponent(code)}`

export interface RegisterInput {
  first_name: string
  whatsapp: string        // already normalised: +60…
  email: string           // lower-cased
  birthday_month: number
  store_id: string
  src: string | null
  lucky_draw_opt_in: boolean
  lang: 'en' | 'ms'
  user_agent: string | null
}

export interface VoucherView {
  code: string
  expires_at: string
  percent: number
  min_spend: number
  shop_url: string
}

export type RegisterResult =
  | { status: 'created'; voucher: VoucherView }
  | { status: 'existing'; masked_code: string; expires_at: string; voucher_status: 'active' | 'pending' }
  | { status: 'error'; error: string; retryable: boolean }

async function loadSettings(db: SupabaseClient): Promise<CardSettings> {
  const { data } = await db.from('settings').select('key, value').in('key', [...CARD_SETTING_KEYS])
  return parseCardSettings((data ?? []) as { key: string; value: string | null }[])
}

interface VoucherRow {
  id: string
  code: string
  shopify_status: 'pending' | 'active' | 'failed'
  shopify_discount_id: string | null
  percent: number
  min_spend: number
  valid_until: string
}

/** Turns a pending voucher into an active Shopify code. Returns false if Shopify is unavailable. */
async function activateVoucher(db: SupabaseClient, v: VoucherRow): Promise<boolean> {
  if (v.shopify_status === 'active' && v.shopify_discount_id) return true
  let discountId: string | null = null
  try {
    discountId = await createCardDiscount({
      code: v.code,
      percent: Number(v.percent),
      minSpend: Number(v.min_spend),
      startsAt: new Date(),
      endsAt: new Date(v.valid_until),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/taken|already|exists|unique/i.test(msg)) {
      // Our earlier create did land (or someone else holds this exact code). Look it up.
      discountId = await findCardDiscountByCode(v.code).catch(() => null)
    }
    if (!discountId) {
      console.error('[crm register] Shopify create failed, voucher stays pending', v.code, msg)
      return false
    }
  }
  const { error } = await db.from('crm_vouchers')
    .update({ shopify_status: 'active', shopify_discount_id: discountId, updated_at: new Date().toISOString() })
    .eq('id', v.id)
  return !error
}

async function findExisting(db: SupabaseClient, whatsapp: string, email: string) {
  const { data } = await db
    .from('crm_members')
    .select('id, whatsapp, email')
    .or(`whatsapp.eq."${whatsapp.replace(/"/g, '')}",email.eq."${email.replace(/"/g, '')}"`)
  const rows = (data ?? []) as { id: string; whatsapp: string; email: string }[]
  if (!rows.length) return null
  const primary = rows.find((r) => r.whatsapp === whatsapp) ?? rows[0]
  if (rows.length > 1 && rows.some((r) => r.id !== primary.id)) {
    await db.from('crm_flags').insert({
      kind: 'duplicate_identity', member_id: primary.id,
      detail: `Registration with WhatsApp ${whatsapp} and email ${email} matched two different members. The first match was shown.`,
    })
  }
  return primary
}

async function existingResult(db: SupabaseClient, memberId: string): Promise<RegisterResult> {
  const { data: v } = await db.from('crm_vouchers').select('*').eq('member_id', memberId).maybeSingle()
  if (!v) return { status: 'error', error: 'Your card is being prepared. Please try again in a moment.', retryable: true }
  if (v.shopify_status !== 'active') {
    const ok = await activateVoucher(db, v as VoucherRow)
    if (!ok) return { status: 'error', error: 'We could not create your card just now. Please try again in a few minutes.', retryable: true }
  }
  return {
    status: 'existing',
    masked_code: maskCardCode(v.code),
    expires_at: v.valid_until,
    voucher_status: 'active',
  }
}

export async function registerCard(db: SupabaseClient, input: RegisterInput, now: Date = new Date()): Promise<RegisterResult> {
  const found = await findExisting(db, input.whatsapp, input.email)
  if (found) return existingResult(db, found.id)

  const settings = await loadSettings(db)
  const consentAt = now.toISOString()

  const { data: member, error: memberErr } = await db.from('crm_members').insert({
    first_name: input.first_name,
    whatsapp: input.whatsapp,
    email: input.email,
    birthday_month: input.birthday_month,
    source_store_id: input.store_id,
    signup_src: input.src,
    privacy_notice_version: NOTICE_VERSION,
    privacy_consented_at: consentAt,
    lucky_draw_opt_in: input.lucky_draw_opt_in,
    lucky_draw_consented_at: consentAt,
  }).select('id').single()

  if (memberErr || !member) {
    if (memberErr?.code === '23505') {
      // Another submit won the race for this number or email: show that card.
      const raced = await findExisting(db, input.whatsapp, input.email)
      if (raced) return existingResult(db, raced.id)
    }
    console.error('[crm register] member insert failed', memberErr)
    return { status: 'error', error: 'Something went wrong. Please try again.', retryable: true }
  }

  await db.from('crm_consents').insert([
    { member_id: member.id, kind: 'privacy', granted: true, notice_version: NOTICE_VERSION, lang: input.lang, recorded_at: consentAt },
    { member_id: member.id, kind: 'lucky_draw', granted: input.lucky_draw_opt_in, notice_version: NOTICE_VERSION, lang: input.lang, recorded_at: consentAt },
  ])

  const validUntil = new Date(now.getTime() + settings.valid_days * 86_400_000)
  let voucher: VoucherRow | null = null
  for (let attempt = 0; attempt < 5 && !voucher; attempt++) {
    const { data, error } = await db.from('crm_vouchers').insert({
      member_id: member.id,
      code: generateCardCode(),
      shopify_status: 'pending',
      percent: settings.offer_percent,
      min_spend: settings.min_spend,
      valid_from: consentAt,
      valid_until: validUntil.toISOString(),
    }).select('id, code, shopify_status, shopify_discount_id, percent, min_spend, valid_until').single()
    if (data) voucher = data as VoucherRow
    else if (error?.code !== '23505') {
      console.error('[crm register] voucher insert failed', error)
      break
    }
  }
  if (!voucher) return { status: 'error', error: 'Something went wrong. Please try again.', retryable: true }

  const ok = await activateVoucher(db, voucher)
  if (!ok) return { status: 'error', error: 'We saved your details but could not create your card just now. Please submit again in a few minutes.', retryable: true }

  return {
    status: 'created',
    voucher: {
      code: voucher.code,
      expires_at: voucher.valid_until,
      percent: Number(voucher.percent),
      min_spend: Number(voucher.min_spend),
      shop_url: CARD_SHOP_URL(voucher.code),
    },
  }
}

