// CM PT pay: hourly sales for the Central Market kiosk from Shopify (ShopifyQL).
// READ-ONLY: one GraphQL query (shopifyqlQuery). Never a mutation.
// Uses the existing Admin token (SHOPIFY_STORE_DOMAIN + SHOPIFY_ADMIN_TOKEN);
// needs the read_reports scope. ShopifyQL hours come back in UTC.
//
// TODO(cm-till): when the CM till goes live, add a switch (lib/cm/pt-pay-config.ts
// PT_SALES_SOURCE) to read hourly sales from cm_sales instead of Shopify.

import { PT_POS_LOCATION } from './pt-pay-config'
import { addDays, parseHour, type HourlySale } from './pt-pay'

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

/** Fetch the week's hourly sales. Throws PtSalesError with a plain message. */
export async function fetchPtHourlySales(weekStart: string, opts: { signal?: AbortSignal } = {}): Promise<{ hourly: HourlySale[]; query: string }> {
  const domain = process.env.SHOPIFY_STORE_DOMAIN
  const token = process.env.SHOPIFY_ADMIN_TOKEN
  if (!domain || !token) throw new PtSalesError('Shopify is not set up (SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_TOKEN missing).')
  const query = ptSalesQuery(weekStart)
  let res: Response
  try {
    res = await fetch(`https://${domain}/admin/api/${PT_SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query: GQL, variables: { q: query } }),
      signal: opts.signal ?? AbortSignal.timeout(25_000),
    })
  } catch (e) {
    throw new PtSalesError(`Could not reach Shopify: ${(e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message.slice(0, 120)}`)
  }
  const body = (await res.json().catch(() => ({}))) as { data?: { shopifyqlQuery?: QlResponse }; errors?: { message?: string }[] }
  if (!res.ok) throw new PtSalesError(`Shopify returned HTTP ${res.status}${res.status === 403 ? ' (the Admin token needs the read_reports scope)' : ''}.`)
  if (body.errors?.length) {
    const msg = body.errors.map((e) => e.message ?? '').join('; ').slice(0, 300)
    throw new PtSalesError(`Shopify error: ${msg}${/access|scope/i.test(msg) ? ' (the Admin token needs the read_reports scope)' : ''}`)
  }
  if (!body.data?.shopifyqlQuery) throw new PtSalesError('Shopify returned no ShopifyQL result.')
  return { hourly: parseShopifyHourly(body.data.shopifyqlQuery), query }
}
