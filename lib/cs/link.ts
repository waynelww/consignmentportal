// Link a conversation to an order: (1) an order number in the subject/body, (2) else the
// sender's orders by email (order tracker rows, then Shopify read-only), newest first,
// (3) else the customer's NAME (the full name they write, else the From display name) against
// the order's customer name (paid web orders, last 90 days; tracker, then Shopify read-only).
// Several and none named → candidates for the picker; none → the draft asks for the number.
// A name match is weaker than an email match: process.ts limits what that reply may say.
import type { SupabaseClient } from '@supabase/supabase-js'
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'

export interface OrderLink {
  orderName: string | null
  orderTrackingId: string | null
  candidates: string[]
  how: 'named' | 'email' | 'name' | 'picker' | 'none'
  /** Where the order / candidates came from (a name picker is still 'name'). */
  source: 'number' | 'email' | 'name' | null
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

export async function linkOrder(
  db: SupabaseClient,
  p: { text: string; email: string | null; names?: string[]; now?: Date },
  deps: { byEmail?: ShopifyOrdersByEmail | null; byName?: ShopifyOrdersByName | null } = {},
): Promise<OrderLink> {
  const { hashed, bare } = orderNumbersIn(p.text)
  const named = [...hashed, ...bare]
  let rows: { id: string; order_name: string; email: string | null }[] = []
  if (named.length) {
    const { data } = await db.from('order_tracking').select('id, order_name, email').in('order_name', named)
    rows = (data ?? []) as typeof rows
  }
  // A '#' number counts even before the tracker has it; a bare number only if it is a real order.
  const real = new Set(rows.map((r) => r.order_name))
  const mentioned = [...hashed, ...bare.filter((n) => real.has(n))]
  if (mentioned.length === 1) {
    const row = rows.find((r) => r.order_name === mentioned[0])
    return { orderName: mentioned[0], orderTrackingId: row?.id ?? null, candidates: [], how: 'named', source: 'number' }
  }

  // By the sender's email (newest first).
  let byEmail: { id: string | null; name: string; customerName?: string | null }[] = []
  if (p.email) {
    const esc = p.email.replace(/[%_\\]/g, (c) => `\\${c}`)
    const { data } = await db.from('order_tracking').select('id, order_name, customer_name').ilike('email', esc).order('paid_at', { ascending: false, nullsFirst: false }).limit(10)
    byEmail = ((data ?? []) as { id: string; order_name: string; customer_name: string | null }[]).map((r) => ({ id: r.id, name: r.order_name, customerName: r.customer_name }))
    if (!byEmail.length && deps.byEmail) {
      try {
        byEmail = (await deps.byEmail(p.email)).map((name) => ({ id: null, name }))
      } catch {
        // Shopify unreachable: fall through to "ask for the number".
      }
    }
  }
  if (mentioned.length > 1) {
    // Several named: pick the one that is the sender's, else the picker.
    const mine = mentioned.filter((n) => byEmail.some((o) => o.name === n))
    if (mine.length === 1) {
      const o = byEmail.find((x) => x.name === mine[0])!
      return { orderName: o.name, orderTrackingId: o.id, candidates: [], how: 'named', source: 'number' }
    }
    return { orderName: null, orderTrackingId: null, candidates: mentioned.slice(0, 10), how: 'picker', source: 'number' }
  }
  const names = p.names ?? []
  if (byEmail.length === 1) return { orderName: byEmail[0].name, orderTrackingId: byEmail[0].id, candidates: [], how: 'email', source: 'email' }
  if (byEmail.length > 1) {
    // Several by email: the one whose customer name also matches, if exactly one does.
    for (const n of names) {
      const hit = byEmail.filter((o) => namesMatch(n, o.customerName))
      if (hit.length === 1) return { orderName: hit[0].name, orderTrackingId: hit[0].id, candidates: [], how: 'email', source: 'email' }
    }
    return { orderName: null, orderTrackingId: null, candidates: byEmail.map((o) => o.name), how: 'picker', source: 'email' }
  }

  // By the customer's name (2+ words; a single word never links on its own).
  for (const n of names) {
    const hits = await ordersByName(db, n, p.now ?? new Date(), deps.byName)
    if (hits.length === 1) return { orderName: hits[0].name, orderTrackingId: hits[0].id, candidates: [], how: 'name', source: 'name' }
    if (hits.length > 1) return { orderName: null, orderTrackingId: null, candidates: hits.map((o) => o.name), how: 'picker', source: 'name' }
  }
  return { orderName: null, orderTrackingId: null, candidates: [], how: 'none', source: null }
}

/** How the conversation's current order (or picker) was found: the latest 'order_linked' event. */
export async function linkSource(db: SupabaseClient, conversationId: string): Promise<OrderLink['source']> {
  const { data } = await db.from('cs_events').select('body').eq('conversation_id', conversationId).eq('kind', 'order_linked')
    .order('at', { ascending: false }).limit(1)
  const m = /^(number|email|name)\b/.exec((data?.[0]?.body as string | undefined) ?? '')
  return (m?.[1] as OrderLink['source']) ?? null
}
