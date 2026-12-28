// The words of a Flexship chase, in Aisyah's group format (docs/OPERATOR_HANDBOOK.md, "Order
// tracker" → "Flexship chase"). Pure: no database, no network, so the order page's "Message
// Flexship" card (a client component) builds its text with the same code as the 30-min chase.
//
//   @Roy (Fulfilment Centre) @~R'z @~ateneykin98 hi, these are still not packed, can check and arrange to ship today?
//
//   *#28119* (Shopify)
//   What's needed: ship today
//   SKU: KB-8B ×1, C26 ×2
//   DO: 123456 · Status: Pending · Stuck since 19 Dec, 2pm
//
//   Thank you! 🙏
//
// Orders not in Flexship (no Delivery Order) also carry Name, Phone and Address, read live from
// Shopify when the message is built (Flexship needs them to create the order).
import { normalizePhone } from '@/lib/gang/phone'
import { isProductNotFound } from './stages'
import { fmtDayTime } from './time'
import { isMarketplace } from './types'
import type { StuckAt } from './types'

/** The Flexship people tagged at the start of every message (plain text; WhatsApp does not turn them into real tags). */
export const FLEXSHIP_TAGS = "@Roy (Fulfilment Centre) @~R'z @~ateneykin98"

/** WhatsApp text limit is 4096; keep room for the "(1/2)" label. */
export const MESSAGE_LIMIT = 3800

export const CLOSER = 'Thank you! 🙏'

/** Ship-to details for an order not in Flexship (read live from Shopify, never stored). */
export interface ShipTo {
  name: string | null
  phone: string | null
  /** One line: street, area, postcode city, state. */
  address: string | null
  /** The order's Shopify line items ("KB-8B ×2, …"), read with the ship-to; fills a missing SKU line. */
  skus?: string | null
}

export interface ChaseItem {
  orderId: string
  /** "#28119" (web) or "TikTok 5764…" / "Shopee 2412…" (marketplace). */
  orderName: string
  /** 'web' (default) | 'tiktok' | 'shopee'. */
  channel?: string | null
  /** The case the history is written on. */
  caseId: string
  caseNo: string
  stuckAt: StuckAt
  since: string | null
  placedAt: string
  deliveryOrderId: string | null
  trackingNo: string | null
  flexshipStatus: string | null
  refusedReason: string | null
  skus: string | null
  /** The order's own SKUs: Shopify line items for web orders, the platform's items for TikTok / Shopee (named when Flexship refused it with "Product not found"). */
  shopifySkus?: string | null
  /** Flexship says Insufficient Stock (flexship_stock_issue): asked about separately. */
  stockIssue?: boolean
  /** The Shopify order id, to read the ship-to for orders not in Flexship. */
  shopifyOrderId?: string | null
  /** Filled in just before the message is built, only for orders not in Flexship (needsShipTo). */
  shipTo?: ShipTo | null
}

export interface FlexshipAsk {
  stuckAt: StuckAt
  /** The ask, after "hi, " (one per group). */
  ask: string
  /** "What's needed" in a few words. */
  need: string
}

/** The Flexship stuck points, in the order the message lists them, with the ask for each. */
export const FLEXSHIP_ASKS: FlexshipAsk[] = [
  { stuckAt: 'Shopify → Flexship', ask: "these orders didn't come into Flexship, can help create them today?", need: 'create order' },
  { stuckAt: 'TikTok → Flexship', ask: "these TikTok orders didn't come into Flexship, can help pull them in today?", need: 'pull in from TikTok' },
  { stuckAt: 'Shopee → Flexship', ask: "these Shopee orders didn't come into Flexship, can help pull them in today?", need: 'pull in from Shopee' },
  { stuckAt: 'Flexship (not packed)', ask: 'these are still not packed, can check and arrange to ship today?', need: 'ship today' },
  { stuckAt: 'Flexship (packed, not handed to courier)', ask: 'these are packed but not picked up yet, can make sure they go out in the next pickup?', need: 'go out in the next pickup' },
  { stuckAt: 'Flexship → Shopify (tracking not updated)', ask: 'these are shipped but Shopify still shows no tracking, can re-push the tracking?', need: 're-push tracking' },
]

/** Not packed because Flexship says Insufficient Stock: its own ask, right after "not packed". */
export const STOCK_ASK: FlexshipAsk = {
  stuckAt: 'Flexship (not packed)',
  ask: 'these show insufficient stock, can check the stock and arrange to ship today?',
  need: 'check stock, ship today',
}

const isStock = (i: ChaseItem) => i.stuckAt === 'Flexship (not packed)' && (!!i.stockIssue || i.flexshipStatus === 'Insufficient Stock')

/** The message's sections, in order: each stuck point, with Insufficient Stock after "not packed". */
const SECTIONS: { ask: FlexshipAsk; has: (i: ChaseItem) => boolean }[] = [
  ...FLEXSHIP_ASKS.flatMap((a) => a.stuckAt === 'Flexship (not packed)'
    ? [{ ask: a, has: (i: ChaseItem) => i.stuckAt === a.stuckAt && !isStock(i) }, { ask: STOCK_ASK, has: isStock }]
    : [{ ask: a, has: (i: ChaseItem) => i.stuckAt === a.stuckAt }]),
]

/** The ask that fits this order. */
export function askFor(item: ChaseItem): FlexshipAsk {
  return SECTIONS.find((s) => s.has(item))?.ask ?? FLEXSHIP_ASKS[0]
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** "+60123456789" for a Shopify phone, or the text as given. */
export function fmtShipPhone(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim()
  if (!t) return null
  const n = normalizePhone(t)
  return n ? `+${n}` : t
}

/** One address line from Shopify's parts: "12 Jalan X, Taman Y, 43000 Kajang, Selangor". */
export function fmtShipAddress(a: { address1?: string | null; address2?: string | null; zip?: string | null; city?: string | null; province?: string | null; country?: string | null } | null | undefined): string | null {
  if (!a) return null
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
  const town = [clean(a.zip), clean(a.city)].filter(Boolean).join(' ')
  const country = clean(a.country)
  const parts = [clean(a.address1), clean(a.address2), town, clean(a.province), /^malaysia$/i.test(country) ? '' : country].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

/**
 * A web order not in Flexship at all (no Delivery Order and no Flexship status): Flexship needs the
 * ship-to to create it. Never for TikTok / Shopee orders: Flexship pulls those from the platform,
 * and XCMS keeps no buyer phone or address.
 */
export const needsShipTo = (i: Pick<ChaseItem, 'deliveryOrderId' | 'flexshipStatus'> & Partial<Pick<ChaseItem, 'channel'>>): boolean =>
  !isMarketplace(i.channel) && !i.deliveryOrderId && !i.flexshipStatus

/** The SKUs Flexship named as not found ("Product not found: A B, C"), or [] (no list kept). */
export function notFoundSkus(reason: string | null | undefined): string[] {
  const m = (reason ?? '').match(/^\s*product not found\s*:\s*(.+)$/i)
  return m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : []
}

/** "KB-8B ×2, FOODIE X ×1" → [{ sku, qty }] (the Shopify SKU text kept on the 'placed' event). */
export function parseShopifySkus(text: string | null | undefined): { sku: string; qty: number }[] {
  return [...(text ?? '').matchAll(/\s*(.+?)\s*×\s*(\d+)\s*(?:,|$)/g)].map((m) => ({ sku: m[1], qty: Number(m[2]) }))
}

const skuKey = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
const NOT_FOUND_MARK = ' (not found in Flexship)'

/**
 * What to pack, for the "SKU:" line. Flexship's Seller SKUs when it has them; otherwise (not in
 * Flexship, refused) the Shopify line items, every item with its quantity. For "Product not
 * found" refusals, each SKU Flexship named gets "(not found in Flexship)"; an older reason with
 * no SKU list marks the line once at the end. null when nothing is known.
 */
export function skuLine(item: Pick<ChaseItem, 'skus' | 'shopifySkus' | 'refusedReason'>): string | null {
  if (item.skus) return item.skus
  const notFound = !!item.refusedReason && isProductNotFound(item.refusedReason)
  const named = notFound ? notFoundSkus(item.refusedReason) : []
  const shop = parseShopifySkus(item.shopifySkus)
  if (!shop.length) {
    if (item.shopifySkus) return item.shopifySkus + (notFound ? NOT_FOUND_MARK : '')
    return named.length ? named.map((x) => x + NOT_FOUND_MARK).join(', ') : null
  }
  if (notFound && !named.length) return item.shopifySkus + NOT_FOUND_MARK
  const keys = new Set(named.map(skuKey))
  const out = shop.map((x) => `${x.sku} ×${x.qty}${keys.has(skuKey(x.sku)) ? NOT_FOUND_MARK : ''}`)
  // A refused SKU the Shopify items do not show (renamed since): still named.
  const shopKeys = new Set(shop.map((x) => skuKey(x.sku)))
  for (const n of named) if (!shopKeys.has(skuKey(n))) out.push(n + NOT_FOUND_MARK)
  return out.join(', ')
}

/** One order's block: header, what's needed, SKUs, (ship-to when not in Flexship), DO · status · since. */
export function orderBlock(item: ChaseItem, extra?: string): string {
  // Marketplace names already say the platform ("TikTok 5764…").
  const lines = [isMarketplace(item.channel) ? `*${item.orderName}*` : `*${item.orderName}* (Shopify)`, `What's needed: ${askFor(item).need}`]
  const sku = skuLine(item)
  if (sku) lines.push(`SKU: ${sku}`)
  if (needsShipTo(item)) {
    const st = item.shipTo
    lines.push(`Name: ${st?.name || '–'}`, `Phone: ${st?.phone || '–'}`, `Address: ${st?.address || '–'}`)
  }
  const status = item.flexshipStatus ?? (item.refusedReason ? `refused (${item.refusedReason})` : 'not in Flexship')
  const last = [`DO: ${item.deliveryOrderId ?? 'none'}`]
  if (item.trackingNo) last.push(`Tracking: ${item.trackingNo}`)
  last.push(`Status: ${status}`)
  if (item.since) last.push(`Stuck since ${fmtDayTime(item.since)}`)
  if (extra) last.push(extra)
  lines.push(last.join(' · '))
  return lines.join('\n')
}

const opener = (rest: string) => `${FLEXSHIP_TAGS} hi, ${rest}`

/**
 * The chase message: new orders grouped by stuck_at (oldest first, as given), then "Still
 * waiting on". Every block is one element, so a split never cuts an order in half.
 */
export function chaseMessage(newDue: ChaseItem[], reminders: { item: ChaseItem; times: number }[], _now?: Date): string[] {
  const lines: string[] = []
  for (const { ask, has } of SECTIONS) {
    const group = newDue.filter(has)
    if (!group.length) continue
    if (lines.length) lines.push('', cap(ask.ask))
    else lines.push(opener(ask.ask))
    for (const i of group) lines.push('', orderBlock(i))
  }
  if (reminders.length) {
    const ask = 'still waiting on these, any update?'
    if (lines.length) lines.push('', cap(ask))
    else lines.push(opener(ask))
    for (const { item, times } of reminders) lines.push('', orderBlock(item, `Chased ${times} time${times === 1 ? '' : 's'}`))
  }
  lines.push('', CLOSER)
  return splitMessage(lines)
}

/** The one follow-up, 2 working hours after a sent chase with no reply. */
export function followUpMessage(items: ChaseItem[], _now?: Date): string[] {
  const lines = [opener('any update on these?')]
  for (const i of items) lines.push('', orderBlock(i))
  lines.push('', CLOSER)
  return splitMessage(lines)
}

/** ONE order's message, for the order page's "Message Flexship" card (sent by a person). */
export function flexshipOrderMessage(item: ChaseItem): string {
  return [opener(askFor(item).ask), '', orderBlock(item), '', CLOSER].join('\n')
}

/** Split at line breaks into parts under the limit, numbered "(1/2)" when more than one. */
export function splitMessage(lines: string[], limit = MESSAGE_LIMIT): string[] {
  const parts: string[] = []
  let cur = ''
  for (const line of lines) {
    const l = line.length > limit ? line.slice(0, limit - 1) + '…' : line
    if (cur && cur.length + 1 + l.length > limit) { parts.push(cur); cur = l }
    else cur = cur ? `${cur}\n${l}` : l
  }
  if (cur.trim()) parts.push(cur)
  return parts.length > 1 ? parts.map((p, i) => `(${i + 1}/${parts.length})\n${p.replace(/^\n+/, '')}`) : parts
}

/** wa.me link with the text filled in (a person presses send). */
export function waMeLink(number: string, text: string): string {
  const digits = normalizePhone(number) ?? number.replace(/\D/g, '')
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}
