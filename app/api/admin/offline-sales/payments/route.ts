/**
 * GET /api/admin/offline-sales/payments?from=&to=&place=
 * Payment split including Shopify POS days. The synced Shopify table has no payment type, so it is
 * read live from Shopify (read-only; the token sees the last 60 days). Older sales stay "unknown".
 */
import { type NextRequest } from 'next/server'
import { requireCmAdmin } from '@/lib/cm/auth'
import { apiError, json } from '@/lib/cm/admin-http'
import { klDayEnd, klDayStart, parseRange } from '@/lib/cm/range'
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'
import { loadFacts } from '@/lib/offline-sales/load'
import { paymentOf, type Payment } from '@/lib/offline-sales/facts'
import { summarise, withShopifyPayments } from '@/lib/offline-sales/summary'

export const maxDuration = 60

type Page = { orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { id: string; paymentGatewayNames: string[] }[] } }
const QUERY = `query OfflinePayments($q: String!, $after: String) {
  orders(first: 250, after: $after, query: $q, sortKey: PROCESSED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { id paymentGatewayNames }
  }
}`
const MAX_PAGES = 20

export async function GET(request: NextRequest) {
  const auth = await requireCmAdmin()
  if ('error' in auth) return auth.error
  const sp = request.nextUrl.searchParams
  const range = parseRange(sp)
  if ('error' in range) return apiError(range.error, 400)
  const { from, to } = range
  try {
    const { facts } = await loadFacts(auth.db, from, to)
    const methods = new Map<string, Payment>()
    const q = `source_name:pos processed_at:>='${klDayStart(from)}' processed_at:<'${klDayEnd(to)}'`
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: Page = await shopifyGraphQL<Page>(QUERY, { q, after })
      for (const o of data.orders.nodes) {
        const kinds = [...new Set(o.paymentGatewayNames.map(paymentOf))]
        methods.set(o.id, kinds.length === 1 ? kinds[0] : kinds.length ? 'other' : 'unknown')
      }
      if (!data.orders.pageInfo.hasNextPage) break
      after = data.orders.pageInfo.endCursor
    }
    const s = summarise({ facts: withShopifyPayments(facts, methods), from, to, scope: sp.get('place') ?? '', now: new Date() })
    return json({ payments: s.payments })
  } catch (e) {
    console.error('[offline-sales payments]', e)
    return apiError('Could not read payment types from Shopify', 502)
  }
}
