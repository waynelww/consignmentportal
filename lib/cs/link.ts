// Link a conversation to an order: (1) an order number in the subject/body, (2) else the
// sender's orders by email (order tracker rows, then Shopify read-only), newest first.
// Several and none named → candidates for the picker; none → the draft asks for the number.
import type { SupabaseClient } from '@supabase/supabase-js'
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'

export interface OrderLink {
  orderName: string | null
  orderTrackingId: string | null
  candidates: string[]
  how: 'named' | 'email' | 'picker' | 'none'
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
  p: { text: string; email: string | null },
  deps: { byEmail?: ShopifyOrdersByEmail | null } = {},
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
    return { orderName: mentioned[0], orderTrackingId: row?.id ?? null, candidates: [], how: 'named' }
  }

  // By the sender's email (newest first).
  let byEmail: { id: string | null; name: string }[] = []
  if (p.email) {
    const esc = p.email.replace(/[%_\\]/g, (c) => `\\${c}`)
    const { data } = await db.from('order_tracking').select('id, order_name').ilike('email', esc).order('paid_at', { ascending: false, nullsFirst: false }).limit(10)
    byEmail = ((data ?? []) as { id: string; order_name: string }[]).map((r) => ({ id: r.id, name: r.order_name }))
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
      return { orderName: o.name, orderTrackingId: o.id, candidates: [], how: 'named' }
    }
    return { orderName: null, orderTrackingId: null, candidates: mentioned.slice(0, 10), how: 'picker' }
  }
  if (byEmail.length === 1) return { orderName: byEmail[0].name, orderTrackingId: byEmail[0].id, candidates: [], how: 'email' }
  if (byEmail.length > 1) return { orderName: null, orderTrackingId: null, candidates: byEmail.map((o) => o.name), how: 'picker' }
  return { orderName: null, orderTrackingId: null, candidates: [], how: 'none' }
}
