const SHOPIFY_API_VERSION = '2024-10'

interface OrderNode {
  id: string
  createdAt: string
  physicalLocation: { id: string } | null
  lineItems: { edges: { node: { sku: string | null; quantity: number } }[] }
}

interface OrdersResponse {
  data?: {
    orders: {
      edges: { cursor: string; node: OrderNode }[]
      pageInfo: { hasNextPage: boolean; endCursor: string | null }
    }
  }
  errors?: { message: string }[]
}

/**
 * Sums units sold per SKU at a given Shopify location within a date range,
 * by paginating orders created in that window and filtering to the ones
 * placed at that physical location (POS location, e.g. an event booth).
 *
 * Best-effort: Shopify's `Order.physicalLocation` field availability can
 * vary by API version/plan. Throws on failure — callers should catch and
 * fall back to manual entry rather than block the close-event flow.
 */
export async function fetchUnitsSoldAtLocation(params: {
  locationId: string
  startDate: string // YYYY-MM-DD
  endDate: string   // YYYY-MM-DD (inclusive)
}): Promise<Map<string, number>> {
  const domain = process.env.SHOPIFY_STORE_DOMAIN
  const token = process.env.SHOPIFY_ADMIN_TOKEN
  if (!domain || !token) throw new Error('Missing SHOPIFY_STORE_DOMAIN or SHOPIFY_ADMIN_TOKEN env vars')

  const skuToQty = new Map<string, number>()
  let after: string | null = null
  const searchQuery = `created_at:>='${params.startDate}' AND created_at:<='${params.endDate}T23:59:59Z'`

  for (let page = 0; page < 50; page++) { // safety cap
    const query = `
      query EventOrders($first: Int!, $after: String, $query: String!) {
        orders(first: $first, after: $after, query: $query) {
          edges {
            cursor
            node {
              id
              createdAt
              physicalLocation { id }
              lineItems(first: 100) {
                edges { node { sku quantity } }
              }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `

    const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { first: 50, after, query: searchQuery } }),
    })

    if (!res.ok) throw new Error(`Shopify API ${res.status}: ${await res.text()}`)

    const json = await res.json() as OrdersResponse
    if (json.errors?.length) throw new Error(`Shopify GraphQL: ${json.errors.map((e) => e.message).join('; ')}`)

    const conn = json.data?.orders
    if (!conn) break

    for (const edge of conn.edges) {
      const order = edge.node
      if (order.physicalLocation?.id !== params.locationId) continue
      for (const li of order.lineItems.edges) {
        const sku = (li.node.sku ?? '').trim().toUpperCase()
        if (!sku) continue
        skuToQty.set(sku, (skuToQty.get(sku) ?? 0) + li.node.quantity)
      }
    }

    if (!conn.pageInfo.hasNextPage) break
    after = conn.pageInfo.endCursor
  }

  return skuToQty
}

/**
 * Read-only: net sales and units per SKU at one Shopify location, for event history.
 * Pages until every order in the window is read, or stops at `budgetMs` and returns
 * complete=false. Callers must not mark a partial read as synced.
 * Net sales = line-item discounted total (after line discounts, before order-level refunds).
 */
export async function fetchNetSalesAtLocation(params: {
  locationId: string
  startDate: string
  endDate: string
  budgetMs: number
}): Promise<{ lines: Map<string, { qty: number; netSales: number }>; complete: boolean; orders: number }> {
  const domain = process.env.SHOPIFY_STORE_DOMAIN
  const token = process.env.SHOPIFY_ADMIN_TOKEN
  if (!domain || !token) throw new Error('Missing SHOPIFY_STORE_DOMAIN or SHOPIFY_ADMIN_TOKEN env vars')

  const started = Date.now()
  const lines = new Map<string, { qty: number; netSales: number }>()
  let orders = 0
  let after: string | null = null
  const searchQuery = `created_at:>='${params.startDate}' AND created_at:<='${params.endDate}T23:59:59Z'`

  for (;;) {
    if (Date.now() - started > params.budgetMs) return { lines, complete: false, orders }
    const query = `
      query EventOrdersNet($first: Int!, $after: String, $query: String!) {
        orders(first: $first, after: $after, query: $query) {
          edges { cursor node {
            id
            physicalLocation { id }
            lineItems(first: 100) { edges { node { sku quantity discountedTotalSet { shopMoney { amount } } } } }
          } }
          pageInfo { hasNextPage endCursor }
        }
      }`
    const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { first: 50, after, query: searchQuery } }),
    })
    if (!res.ok) throw new Error(`Shopify API ${res.status}`)
    const json = await res.json() as {
      data?: { orders: { edges: { node: { physicalLocation: { id: string } | null; lineItems: { edges: { node: { sku: string | null; quantity: number; discountedTotalSet: { shopMoney: { amount: string } } } }[] } } }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }
      errors?: { message: string }[]
    }
    if (json.errors?.length) throw new Error(`Shopify GraphQL: ${json.errors.map((e) => e.message).join('; ')}`)
    const conn = json.data?.orders
    if (!conn) return { lines, complete: true, orders }
    for (const edge of conn.edges) {
      if (edge.node.physicalLocation?.id !== params.locationId) continue
      orders++
      for (const li of edge.node.lineItems.edges) {
        const sku = (li.node.sku ?? '').trim().toUpperCase()
        if (!sku) continue
        const cur = lines.get(sku) ?? { qty: 0, netSales: 0 }
        cur.qty += li.node.quantity
        cur.netSales += Number(li.node.discountedTotalSet.shopMoney.amount)
        lines.set(sku, cur)
      }
    }
    if (!conn.pageInfo.hasNextPage) return { lines, complete: true, orders }
    after = conn.pageInfo.endCursor
  }
}
