// The "GDEX return pickup" card on a CS conversation: what it shows and what its buttons do.
// Admin + ops only (the route checks). The customer's address and phone are shown to the person
// preparing the pickup (pre-filled, editable) and sent only to GDEX: never logged.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CsConversation } from '@/lib/cs/types'
import type { ShopifyOrderLive } from '@/lib/cs/address'
import { myState } from '@/lib/cs/address'
import { envBanner, gdexConfig, GDEX_TRACKING_URL } from './env'
import {
  bookBlocker, loadGdexSettings, normalizeMobile, publicPickup, suggestPaymentRule, PAYMENT_LABELS, REASON_LABELS,
  type GdexDeps, type GdexPickup, type PickupReason,
} from './pickups'

export const CARD_TOPICS = new Set(['change_design', 'return_refund'])

export interface CardPrefill {
  order_no: string
  channel: 'web'
  reason: PickupReason
  payment_rule: 'free' | 'rm5_30_paid'
  payment_note: string | null
  sender_name: string
  sender_mobile: string
  sender_email: string
  sender_address1: string
  sender_address2: string
  sender_address3: string
  sender_postcode: string
  sender_city: string
  sender_state: string
  weight_kg: number
  /** Where the pre-fill came from (shown under the form). */
  source: 'shopify' | 'tracker' | 'none'
}

/** Pre-fill from the linked order: Shopify's shipping address when readable, else the tracker row. */
export async function prefillFor(
  db: SupabaseClient, conv: CsConversation, now: Date,
  shopifyOrder: ((orderName: string) => Promise<ShopifyOrderLive | null>) | null,
): Promise<CardPrefill> {
  const s = await loadGdexSettings(db)
  const reason: PickupReason = conv.topic === 'change_design' ? 'change_design' : conv.topic === 'return_refund' ? 'return_refund' : 'other'
  const orderNo = conv.shopify_order_name ?? ''
  type TrackerRow = { customer_name: string | null; email: string | null; phone: string | null; ship_state: string | null; delivered_at: string | null }
  let tracker: TrackerRow | null = null
  if (orderNo) {
    const { data } = await db.from('order_tracking').select('customer_name, email, phone, ship_state, delivered_at').eq('order_name', orderNo).limit(1)
    tracker = (data?.[0] as TrackerRow | undefined) ?? null
  }
  const pay = suggestPaymentRule(reason, tracker?.delivered_at ?? null, now)
  const base: CardPrefill = {
    order_no: orderNo, channel: 'web', reason, payment_rule: pay.rule, payment_note: pay.note,
    sender_name: tracker?.customer_name ?? conv.customer_name ?? '', sender_mobile: normalizeMobile(tracker?.phone),
    sender_email: tracker?.email ?? conv.customer_email ?? '', sender_address1: '', sender_address2: '', sender_address3: '',
    sender_postcode: '', sender_city: '', sender_state: tracker?.ship_state ? myState(tracker.ship_state)?.name ?? tracker.ship_state : '',
    weight_kg: s.weightKg, source: tracker ? 'tracker' : 'none',
  }
  if (orderNo && shopifyOrder) {
    try {
      const o = await shopifyOrder(orderNo)
      const a = o?.shipping
      if (a) {
        const state = MY_STATE_BY_CODE[a.provinceCode ?? ''] ?? base.sender_state
        return {
          ...base, sender_name: a.name || base.sender_name, sender_mobile: normalizeMobile(a.phone ?? o?.phone) || base.sender_mobile,
          sender_email: o?.email ?? base.sender_email, sender_address1: a.address1 ?? '', sender_address2: a.address2 ?? '',
          sender_postcode: a.zip ?? '', sender_city: a.city ?? '', sender_state: state, source: 'shopify',
        }
      }
    } catch { /* Shopify unreadable: the tracker pre-fill stays, the person types the address */ }
  }
  return base
}

const MY_STATE_BY_CODE: Record<string, string> = {
  JHR: 'Johor', KDH: 'Kedah', KTN: 'Kelantan', KUL: 'Kuala Lumpur', LBN: 'Labuan', MLK: 'Melaka', NSN: 'Negeri Sembilan',
  PHG: 'Pahang', PNG: 'Penang', PRK: 'Perak', PLS: 'Perlis', PJY: 'Putrajaya', SBH: 'Sabah', SWK: 'Sarawak', SGR: 'Selangor', TRG: 'Terengganu',
}

/** A pickup with its full details for the card (admin page only). */
export function cardPickup(p: GdexPickup, env: ReturnType<typeof gdexConfig>['env'], now: Date) {
  return {
    ...publicPickup(p),
    sender_mobile: p.sender_mobile, sender_email: p.sender_email, sender_address1: p.sender_address1,
    sender_address2: p.sender_address2, sender_address3: p.sender_address3, sender_postcode: p.sender_postcode,
    book_blocker: ['draft', 'failed'].includes(p.status) ? bookBlocker(p, env, now) : null,
    tracking_link: p.consignment_no ? GDEX_TRACKING_URL(p.consignment_no) : null,
  }
}
export type CardPickup = ReturnType<typeof cardPickup>

export async function cardState(
  deps: GdexDeps, conv: CsConversation,
  shopifyOrder: ((orderName: string) => Promise<ShopifyOrderLive | null>) | null,
) {
  const cfg = gdexConfig()
  const settings = await loadGdexSettings(deps.db)
  const { data } = await deps.db.from('gdex_pickups').select('*').eq('cs_conversation_id', conv.id).order('created_at', { ascending: false })
  const pickups = ((data ?? []) as GdexPickup[]).map((p) => cardPickup(p, cfg.env, deps.now))
  const active = pickups.find((p) => p.status !== 'cancelled') ?? null
  return {
    enabled: settings.enabled,
    env: cfg.env,
    banner: envBanner(cfg.env),
    missing: cfg.missing,
    suggested: CARD_TOPICS.has(conv.topic ?? ''),
    accountNo: settings.accountNo,
    transport: settings.transport,
    pickups,
    active,
    prefill: active ? null : await prefillFor(deps.db, conv, deps.now, shopifyOrder),
    reasons: REASON_LABELS,
    payments: PAYMENT_LABELS,
  }
}
