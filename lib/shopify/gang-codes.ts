import { shopifyGraphQL } from './gang-perk'

// First-timer Gang discount codes on Shopify:
//  - Free pair: RM14 off any purchase, single use, once per customer.
//  - Lifetime : 15% off every order, no expiry, unlimited uses.
// Both are restricted to the member's Shopify customer record (same
// pattern as the original standing perk), so the codes are personal.

const CREATE_MUTATION = `
  mutation CreateGangDiscount($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }`

interface CreateResult {
  discountCodeBasicCreate: {
    codeDiscountNode: { id: string } | null
    userErrors: { field: string[]; message: string }[]
  }
}

async function createDiscount(basicCodeDiscount: Record<string, unknown>): Promise<string> {
  const data = await shopifyGraphQL<CreateResult>(CREATE_MUTATION, { basicCodeDiscount })
  const { codeDiscountNode, userErrors } = data.discountCodeBasicCreate
  if (userErrors.length || !codeDiscountNode) {
    throw new Error(`discountCodeBasicCreate failed: ${userErrors.map((e) => e.message).join('; ') || 'no node returned'}`)
  }
  return codeDiscountNode.id
}

export async function createFreePairDiscount(customerId: string, code: string): Promise<string> {
  return createDiscount({
    title: `Join Our Gang — Free Pair ${code}`,
    code,
    startsAt: new Date().toISOString(),
    appliesOncePerCustomer: true,
    usageLimit: 1,
    combinesWith: { productDiscounts: false, orderDiscounts: false, shippingDiscounts: false },
    context: { customers: { add: [customerId] } },
    customerGets: {
      items: { all: true },
      value: { discountAmount: { amount: '14.00', appliesOnEachItem: false } },
    },
  })
}

// BXGY discounts can't target "all items" — this is the store's standing
// "Discount Eligible (excl. Buy & Free)" collection, which keeps the
// bundle-page products out of the deal.
const DISCOUNT_ELIGIBLE_COLLECTION = 'gid://shopify/Collection/480159236404'

const BXGY_CREATE_MUTATION = `
  mutation CreateGangBxgy($bxgyCodeDiscount: DiscountCodeBxgyInput!) {
    discountCodeBxgyCreate(bxgyCodeDiscount: $bxgyCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }`

interface BxgyCreateResult {
  discountCodeBxgyCreate: {
    codeDiscountNode: { id: string } | null
    userErrors: { field: string[]; message: string }[]
  }
}

// Standing member deal: buy 5 pairs, cheapest 6th free. Reusable forever,
// locked to the member's customer record, combinable with free shipping
// (5 paid pairs clears the free-ship threshold on their own).
export async function createBuy5Free1Discount(customerId: string, code: string): Promise<string> {
  const data = await shopifyGraphQL<BxgyCreateResult>(BXGY_CREATE_MUTATION, {
    bxgyCodeDiscount: {
      title: `Gang Buy 5 Free 1 — ${code}`,
      code,
      startsAt: new Date().toISOString(),
      usageLimit: null,
      appliesOncePerCustomer: false,
      usesPerOrderLimit: 1,
      combinesWith: { productDiscounts: false, orderDiscounts: false, shippingDiscounts: true },
      context: { customers: { add: [customerId] } },
      customerBuys: {
        items: { collections: { add: [DISCOUNT_ELIGIBLE_COLLECTION] } },
        value: { quantity: '5' },
      },
      customerGets: {
        items: { collections: { add: [DISCOUNT_ELIGIBLE_COLLECTION] } },
        value: { discountOnQuantity: { quantity: '1', effect: { percentage: 1.0 } } },
      },
    },
  })
  const { codeDiscountNode, userErrors } = data.discountCodeBxgyCreate
  if (userErrors.length || !codeDiscountNode) {
    throw new Error(`discountCodeBxgyCreate failed: ${userErrors.map((e) => e.message).join('; ') || 'no node returned'}`)
  }
  return codeDiscountNode.id
}

export async function createLifetimeDiscount(customerId: string, code: string): Promise<string> {
  return createDiscount({
    title: `Gang Lifetime 15% — ${code}`,
    code,
    startsAt: new Date().toISOString(),
    appliesOncePerCustomer: false,
    usageLimit: null,
    combinesWith: { productDiscounts: false, orderDiscounts: false, shippingDiscounts: false },
    context: { customers: { add: [customerId] } },
    customerGets: {
      items: { all: true },
      value: { percentage: 0.15 },
    },
  })
}
