// Shopify Admin calls for Xocks Card. Uses Gang's GraphQL client (shopifyGraphQL) read-only and
// changes nothing in Gang. Cards are NOT restricted to a customer account and no Shopify customers
// are created: context.all = ALL.
import { shopifyGraphQL } from '@/lib/shopify/gang-perk'

const CREATE = `
  mutation CreateCardDiscount($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }`

export interface CardDiscountInput {
  code: string
  percent: number      // 10 -> 0.10
  minSpend: number     // RM
  startsAt: Date
  endsAt: Date
}

/** Creates the unique single-use percentage code. Returns the Shopify discount node id. */
export async function createCardDiscount(input: CardDiscountInput): Promise<string> {
  const data = await shopifyGraphQL<{
    discountCodeBasicCreate: { codeDiscountNode: { id: string } | null; userErrors: { message: string }[] }
  }>(CREATE, {
    basicCodeDiscount: {
      title: `Xocks Card — ${input.code}`,
      code: input.code,
      startsAt: input.startsAt.toISOString(),
      endsAt: input.endsAt.toISOString(),
      appliesOncePerCustomer: true,
      usageLimit: 1,
      combinesWith: { productDiscounts: false, orderDiscounts: false, shippingDiscounts: false },
      context: { all: 'ALL' },
      minimumRequirement: { subtotal: { greaterThanOrEqualToSubtotal: input.minSpend.toFixed(2) } },
      customerGets: {
        items: { all: true },
        value: { percentage: input.percent / 100 },
      },
    },
  })
  const { codeDiscountNode, userErrors } = data.discountCodeBasicCreate
  if (userErrors.length || !codeDiscountNode) {
    throw new Error(`discountCodeBasicCreate failed: ${userErrors.map((e) => e.message).join('; ') || 'no node returned'}`)
  }
  return codeDiscountNode.id
}

/** Looks a code up by its text (case-insensitive). Used to recover after a timed-out create. */
export async function findCardDiscountByCode(code: string): Promise<string | null> {
  const data = await shopifyGraphQL<{ codeDiscountNodeByCode: { id: string } | null }>(
    `query FindCardCode($code: String!) { codeDiscountNodeByCode(code: $code) { id } }`,
    { code },
  )
  return data.codeDiscountNodeByCode?.id ?? null
}

/** Switches the code off so it can no longer be used online. Throws on any user error. */
export async function deactivateCardDiscount(discountNodeId: string): Promise<void> {
  const data = await shopifyGraphQL<{
    discountCodeDeactivate: { codeDiscountNode: { id: string } | null; userErrors: { message: string }[] }
  }>(
    `mutation DeactivateCardCode($id: ID!) {
      discountCodeDeactivate(id: $id) { codeDiscountNode { id } userErrors { message } }
    }`,
    { id: discountNodeId },
  )
  const { userErrors } = data.discountCodeDeactivate
  if (userErrors.length) throw new Error(userErrors.map((e) => e.message).join('; '))
}

export interface OrderCardInfo {
  orderName: string
  sourceName: string | null
  discountCodes: string[]
  subtotal: number
  discount: number
}

/** Order facts needed to record a Xocks Card redemption online. Re-fetched from Shopify, never trusted from the webhook. */
export async function fetchOrderCardInfo(orderId: string | number): Promise<OrderCardInfo | null> {
  const data = await shopifyGraphQL<{
    order: {
      name: string
      sourceName: string | null
      discountCodes: string[]
      subtotalPriceSet: { shopMoney: { amount: string } }
      totalDiscountsSet: { shopMoney: { amount: string } }
    } | null
  }>(
    `query OrderCardInfo($id: ID!) {
      order(id: $id) {
        name sourceName discountCodes
        subtotalPriceSet { shopMoney { amount } }
        totalDiscountsSet { shopMoney { amount } }
      }
    }`,
    { id: `gid://shopify/Order/${orderId}` },
  )
  const o = data.order
  if (!o) return null
  return {
    orderName: o.name,
    sourceName: o.sourceName,
    discountCodes: o.discountCodes ?? [],
    subtotal: Number(o.subtotalPriceSet.shopMoney.amount),
    discount: Number(o.totalDiscountsSet.shopMoney.amount),
  }
}
