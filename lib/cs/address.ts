// Customer service address change (SOP change_address). Runs on Approve while testing, and
// automatically once change_address is switched to auto. The changes happen FIRST; the
// confirmation is saved/sent only on success. Every step is a cs_events row; the old → new
// address is written to cs_events only (never to logs or run summaries).
//
//   a) live re-check: Shopify unfulfilled and not cancelled; the Flexship DO missing or Pending
//   b) Shopify orderUpdate shippingAddress, read back and compared
//   c) Flexship edit form, only when the DO exists and is Pending (lib/flexship/edit.ts)
//   d) not in Flexship → Shopify alone is enough
import type { SupabaseClient } from '@supabase/supabase-js'
import { FlexshipClient, type FlexshipReader } from '@/lib/flexship/client'
import { changeFlexshipAddress, type FlexshipEditClient, type FlexshipEditResult } from '@/lib/flexship/edit'
import { dbSessionStore } from '@/lib/flexship/session'
import { canonicalFlexshipStatus } from '@/lib/orders/stages'
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'
import type { NewAddress } from './types'

export const MY_STATES: { code: string; name: string; aliases: string[] }[] = [
  { code: 'JHR', name: 'Johor', aliases: ['johor', 'johor bahru'] },
  { code: 'KDH', name: 'Kedah', aliases: ['kedah'] },
  { code: 'KTN', name: 'Kelantan', aliases: ['kelantan'] },
  { code: 'KUL', name: 'Kuala Lumpur', aliases: ['kuala lumpur', 'kl', 'wp kuala lumpur', 'wilayah persekutuan kuala lumpur'] },
  { code: 'LBN', name: 'Labuan', aliases: ['labuan', 'wp labuan'] },
  { code: 'MLK', name: 'Melaka', aliases: ['melaka', 'malacca'] },
  { code: 'NSN', name: 'Negeri Sembilan', aliases: ['negeri sembilan', 'n sembilan', 'ns'] },
  { code: 'PHG', name: 'Pahang', aliases: ['pahang'] },
  { code: 'PNG', name: 'Penang', aliases: ['penang', 'pulau pinang', 'pinang'] },
  { code: 'PRK', name: 'Perak', aliases: ['perak'] },
  { code: 'PLS', name: 'Perlis', aliases: ['perlis'] },
  { code: 'PJY', name: 'Putrajaya', aliases: ['putrajaya', 'wp putrajaya'] },
  { code: 'SBH', name: 'Sabah', aliases: ['sabah'] },
  { code: 'SWK', name: 'Sarawak', aliases: ['sarawak'] },
  { code: 'SGR', name: 'Selangor', aliases: ['selangor'] },
  { code: 'TRG', name: 'Terengganu', aliases: ['terengganu', 'trengganu'] },
]
export function myState(text: string): { code: string; name: string } | null {
  const t = text.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
  const hit = MY_STATES.find((s) => s.code.toLowerCase() === t || s.aliases.includes(t))
  return hit ? { code: hit.code, name: hit.name } : null
}

/** The full address as the customer reads it in the confirmation. */
export function fmtAddress(a: NewAddress): string {
  return [a.name, a.phone, a.address1, a.address2, `${a.zip} ${a.city}`, a.province, 'Malaysia'].filter((x) => x && x.trim()).join(', ')
}

/** Which required parts are missing (never guessed). */
export function missingParts(a: Partial<NewAddress> | null): string[] {
  if (!a) return ['unit/house no.', 'street', 'postcode', 'city', 'state']
  const out: string[] = []
  if (!a.address1?.trim() || !/\d/.test(a.address1)) out.push('unit/house no.')
  if (!a.address1?.trim() || a.address1.trim().length < 6) out.push('street')
  if (!/^\d{5}$/.test(a.zip?.trim() ?? '')) out.push('postcode')
  if (!a.city?.trim()) out.push('city')
  if (!a.province?.trim() || !myState(a.province)) out.push('state')
  return [...new Set(out)]
}

export interface ShopifyOrderLive {
  id: string
  name: string
  email: string | null
  phone: string | null
  fulfillmentStatus: string
  cancelled: boolean
  shipping: { name: string; phone: string | null; address1: string; address2: string | null; city: string; zip: string; provinceCode: string | null; countryCode: string | null } | null
}

export interface AddressDeps {
  shopifyOrder(orderName: string): Promise<ShopifyOrderLive | null>
  shopifyUpdate(orderId: string, a: NewAddress, provinceCode: string): Promise<{ ok: boolean; error?: string }>
  /** A signed-in Flexship client (the tracker's saved session); call end() when done. */
  flexship(): Promise<{ reader: FlexshipReader; edit: FlexshipEditClient; end(): Promise<void> }>
}

const ORDER_FIELDS = `id name email phone displayFulfillmentStatus cancelledAt
  shippingAddress { name phone address1 address2 city zip provinceCode countryCodeV2 }`

export function httpAddressDeps(db: SupabaseClient): AddressDeps {
  return {
    shopifyOrder: async (orderName) => {
      const r = await shopifyGraphQL<{ orders: { edges: { node: Record<string, unknown> }[] } }>(
        `query CsOrder($q: String!) { orders(first: 1, query: $q) { edges { node { ${ORDER_FIELDS} } } } }`,
        { q: `name:${orderName}` },
      )
      const n = r.orders.edges[0]?.node as Record<string, unknown> | undefined
      if (!n) return null
      const s = n.shippingAddress as Record<string, string | null> | null
      return {
        id: String(n.id), name: String(n.name), email: (n.email as string) ?? null, phone: (n.phone as string) ?? null,
        fulfillmentStatus: String(n.displayFulfillmentStatus ?? ''), cancelled: !!n.cancelledAt,
        shipping: s ? { name: s.name ?? '', phone: s.phone, address1: s.address1 ?? '', address2: s.address2, city: s.city ?? '', zip: s.zip ?? '', provinceCode: s.provinceCode, countryCode: s.countryCodeV2 } : null,
      }
    },
    shopifyUpdate: async (orderId, a, provinceCode) => {
      const parts = a.name.trim().split(/\s+/)
      const lastName = parts.length > 1 ? parts.pop()! : ''
      const r = await shopifyGraphQL<{ orderUpdate: { userErrors: { field: string[] | null; message: string }[] } }>(
        `mutation CsAddress($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }`,
        {
          input: {
            id: orderId,
            shippingAddress: {
              firstName: parts.join(' '), lastName, phone: a.phone, address1: a.address1, address2: a.address2 || null,
              city: a.city, zip: a.zip, provinceCode, countryCode: 'MY',
            },
          },
        },
      )
      const errs = r.orderUpdate?.userErrors ?? []
      return errs.length ? { ok: false, error: errs.map((e) => e.message).join('; ').slice(0, 200) } : { ok: true }
    },
    flexship: async () => {
      const c = new FlexshipClient(undefined, undefined, { session: dbSessionStore(db), deadline: Date.now() + 120_000 })
      await c.signIn()
      return { reader: c, edit: c, end: () => c.keepSession() }
    },
  }
}

export type AddressOutcome =
  | { kind: 'ok'; flexship: 'updated' | 'not_in_flexship' }
  | { kind: 'partial'; reason: string; doId: string | null }
  | { kind: 'too_late'; reason: string; dispatched: boolean }
  | { kind: 'failed'; reason: string }
  | { kind: 'mismatch'; reason: string }

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').replace(/^60/, '0')

export async function runAddressChange(
  db: SupabaseClient,
  deps: AddressDeps,
  p: { conversationId: string; orderName: string; address: NewAddress; senderEmail: string | null; senderText: string; actor: string },
): Promise<AddressOutcome> {
  const log = async (kind: string, body: string) => {
    await db.from('cs_events').insert({ conversation_id: p.conversationId, kind, actor: p.actor, body })
  }
  const missing = missingParts(p.address)
  if (missing.length) {
    await log('address_check', `Address incomplete (${missing.join(', ')}): nothing changed`)
    return { kind: 'failed', reason: `the new address is missing: ${missing.join(', ')}` }
  }
  const state = myState(p.address.province)!

  // a) Live re-check.
  let order: ShopifyOrderLive | null
  try {
    order = await deps.shopifyOrder(p.orderName)
  } catch (e) {
    await log('address_check', `Shopify read failed: ${(e as Error).message.slice(0, 160)}`)
    return { kind: 'failed', reason: 'could not read the order in Shopify' }
  }
  if (!order) {
    await log('address_check', `${p.orderName} not found in Shopify`)
    return { kind: 'failed', reason: `${p.orderName} not found in Shopify` }
  }
  const emailOk = !!order.email && !!p.senderEmail && order.email.toLowerCase() === p.senderEmail.toLowerCase()
  const orderPhones = [order.phone, order.shipping?.phone].map(digits).filter((d) => d.length >= 9)
  const phoneOk = orderPhones.some((d) => digits(p.senderText.replace(/[^\d+]/g, ' ')).includes(d) || p.senderText.replace(/\D/g, '').includes(d.replace(/^0/, '')))
  if (!emailOk && !phoneOk) {
    await log('address_check', 'Sender does not match the order email or phone: nothing changed')
    return { kind: 'mismatch', reason: "the sender's email/phone doesn't match the order" }
  }
  if (order.cancelled) {
    await log('address_check', 'Order is cancelled in Shopify: nothing changed')
    return { kind: 'too_late', reason: 'the order is cancelled', dispatched: false }
  }
  if (order.fulfillmentStatus !== 'UNFULFILLED') {
    await log('address_check', `Shopify says ${order.fulfillmentStatus}: too late, nothing changed`)
    return { kind: 'too_late', reason: 'the order is already fulfilled', dispatched: true }
  }

  let fx: Awaited<ReturnType<AddressDeps['flexship']>> | null = null
  let doId: string | null = null
  let doStatus: string | null = null
  try {
    try {
      fx = await deps.flexship()
      const row = await fx.reader.findOrder(p.orderName.replace('#', ''))
      if (!row.ok) throw new Error(row.reason)
      doId = row.data?.deliveryOrderId ?? null
      doStatus = row.data ? canonicalFlexshipStatus(row.data.status) ?? row.data.status : null
    } catch (e) {
      await log('address_check', `Flexship read failed: ${(e as Error).message.slice(0, 160)}: nothing changed`)
      return { kind: 'failed', reason: 'could not read the order in Flexship' }
    }
    if (doId && doStatus !== 'Pending') {
      await log('address_check', `Flexship DO ${doId} is ${doStatus ?? 'unknown'}: too late, nothing changed`)
      return { kind: 'too_late', reason: `already being packed (${doStatus ?? 'unknown'})`, dispatched: /stock out|delivered|complete distribution/i.test(doStatus ?? '') }
    }
    await log('address_check', `OK to change: Shopify unfulfilled; Flexship ${doId ? `DO ${doId} Pending` : 'no Delivery Order yet'}`)

    // b) Shopify.
    const before = order.shipping
    const upd = await deps.shopifyUpdate(order.id, p.address, state.code).catch((e) => ({ ok: false, error: (e as Error).message.slice(0, 160) }))
    if (!upd.ok) {
      await log('address_shopify', `Shopify update failed: ${upd.error}`)
      return { kind: 'failed', reason: 'Shopify refused the address change' }
    }
    const back = await deps.shopifyOrder(p.orderName).catch(() => null)
    const s = back?.shipping
    const same = !!s && s.address1.trim() === p.address.address1.trim() && s.zip.trim() === p.address.zip.trim() && s.city.trim().toLowerCase() === p.address.city.trim().toLowerCase() && (s.provinceCode ?? '') === state.code
    if (!same) {
      await log('address_shopify', 'Shopify update sent, but the read-back does not match')
      return { kind: 'failed', reason: "Shopify didn't keep the new address" }
    }
    await log('address_shopify', `Shopify address changed: ${before ? `${before.address1}, ${before.zip} ${before.city} ${before.provinceCode ?? ''}` : '(none)'} → ${fmtAddress(p.address)}`)

    // c/d) Flexship.
    if (!doId) {
      await log('address_flexship', 'Not in Flexship yet: Shopify alone is enough (the order goes to Flexship with the new address)')
      return { kind: 'ok', flexship: 'not_in_flexship' }
    }
    let r: FlexshipEditResult
    try {
      r = await changeFlexshipAddress(fx.edit, doId, {
        name: p.address.name, phone: p.address.phone, address: [p.address.address1, p.address.address2].filter((x) => x?.trim()).join(', '),
        postcode: p.address.zip, city: p.address.city, state: state.name,
      })
    } catch (e) {
      r = { ok: false, submitted: true, reason: (e as Error).message.slice(0, 160) }
    }
    if (!r.ok) {
      await log('address_flexship', `Flexship not updated (${r.submitted ? 'submitted, not verified' : 'not submitted'}): ${r.reason}`)
      return { kind: 'partial', reason: r.reason, doId }
    }
    await log('address_flexship', `Flexship DO ${doId} address changed: ${r.old.address ?? ''}, ${r.old.postcode ?? ''} ${r.old.city ?? ''} → ${fmtAddress(p.address)} (verified on the order page)`)
    return { kind: 'ok', flexship: 'updated' }
  } finally {
    await fx?.end().catch(() => {})
  }
}
