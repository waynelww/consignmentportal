# Flexship HTML fixtures (made up)

Hand-written pages shaped like the Flexship merchant portal, used by `scripts/test-order-tracker.ts`
and the local mock portal (`scripts/e2e/order-tracker/mock-flexship.mjs`). Every order, name,
tracking number and place here is invented. No real customer data.

When the real portal's HTML is seen for the first time (use "Test Flexship connection" on
/admin/orders), compare with these and adjust `lib/flexship/parse.ts` + these files together.
