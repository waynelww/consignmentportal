import type { SupabaseClient } from '@supabase/supabase-js'
import { findOrCreateCustomerByPhone } from '@/lib/shopify/gang-perk'
import { createBuy5Free1Discount, createFreePairDiscount, createLifetimeDiscount } from '@/lib/shopify/gang-codes'

export interface FirstTimerCodes {
  freepair_code: string | null
  lifetime_code: string | null
  buy5_code: string | null
}

// No O, I, L or 0 — codes get read out loud over WhatsApp and typed on
// phones, so every character must be unambiguous.
const SAFE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ123456789'

function randomSafe(length: number): string {
  return Array.from({ length }, () => SAFE_CHARS[Math.floor(Math.random() * SAFE_CHARS.length)]).join('')
}

// "Wayne Lim" -> "WAYNE15" + 3 safe chars => WAYNE15UFG
function lifetimeCodeFor(name: string): string {
  const first = (name.trim().split(/\s+/)[0] ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 10)
  return `${first || 'GANG'}15${randomSafe(3)}`
}

function freePairCodeFor(): string {
  return `JOINGANG-${randomSafe(6)}`
}

// "Amy Lee" -> "AMY-FREE6-K3X" — the standing buy-5-free-1 member deal.
function buy5CodeFor(name: string): string {
  const first = (name.trim().split(/\s+/)[0] ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 10)
  return `${first || 'GANG'}-FREE6-${randomSafe(3)}`
}

// Creates the member's personal Buy 5 Free 1 code on Shopify and stores it.
// Collision on the random suffix just rolls a fresh one.
async function grantBuy5(
  supabase: SupabaseClient,
  memberId: string,
  customerId: string,
  name: string,
): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = buy5CodeFor(name)
    try {
      await createBuy5Free1Discount(customerId, code)
      const { error: saveErr } = await supabase
        .from('gang_members')
        .update({ buy5_code: code, buy5_granted_at: new Date().toISOString() })
        .eq('id', memberId)
      if (saveErr) throw new Error(saveErr.message)
      return code
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!/taken|exists|duplicate|unique/i.test(msg)) {
        console.error('[grantBuy5] failed, will retry later', memberId, err)
        return null
      }
      // collision — loop rolls a fresh suffix
    }
  }
  return null
}

/**
 * Backfill path for members who verified before the Buy 5 Free 1 deal
 * existed: creates their personal code the first time they open their
 * member wallet. No-op when the code already exists; returns null (and
 * retries on the next view) when Shopify is unreachable.
 */
export async function ensureBuy5Code(supabase: SupabaseClient, memberId: string): Promise<string | null> {
  const { data: member, error } = await supabase
    .from('gang_members')
    .select('phone, name, email, shopify_customer_id, buy5_code')
    .eq('id', memberId)
    .single()
  if (error || !member) return null
  if (member.buy5_code) return member.buy5_code

  let customerId = member.shopify_customer_id as string | null
  try {
    if (!customerId) {
      customerId = await findOrCreateCustomerByPhone(member.phone, member.name, member.email ?? '')
      await supabase.from('gang_members').update({ shopify_customer_id: customerId }).eq('id', memberId)
    }
  } catch (err) {
    console.error('[ensureBuy5Code] Shopify customer lookup failed, will retry later', memberId, err)
    return null
  }
  return grantBuy5(supabase, memberId, customerId, member.name)
}

/**
 * Issues a first-timer's two personal Shopify codes — the one-time
 * RM14-off "free pair" and the name-based lifetime 15% — and stores
 * them on the member row. Idempotent per code: each is only generated if
 * its column is still null, so a partial failure retries just the missing
 * one on the next verification pass. The caller decides WHO is a first
 * timer (first-ever verified order); this only handles the granting.
 */
export async function grantFirstTimerCodes(
  supabase: SupabaseClient,
  memberId: string,
): Promise<FirstTimerCodes | null> {
  let { data: member, error } = await supabase
    .from('gang_members')
    .select('phone, name, email, shopify_customer_id, freepair_code, lifetime_code, buy5_code')
    .eq('id', memberId)
    .single()

  // Until the 20261203 migration runs, buy5_code may not exist yet — grant
  // the two original codes and skip the buy-5 deal for now.
  let hasBuy5Column = true
  if (error && /buy5_code/.test(error.message)) {
    hasBuy5Column = false
    ;({ data: member, error } = await supabase
      .from('gang_members')
      .select('phone, name, email, shopify_customer_id, freepair_code, lifetime_code')
      .eq('id', memberId)
      .single())
  }

  if (error || !member) {
    console.error('[grantFirstTimerCodes] could not load member', memberId, error)
    return null
  }

  const existingBuy5 = hasBuy5Column
    ? ((member as { buy5_code?: string | null }).buy5_code ?? null)
    : null

  if (member.freepair_code && member.lifetime_code && (existingBuy5 || !hasBuy5Column)) {
    return {
      freepair_code: member.freepair_code,
      lifetime_code: member.lifetime_code,
      buy5_code: existingBuy5,
    }
  }

  let customerId = member.shopify_customer_id as string | null
  try {
    if (!customerId) {
      customerId = await findOrCreateCustomerByPhone(member.phone, member.name, member.email ?? '')
      await supabase.from('gang_members').update({ shopify_customer_id: customerId }).eq('id', memberId)
    }
  } catch (err) {
    console.error('[grantFirstTimerCodes] Shopify customer lookup failed, will retry later', memberId, err)
    return null
  }

  let freepair = member.freepair_code as string | null
  let lifetime = member.lifetime_code as string | null

  if (!freepair) {
    try {
      const code = freePairCodeFor()
      await createFreePairDiscount(customerId, code)
      await supabase
        .from('gang_members')
        .update({ freepair_code: code, freepair_granted_at: new Date().toISOString() })
        .eq('id', memberId)
      freepair = code
    } catch (err) {
      console.error('[grantFirstTimerCodes] free pair grant failed, will retry later', memberId, err)
    }
  }

  if (!lifetime) {
    // Suffix collisions (in our DB via the unique index, or on Shopify's
    // side) just roll a new suffix and try again.
    for (let attempt = 0; attempt < 5 && !lifetime; attempt++) {
      const code = lifetimeCodeFor(member.name)
      try {
        await createLifetimeDiscount(customerId, code)
        const { error: saveErr } = await supabase
          .from('gang_members')
          .update({ lifetime_code: code, lifetime_granted_at: new Date().toISOString() })
          .eq('id', memberId)
        if (saveErr) throw new Error(saveErr.message)
        lifetime = code
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!/taken|exists|duplicate|unique/i.test(msg)) {
          console.error('[grantFirstTimerCodes] lifetime grant failed, will retry later', memberId, err)
          break
        }
        // collision — loop rolls a fresh suffix
      }
    }
  }

  let buy5 = existingBuy5
  if (hasBuy5Column && !buy5) {
    buy5 = await grantBuy5(supabase, memberId, customerId, member.name)
  }

  if (!freepair && !lifetime && !buy5) return null
  return { freepair_code: freepair, lifetime_code: lifetime, buy5_code: buy5 }
}

/** True when the member has exactly this many valid submissions — used to
 *  detect "this verification is their first ever". */
export async function countValidSubmissions(supabase: SupabaseClient, memberId: string): Promise<number> {
  const { count } = await supabase
    .from('gang_order_submissions')
    .select('id', { count: 'exact', head: true })
    .eq('member_id', memberId)
    .eq('status', 'valid')
  return count ?? 0
}
