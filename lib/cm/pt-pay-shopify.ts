// CM PT pay: hourly sales for the Central Market kiosk from Shopify. READ-ONLY: only GraphQL
// queries (orders, shopifyqlQuery), never a mutation. Uses the existing Admin token
// (SHOPIFY_STORE_DOMAIN + SHOPIFY_ADMIN_TOKEN).
//
// Main path: POS orders (read_orders) at PT_POS_LOCATION (Order.retailLocation), not cancelled,
// not test; each order's current total minus refunds, by the hour of processedAt.
// Fallback: ShopifyQL (read_reports), only when the orders can't be read.
// Days from CM_TILL_START on use XCMS's till instead (pt-pay-sources.ts / pt-pay-db.ts);
// Shopify is then only read to flag sales still rung on Shopify.

import { PT_POS_LOCATION, PT_TZ_OFFSET_HOURS, SHOPIFY_ORDERS_WINDOW_DAYS } from './pt-pay-config'
import { addDays, parseHour, type HourlySale } from './pt-pay'
import { ordersOutOfWindow, ordersToHourly, type ShopifyFetch, type ShopifyOrderNode } from './pt-pay-sources'

// shopifyqlQuery is not in 2024-10 (lib/shopify/gang-perk.ts); it is in 2025-10.
export const PT_SHOPIFY_API_VERSION = '2025-10'

export class PtSalesError extends Error {}

export const ptSalesQuery = (weekStart: string): string =>
  `FROM sales SHOW total_sales WHERE pos_location_name = '${PT_POS_LOCATION.replace(/'/g, "\\'")}' TIMESERIES hour SINCE ${weekStart} UNTIL ${addDays(weekStart, 6)}`

const GQL = `query PtHourlySales($q: String!) {
  shopifyqlQuery(query: $q) {
    parseErrors
    tableData { columns { name dataType } rows }
  }
}`

type Column = { name: string; dataType?: string }
type QlResponse = { parseErrors?: unknown[]; tableData?: { columns?: Column[]; rows?: unknown } | null }

/** Turn ShopifyQL table rows (objects or arrays) into [{h, s}] keyed by UTC hour. Pure. */
export function parseShopifyHourly(resp: QlResponse): HourlySale[] {
  const errs = (resp.parseErrors ?? []).map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).filter(Boolean)
  if (errs.length) throw new PtSalesError(`ShopifyQL parse error: ${errs.join('; ').slice(0, 300)}`)
  const cols = resp.tableData?.columns ?? []
  let rows = resp.tableData?.rows ?? []
  if (typeof rows === 'string') { try { rows = JSON.parse(rows) } catch { throw new PtSalesError('ShopifyQL rows were not JSON') } }
  if (!Array.isArray(rows)) throw new PtSalesError('ShopifyQL returned no rows table')
  const timeIdx = Math.max(0, cols.findIndex((c) => c.name === 'hour' || /hour|time/i.test(c.dataType ?? '')))
  const salesIdx = cols.findIndex((c) => c.name === 'total_sales')
  if (cols.length && salesIdx < 0) throw new PtSalesError('ShopifyQL result has no total_sales column')
  const timeName = cols[timeIdx]?.name ?? 'hour'
  const sums = new Map<string, number>()
  for (const row of rows) {
    const rawH = Array.isArray(row) ? row[timeIdx] : (row as Record<string, unknown>)?.[timeName]
    const rawS = Array.isArray(row) ? row[salesIdx < 0 ? 1 : salesIdx] : (row as Record<string, unknown>)?.total_sales
    const d = parseHour(String(rawH ?? ''))
    if (!d) throw new PtSalesError(`ShopifyQL returned an hour we can't read: "${String(rawH).slice(0, 40)}"`)
    const n = Number(rawS ?? 0)
    if (!Number.isFinite(n)) throw new PtSalesError(`ShopifyQL returned sales we can't read: "${String(rawS).slice(0, 40)}"`)
    d.setUTCMinutes(0, 0, 0)
    const key = d.toISOString().replace('.000Z', 'Z')
    sums.set(key, Math.round(((sums.get(key) ?? 0) + n) * 100) / 100)
  }
  return [...sums.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([h, s]) => ({ h, s }))
}

type GqlResult<T> = { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] }
class ShopifyAccessError extends PtSalesError {}

async function shopifyGql<T>(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const domain = process.env.SHOPIFY_STORE_DOMAIN
  const token = process.env.SHOPIFY_ADMIN_TOKEN
  if (!domain || !token) throw new PtSalesError('Shopify is not set up (SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_TOKEN missing).')
  if (/^\s*mutation/i.test(query)) throw new PtSalesError('PT pay never writes to Shopify.')
  let res: Response
  try {
    res = await fetch(`https://${domain}/admin/api/${PT_SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
      signal: signal ?? AbortSignal.timeout(20_000),
    })
  } catch (e) {
    throw new PtSalesError(`Could not reach Shopify: ${(e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message.slice(0, 120)}`)
  }
  const body = (await res.json().catch(() => ({}))) as GqlResult<T>
  if (res.status === 401 || res.status === 403) throw new ShopifyAccessError(`Shopify refused the token (HTTP ${res.status}).`)
  if (!res.ok) throw new PtSalesError(`Shopify returned HTTP ${res.status}.`)
  if (body.errors?.length) {
    const msg = body.errors.map((e) => e.message ?? '').join('; ').slice(0, 300)
    const denied = body.errors.some((e) => e.extensions?.code === 'ACCESS_DENIED') || /access denied|required access|scope/i.test(msg)
    throw new (denied ? ShopifyAccessError : PtSalesError)(`Shopify error: ${msg}`)
  }
  if (!body.data) throw new PtSalesError('Shopify returned no data.')
  return body.data
}

/** Fetch the week's hourly sales with ShopifyQL (needs read_reports). Throws PtSalesError. */
export async function fetchPtHourlySalesQl(weekStart: string): Promise<{ hourly: HourlySale[]; query: string }> {
  const query = ptSalesQuery(weekStart)
  let data: { shopifyqlQuery?: QlResponse }
  try {
    data = await shopifyGql<{ shopifyqlQuery?: QlResponse }>(GQL, { q: query })
  } catch (e) {
    if (e instanceof ShopifyAccessError) throw new ShopifyAccessError(`${e.message} (ShopifyQL needs the read_reports scope)`)
    throw e
  }
  if (!data.shopifyqlQuery) throw new PtSalesError('Shopify returned no ShopifyQL result.')
  return { hourly: parseShopifyHourly(data.shopifyqlQuery).map((r) => ({ ...r, src: 'shopify' as const })), query }
}

const SCOPES_GQL = `query PtScopes { currentAppInstallation { accessScopes { handle } } }`

export const ORDERS_GQL = `query PtPosOrders($q: String!, $after: String) {
  orders(first: 250, after: $after, query: $q, sortKey: PROCESSED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id processedAt cancelledAt test
      retailLocation { name }
      currentTotalPriceSet { shopMoney { amount } }
      totalPriceSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
    }
  }
}`
const MAX_ORDER_PAGES = 40

/** The orders search for one pay week: MYT Thursday 00:00 to the next Thursday 00:00. */
export function ptOrdersQuery(weekStart: string): string {
  const utc = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - PT_TZ_OFFSET_HOURS * 3600_000).toISOString().replace('.000Z', 'Z')
  return `processed_at:>='${utc(weekStart)}' processed_at:<'${utc(addDays(weekStart, 7))}' test:false -status:cancelled`
}

/** The week's POS orders at the kiosk → hourly sales (needs read_orders). Throws PtSalesError. */
export async function fetchPtOrdersHourly(weekStart: string): Promise<{ hourly: HourlySale[]; detail: string }> {
  const q = ptOrdersQuery(weekStart)
  const nodes: ShopifyOrderNode[] = []
  let after: string | null = null
  for (let page = 0; ; page++) {
    if (page >= MAX_ORDER_PAGES) throw new PtSalesError(`More than ${MAX_ORDER_PAGES * 250} Shopify orders in one week: stopped.`)
    type Page = { orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyOrderNode[] } }
    const data: Page = await shopifyGql<Page>(ORDERS_GQL, { q, after })
    nodes.push(...(data.orders?.nodes ?? []))
    if (!data.orders?.pageInfo?.hasNextPage) break
    after = data.orders.pageInfo.endCursor
  }
  const sum = ordersToHourly(nodes, PT_POS_LOCATION)
  return {
    hourly: sum.hourly,
    detail: `Shopify orders at POS location "${PT_POS_LOCATION}": ${sum.counted} counted (current total minus refunds, by processedAt); skipped ${sum.cancelled} cancelled, ${sum.test} test, ${sum.other_location} other location. Search: ${q}`,
  }
}

/**
 * The week's Shopify hourly sales: orders first; ShopifyQL only if the token can't read
 * orders. Never throws: returns { error } so the caller decides (a Shopify day needs it; a
 * till-only week just flags that the check could not run).
 */
export async function fetchShopifySales(weekStart: string, now: Date = new Date()): Promise<ShopifyFetch> {
  // read_orders only sees the last 60 days: an older week would come back empty, not wrong-
  // looking. Refuse it unless the token has read_all_orders.
  if (ordersOutOfWindow(weekStart, now)) {
    let scopes: string[]
    try {
      const d = await shopifyGql<{ currentAppInstallation?: { accessScopes?: { handle: string }[] } }>(SCOPES_GQL, {})
      scopes = (d.currentAppInstallation?.accessScopes ?? []).map((s) => s.handle)
    } catch (e) {
      return { error: `Could not check the Shopify token's scopes for a week over ${SHOPIFY_ORDERS_WINDOW_DAYS} days old (${(e as Error).message.slice(0, 160)}).` }
    }
    if (!scopes.includes('read_all_orders')) {
      return { error: `This week starts over ${SHOPIFY_ORDERS_WINDOW_DAYS} days ago. The Shopify token (read_orders) only sees the last ${SHOPIFY_ORDERS_WINDOW_DAYS} days of orders, so it would pay this week as if it had no sales. Add the read_all_orders scope to the Shopify app to recalculate it.` }
    }
  }
  try {
    const r = await fetchPtOrdersHourly(weekStart)
    return { hourly: r.hourly, method: 'orders', detail: r.detail }
  } catch (e) {
    const ordersMsg = (e as Error).message
    if (!(e instanceof ShopifyAccessError)) return { error: ordersMsg }
    try {
      const r = await fetchPtHourlySalesQl(weekStart)
      return { hourly: r.hourly, method: 'shopifyql', detail: `ShopifyQL fallback (orders not readable: ${ordersMsg.slice(0, 120)}). Query: ${r.query}` }
    } catch (e2) {
      return { error: `Could not read Shopify orders (${ordersMsg.slice(0, 160)}) and ShopifyQL also failed (${(e2 as Error).message.slice(0, 160)}). The token needs read_orders.` }
    }
  }
}
