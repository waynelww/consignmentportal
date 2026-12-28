// Shopify side of the order tracker: READ-ONLY. One GraphQL query (orders updated since the
// watermark); nothing is ever written to Shopify.
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'
import { normalizePhone } from '@/lib/gang/phone'
import { fmtShipAddress, fmtShipPhone, type ShipTo } from './flexship-message'
import { regionForState } from './stages'
import type { EventKind, Region } from './types'

export const SHOPIFY_CURSOR_KEY = 'order_tracker_shopify_cursor'
export const BACKFILL_DAYS = 30

export interface ShopifyOrderNode {
  id: string
  name: string
  createdAt: string
  processedAt: string | null
  updatedAt: string
  cancelledAt: string | null
  test: boolean
  displayFinancialStatus: string | null
  displayFulfillmentStatus: string | null
  sourceName: string | null
  email: string | null
  phone: string | null
  customer: { displayName: string | null; email: string | null; phone: string | null } | null
  shippingAddress: { name: string | null; phone: string | null; province: string | null; provinceCode: string | null } | null
  fulfillments: { createdAt: string; status: string | null; trackingInfo: { number: string | null; company: string | null }[] }[]
  transactions: { kind: string; status: string; processedAt: string | null }[]
  /** Optional (older fakes have none). */
  lineItems?: { edges: { node: ShopifyLineItem }[] } | null
}

export interface ShopifyLineItem { sku: string | null; name: string | null; quantity: number }

/** On the Shopify 'placed' event's raw_label: the order's Shopify SKUs (no extra column). */
export const SHOPIFY_SKUS_PREFIX = 'Shopify SKUs: '

/** "PKOLO MEE ×1, KB-8B ×2" from the order's line items (the item name when it has no SKU). */
export function fmtShopifySkus(items: ShopifyLineItem[] | null | undefined): string | null {
  const parts = (items ?? [])
    .map((i) => ({ sku: (i.sku ?? '').trim() || (i.name ?? '').trim(), qty: i.quantity }))
    .filter((i) => i.sku)
    .map((i) => `${i.sku} ×${i.qty}`)
  return parts.length ? parts.join(', ') : null
}

/** Back from the 'placed' event's raw_label: "PKOLO MEE ×1, …", or null. */
export function shopifySkusFromLabel(label: string | null | undefined): string | null {
  return label && label.startsWith(SHOPIFY_SKUS_PREFIX) ? label.slice(SHOPIFY_SKUS_PREFIX.length).trim() || null : null
}

/** The order's own SKUs from any channel's 'placed' event ("Shopify SKUs: …", "TikTok SKUs: …", "Shopee SKUs: …"). */
export function orderSkusFromLabel(label: string | null | undefined): string | null {
  const m = (label ?? '').match(/^(?:Shopify|TikTok|Shopee) SKUs: (.*)$/)
  return m ? m[1].trim() || null : null
}

export interface ShopifyOrdersPage {
  orders: {
    edges: { cursor: string; node: ShopifyOrderNode }[]
    pageInfo: { hasNextPage: boolean; endCursor: string | null }
  }
}

export const TRACKER_ORDERS_QUERY = `
  query OrderTracker($first: Int!, $after: String, $query: String!) {
    orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      edges {
        cursor
        node {
          id name createdAt processedAt updatedAt cancelledAt test
          displayFinancialStatus displayFulfillmentStatus sourceName email phone
          customer { displayName email phone }
          shippingAddress { name phone province provinceCode }
          fulfillments(first: 5) { createdAt status trackingInfo(first: 3) { number company } }
          transactions(first: 10) { kind status processedAt }
          lineItems(first: 30) { edges { node { sku name quantity } } }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`

export type FetchShopifyPage = (sinceIso: string, after: string | null) => Promise<ShopifyOrdersPage>

export const fetchShopifyPage: FetchShopifyPage = async (sinceIso, after) => {
  const variables = { first: 50, after, query: `updated_at:>='${sinceIso}'` }
  try {
    return await shopifyGraphQL<ShopifyOrdersPage>(TRACKER_ORDERS_QUERY, variables)
  } catch (err) {
    if (err instanceof Error && /THROTTLED|Throttled/.test(err.message)) {
      await new Promise((r) => setTimeout(r, 1500))
      return shopifyGraphQL<ShopifyOrdersPage>(TRACKER_ORDERS_QUERY, variables)
    }
    throw err
  }
}

const PAID = new Set(['PAID', 'PARTIALLY_REFUNDED'])
const ENDED = new Set(['REFUNDED', 'VOIDED'])

export type ShopifyDecision =
  | { action: 'skip'; reason: 'not_web' | 'unpaid' | 'refunded' | 'cancelled' }
  /** Only for orders already tracked: refunded/voided/cancelled after we started tracking. */
  | { action: 'end'; at: string }
  | { action: 'track'; row: ShopifyTrackingFields; events: { kind: EventKind; at: string; raw_label?: string | null }[] }

export interface ShopifyTrackingFields {
  shopify_order_id: string
  order_name: string
  channel: 'web'
  placed_at: string
  paid_at: string
  customer_name: string | null
  email: string | null
  phone: string | null
  ship_state: string | null
  region: Region | null
  shopify_fulfilled_at: string | null
  shopify_tracking_no: string | null
  courier_hint: string | null
  is_test: boolean
}

/**
 * What to do with one Shopify order. Only paid orders with sourceName 'web' are tracked; unpaid,
 * refunded and cancelled orders are skipped. An order we already track that is later cancelled,
 * refunded or voided is ended (stage cancelled, its cases auto-resolve).
 */
export function decideShopifyOrder(node: ShopifyOrderNode, alreadyTracked: boolean): ShopifyDecision {
  if ((node.sourceName ?? '').toLowerCase() !== 'web') return { action: 'skip', reason: 'not_web' }
  const fin = (node.displayFinancialStatus ?? '').toUpperCase()
  if (node.cancelledAt || ENDED.has(fin)) {
    if (alreadyTracked) return { action: 'end', at: node.cancelledAt ?? node.updatedAt }
    return { action: 'skip', reason: node.cancelledAt ? 'cancelled' : 'refunded' }
  }
  if (!PAID.has(fin)) return { action: 'skip', reason: 'unpaid' }

  const paidTx = node.transactions
    .filter((t) => ['SALE', 'CAPTURE'].includes(t.kind?.toUpperCase()) && t.status?.toUpperCase() === 'SUCCESS' && t.processedAt)
    .map((t) => t.processedAt!)
    .sort()
  const placedAt = node.createdAt
  const paidAt = paidTx[0] ?? node.processedAt ?? placedAt

  const fulfilments = [...node.fulfillments]
    .filter((f) => (f.status ?? '').toUpperCase() !== 'CANCELLED')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const firstFul = fulfilments[0] ?? null
  const tracking = fulfilments.flatMap((f) => f.trackingInfo).find((t) => t.number) ?? null

  const addr = node.shippingAddress
  const state = addr?.province ?? addr?.provinceCode ?? null
  const rawPhone = addr?.phone || node.phone || node.customer?.phone || null
  const name = addr?.name || node.customer?.displayName || null
  const email = (node.email || node.customer?.email || '').trim().toLowerCase() || null

  const skus = fmtShopifySkus(node.lineItems?.edges.map((e) => e.node))
  const events: { kind: EventKind; at: string; raw_label?: string | null }[] = [
    { kind: 'placed', at: placedAt, raw_label: skus ? SHOPIFY_SKUS_PREFIX + skus : null },
    { kind: 'paid', at: paidAt },
  ]
  if (firstFul) events.push({ kind: 'fulfilled_in_shopify', at: firstFul.createdAt })

  return {
    action: 'track',
    row: {
      shopify_order_id: node.id,
      order_name: node.name,
      channel: 'web',
      placed_at: placedAt,
      paid_at: paidAt,
      customer_name: name,
      email,
      phone: rawPhone ? normalizePhone(rawPhone) : null,
      ship_state: state,
      region: [addr?.provinceCode, addr?.province].some((s) => regionForState(s) === 'east') ? 'east' : state ? 'peninsula' : null,
      shopify_fulfilled_at: firstFul?.createdAt ?? null,
      shopify_tracking_no: tracking?.number?.replace(/\s+/g, '') ?? null,
      courier_hint: tracking?.company ?? null,
      is_test: !!node.test,
    },
    events,
  }
}

/** Line items for orders by id (Shopify gid), for orders tracked before SKUs were kept. */
export type FetchShopifySkus = (ids: string[]) => Promise<Map<string, string | null>>

const ORDER_SKUS_QUERY = `
  query OrderTrackerSkus($ids: [ID!]!) {
    nodes(ids: $ids) { ... on Order { id lineItems(first: 30) { edges { node { sku name quantity } } } } }
  }
`

export const fetchShopifySkus: FetchShopifySkus = async (ids) => {
  const out = new Map<string, string | null>()
  if (!ids.length) return out
  const data = await shopifyGraphQL<{ nodes: ({ id: string; lineItems?: { edges: { node: ShopifyLineItem }[] } } | null)[] }>(ORDER_SKUS_QUERY, { ids })
  for (const n of data.nodes ?? []) if (n?.id) out.set(n.id, fmtShopifySkus(n.lineItems?.edges.map((e) => e.node)))
  return out
}

/**
 * Ship-to details for orders not in Flexship (by Shopify gid), read live for the Flexship chase
 * and the order page's "Message Flexship" card. READ-ONLY; nothing is stored.
 */
export type FetchShipTo = (ids: string[]) => Promise<Map<string, ShipTo>>

const ORDER_SHIP_TO_QUERY = `
  query OrderTrackerShipTo($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {
        id phone
        customer { displayName phone }
        shippingAddress { name phone address1 address2 zip city province country }
        lineItems(first: 50) { edges { node { sku name quantity } } }
      }
    }
  }
`

interface ShipToNode {
  id: string
  phone: string | null
  customer: { displayName: string | null; phone: string | null } | null
  shippingAddress: { name: string | null; phone: string | null; address1: string | null; address2: string | null; zip: string | null; city: string | null; province: string | null; country: string | null } | null
  /** Optional (older fakes have none). */
  lineItems?: { edges: { node: ShopifyLineItem }[] } | null
}

/** Shopify's order node → the three lines Flexship needs. */
export function shipToFromNode(n: ShipToNode): ShipTo {
  const a = n.shippingAddress
  const skus = fmtShopifySkus(n.lineItems?.edges.map((e) => e.node))
  return {
    name: a?.name?.trim() || n.customer?.displayName?.trim() || null,
    phone: fmtShipPhone(a?.phone || n.phone || n.customer?.phone),
    address: fmtShipAddress(a),
    ...(skus ? { skus } : {}),
  }
}

export const fetchShopifyShipTo: FetchShipTo = async (ids) => {
  const out = new Map<string, ShipTo>()
  for (let i = 0; i < ids.length; i += 50) {
    const data = await shopifyGraphQL<{ nodes: (ShipToNode | null)[] }>(ORDER_SHIP_TO_QUERY, { ids: ids.slice(i, i + 50) }, { signal: AbortSignal.timeout(10_000) })
    for (const n of data.nodes ?? []) if (n?.id) out.set(n.id, shipToFromNode(n))
  }
  return out
}

export function shopifyConfigured(): boolean {
  return !!(process.env.SHOPIFY_STORE_DOMAIN && process.env.SHOPIFY_ADMIN_TOKEN)
}
