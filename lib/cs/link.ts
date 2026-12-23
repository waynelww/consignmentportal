// Link a conversation to an order — ONLY an order the customer actually gave us (Vaernand's rule,
// 23 Dec 2026):
//   1. a reply to our order confirmation / shipping email: the subject ("Re: Order #28123 confirmed",
//      "Re: [Xocks] Order #28123", "Fwd: Pesanan #28123"), else the quoted confirmation in the
//      message (found at ingest before the quote is cut; only the order number is kept);
//   2. an order number the customer typed (subject or body);
//   3. otherwise none: the reply asks for the order number (and the name on the order).
// Orders found by the sender's email or name are TEAM-ONLY suggestions ("Possible orders (not
// confirmed by the customer)" + "Use this order"): never in the AI's facts or the reply.
// How the order was linked is logged as cs_events 'order_linked' "<how>: #order" (numbers only).
import type { SupabaseClient } from '@supabase/supabase-js'
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'

/** cs_events kind for an order number found in a quoted order confirmation (body = "#28123"). */
export const QUOTED_ORDER_EVENT = 'quoted_order'

export type LinkHow = 'confirmation_reply' | 'customer_gave_number' | 'person_picked' | 'none'
export const LINK_HOWS: LinkHow[] = ['confirmation_reply', 'customer_gave_number', 'person_picked', 'none']

export interface OrderLink {
  orderName: string | null
  orderTrackingId: string | null
  how: LinkHow
  /** Team-only: orders that may be this customer's (by email / name / several numbers). Never in the reply. */
  suggestions: string[]
}

// ── Names ──────────────────────────────────────────────────────────────────────────────────

/** Titles dropped from the start of a name. bin/binti/a/l/a/p stay as normal words. */
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mdm', 'madam', 'dr', 'encik', 'en', 'puan', 'pn', 'cik', 'tuan', 'dato', 'datin', 'datuk'])
/** A From display name with any of these words (or a digit) is a shop/team, not a person. */
const NON_PERSON = /\d|\b(admin|administrator|info|shop|store|sdn|bhd|enterprise|enterprises|trading|company|co|ltd|plt|team|support|sales|service|services|official|marketing|noreply|no reply|customer|hello|contact|office|hr|accounts?|billing|group|studio)\b/i

/** "Mr. Lim  Wei-Jie" → "lim wei jie". Lowercase, leading titles off, punctuation ignored. */
export function normaliseName(raw: string | null | undefined): string {
  let s = (raw ?? '').normalize('NFKC').toLowerCase()
  s = s.replace(/['’\/]/g, '') // a/l → al, O'Neil → oneil (the same on both sides)
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
  let words = s ? s.split(' ') : []
  while (words.length && TITLES.has(words[0])) words = words.slice(1)
  return words.join(' ')
}

const words = (n: string) => [...new Set(n.split(' ').filter(Boolean))]

/** Every word of the shorter name is in the other, and BOTH have at least 2 words. */
export function namesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const wa = words(normaliseName(a))
  const wb = words(normaliseName(b))
  if (wa.length < 2 || wb.length < 2) return false
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa]
  const set = new Set(long)
  return short.every((w) => set.has(w))
}

/** Does a From display name look like a shop / team rather than a person? */
export function looksLikeNonPerson(displayName: string | null | undefined): boolean {
  const n = (displayName ?? '').trim()
  return !n || NON_PERSON.test(n) || n.includes('@')
}

/** The names to search with, in order: the full name the customer wrote, then the From name. */
export function searchNames(fullName: string | null | undefined, displayName: string | null | undefined): string[] {
  const out: string[] = []
  for (const [n, check] of [[fullName, false], [displayName, true]] as const) {
    if (!n || (check && looksLikeNonPerson(n))) continue
    const norm = normaliseName(n)
    if (words(norm).length >= 2 && !out.includes(norm)) out.push(norm)
  }
  return out
}

export const NAME_WINDOW_DAYS = 90

export interface NamedOrder { name: string; customerName: string; at: string | null }
/** Read-only Shopify lookup by name: customers by first/last name → their orders, newest first. */
export type ShopifyOrdersByName = (first: string, last: string) => Promise<NamedOrder[]>

export const shopifyOrdersByName: ShopifyOrdersByName = async (first, last) => {
  const q = `query CsCustomersByName($q: String!) { customers(first: 10, query: $q) { edges { node { firstName lastName
    orders(first: 10, sortKey: CREATED_AT, reverse: true) { edges { node { name createdAt cancelledAt } } } } } } }`
  type R = { customers: { edges: { node: { firstName: string | null; lastName: string | null; orders: { edges: { node: { name: string; createdAt: string; cancelledAt: string | null } }[] } } }[] } }
  const term = (w: string) => JSON.stringify(w)
  const r = await shopifyGraphQL<R>(q, { q: `first_name:${term(first)} AND last_name:${term(last)}` })
  return r.customers.edges.flatMap(({ node: c }) =>
    c.orders.edges.filter((e) => !e.node.cancelledAt).map((e) => ({ name: e.node.name, customerName: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim(), at: e.node.createdAt })))
}

/** Orders whose customer name matches, newest first (tracker rows, then Shopify), max 10. */
async function ordersByName(
  db: SupabaseClient, name: string, now: Date, byName: ShopifyOrdersByName | null | undefined,
): Promise<{ id: string | null; name: string }[]> {
  const ws = words(name)
  const since = new Date(now.getTime() - NAME_WINDOW_DAYS * 86_400_000)
  // Any order sharing a word (2+ letters) is a candidate; the matcher decides.
  const terms = ws.filter((w) => w.length >= 2 && /^[\p{L}\p{N}]+$/u.test(w))
  if (terms.length) {
    const { data } = await db.from('order_tracking').select('id, order_name, customer_name, paid_at')
      .eq('channel', 'web').not('paid_at', 'is', null).gte('paid_at', since.toISOString()).eq('shopify_cancelled', false)
      .or(terms.map((w) => `customer_name.ilike.*${w}*`).join(','))
      .order('paid_at', { ascending: false }).limit(200)
    const hits = ((data ?? []) as { id: string; order_name: string; customer_name: string | null }[]).filter((r) => namesMatch(name, r.customer_name))
    if (hits.length) return hits.slice(0, 10).map((r) => ({ id: r.id, name: r.order_name }))
  }
  if (!byName || ws.length < 2) return []
  try {
    const found = await byName(ws[0], ws[ws.length - 1])
    const seen = new Set<string>()
    return found
      .filter((o) => namesMatch(name, o.customerName) && (!o.at || Date.parse(o.at) >= since.getTime()))
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
      .filter((o) => (seen.has(o.name) ? false : (seen.add(o.name), true)))
      .slice(0, 10)
      .map((o) => ({ id: null, name: o.name }))
  } catch {
    // Shopify unreachable: fall through to "ask for the number".
    return []
  }
}

/** "#28123", "order 28123", "28123" → ["#28123"]. '#'-prefixed first, then bare 2xxxx numbers. */
export function orderNumbersIn(text: string): { hashed: string[]; bare: string[] } {
  const hashed = new Set<string>()
  const bare = new Set<string>()
  for (const m of text.matchAll(/#\s?(\d{4,6})\b/g)) hashed.add(`#${m[1]}`)
  for (const m of text.matchAll(/(?<![#\d])\b(2\d{4})\b(?!\d)/g)) if (!hashed.has(`#${m[1]}`)) bare.add(`#${m[1]}`)
  return { hashed: [...hashed], bare: [...bare] }
}

export type ShopifyOrdersByEmail = (email: string) => Promise<string[]>

/** Read-only Shopify lookup: the customer's order names by email, newest first. */
export const shopifyOrdersByEmail: ShopifyOrdersByEmail = async (email) => {
  const q = `query CsOrdersByEmail($q: String!) { orders(first: 10, query: $q, sortKey: CREATED_AT, reverse: true) { edges { node { name } } } }`
  const r = await shopifyGraphQL<{ orders: { edges: { node: { name: string } }[] } }>(q, { q: `email:${email}` })
  return r.orders.edges.map((e) => e.node.name)
}

export { confirmationSubjectOrder, quotedConfirmationOrder } from './confirmation'
import { confirmationSubjectOrder } from './confirmation'

// ── Linking ───────────────────────────────────────────────────────────────────────────────

/** Team-only suggestions: the sender's orders by email (tracker, then Shopify), else by name. Newest first. */
export async function suggestOrders(
  db: SupabaseClient,
  p: { email: string | null; names?: string[]; now?: Date },
  deps: { byEmail?: ShopifyOrdersByEmail | null; byName?: ShopifyOrdersByName | null } = {},
): Promise<string[]> {
  let byEmail: string[] = []
  if (p.email) {
    const esc = p.email.replace(/[%_\\]/g, (c) => `\\${c}`)
    const { data } = await db.from('order_tracking').select('order_name').ilike('email', esc).order('paid_at', { ascending: false, nullsFirst: false }).limit(10)
    byEmail = ((data ?? []) as { order_name: string }[]).map((r) => r.order_name)
    if (!byEmail.length && deps.byEmail) {
      try {
        byEmail = await deps.byEmail(p.email)
      } catch {
        // Shopify unreachable: no suggestions.
      }
    }
  }
  if (byEmail.length) return [...new Set(byEmail)].slice(0, 10)
  for (const n of p.names ?? []) {
    const hits = await ordersByName(db, n, p.now ?? new Date(), deps.byName)
    if (hits.length) return [...new Set(hits.map((h) => h.name))].slice(0, 10)
  }
  return []
}

/**
 * The order the customer gave us: confirmation reply (subject, then quoted confirmation), else a
 * number they typed. Several typed → the one that is the sender's (by email), else none.
 * Suggestions (team-only) are filled when nothing is linked.
 */
export async function linkOrder(
  db: SupabaseClient,
  p: { subjects: string[]; text: string; quotedOrders?: string[]; email: string | null; names?: string[]; now?: Date },
  deps: { byEmail?: ShopifyOrdersByEmail | null; byName?: ShopifyOrdersByName | null } = {},
): Promise<OrderLink> {
  const trackingId = async (name: string) => {
    const { data } = await db.from('order_tracking').select('id').eq('order_name', name).limit(1)
    return (data?.[0]?.id as string | undefined) ?? null
  }
  // 1. A reply to our order email: the subject first, then a quoted confirmation.
  const confirmed = p.subjects.map(confirmationSubjectOrder).find(Boolean) ?? (p.quotedOrders ?? []).find(Boolean) ?? null
  if (confirmed) return { orderName: confirmed, orderTrackingId: await trackingId(confirmed), how: 'confirmation_reply', suggestions: [] }

  // 2. A number the customer typed. A '#' number counts even before the tracker has it; a bare number only if it is a real order.
  const { hashed, bare } = orderNumbersIn(`${p.subjects.join('\n')}\n${p.text}`)
  const named = [...hashed, ...bare]
  let rows: { id: string; order_name: string; email: string | null }[] = []
  if (named.length) {
    const { data } = await db.from('order_tracking').select('id, order_name, email').in('order_name', named)
    rows = (data ?? []) as typeof rows
  }
  const real = new Set(rows.map((r) => r.order_name))
  const mentioned = [...hashed, ...bare.filter((n) => real.has(n))]
  if (mentioned.length === 1) {
    return { orderName: mentioned[0], orderTrackingId: rows.find((r) => r.order_name === mentioned[0])?.id ?? null, how: 'customer_gave_number', suggestions: [] }
  }
  if (mentioned.length > 1) {
    const email = (p.email ?? '').toLowerCase()
    const mine = rows.filter((r) => mentioned.includes(r.order_name) && email && (r.email ?? '').toLowerCase() === email)
    if (mine.length === 1) return { orderName: mine[0].order_name, orderTrackingId: mine[0].id, how: 'customer_gave_number', suggestions: [] }
    // Several typed: the team picks (they are the customer's own numbers).
    return { orderName: null, orderTrackingId: null, how: 'none', suggestions: mentioned.slice(0, 10) }
  }

  // 3. None: never linked by email or name. Those are team-only suggestions.
  return { orderName: null, orderTrackingId: null, how: 'none', suggestions: await suggestOrders(db, p, deps) }
}

/** Order numbers found in quoted order confirmations of this conversation's messages, oldest first. */
export async function quotedOrders(db: SupabaseClient, conversationId: string): Promise<string[]> {
  const { data } = await db.from('cs_events').select('body').eq('conversation_id', conversationId).eq('kind', QUOTED_ORDER_EVENT).order('at', { ascending: true }).limit(20)
  return ((data ?? []) as { body: string | null }[]).map((r) => r.body ?? '').filter((b) => /^#\d{4,6}$/.test(b))
}

/** How the conversation's current order was linked: the latest 'order_linked' event. Older links
 *  made by email / name (before 23 Dec 2026) read as null: not given by the customer. */
export async function linkSource(db: SupabaseClient, conversationId: string): Promise<LinkHow | null> {
  const { data } = await db.from('cs_events').select('kind, body').eq('conversation_id', conversationId).in('kind', ['order_linked', 'order_picked'])
    .order('at', { ascending: false }).limit(1)
  const row = data?.[0] as { kind: string; body: string | null } | undefined
  if (!row) return null
  if (row.kind === 'order_picked') return 'person_picked' // a person's pick (also before 23 Dec 2026)
  const m = /^(confirmation_reply|customer_gave_number|person_picked|none|number)\b/.exec(row.body ?? '')
  if (!m) return null
  return m[1] === 'number' ? 'customer_gave_number' : (m[1] as LinkHow)
}
