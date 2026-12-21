# Flexship HTML fixtures (made up)

Hand-written pages shaped like the Flexship merchant portal, used by `scripts/test-order-tracker.ts`
and the local mock portal (`scripts/e2e/order-tracker/mock-flexship.mjs`). Every order, name,
tracking number and place here is invented. No real customer data.

When the real portal's HTML is seen for the first time (use "Test Flexship connection" on
/admin/orders), compare with these and adjust `lib/flexship/parse.ts` + these files together.

Tracking pages (J&T, `orderTrackingSearch&inline=1`):
- `tracking.html`: the real shape (18 Dec 2026), nested `.tracking-item` divs, newest first, no table.
- `tracking-transit.html`: the same shape, parcel still moving; the newest item has the
  `outfordelivery` CSS class but is an arrival scan.
- `tracking-empty-list.html`: the tracking list with no items (no scans yet).
- `tracking-table.html`, `tracking-list.html`: older table / list shapes, kept as fallbacks.
- `tracking-none.html`: "no record" text. `tracking-changed.html`: unreadable (an error).
- `tracking-gdex.html`: a GDEX parcel (tracking no `MY…`, a BOOM collab order sent by hand from Office)
  on the same page: same nested divs, 6 scans newest first, but day-first dates (`19/11/2026 12:06:07`)
  and English statuses (Pickup, InTransit, OutForDelivery, Delivered). Its script holds more
  `tracking-item` templates, which are not scans.

Marketplace Order Error Log, read per order with `&filter_marketplace_order_id=<Shopify numeric order id>`
(21 Dec 2026; the whole log's first pages are POS sales). Columns found by header text: Affected by SKU,
Comments, Status (only Fail rows count), Date Added (day first), Marketplace Order ID:
- `error-log-product-not-found.html`: 7 Fail rows "Product not found in the product management", one
  Foodie SKU with spaces each (like #28083, refused 19 Dec 2026).
- `error-log-pos.html`: one POS row "Location ID not match orders" (ignored everywhere).
- `error-log-empty.html`: the filtered log with "No results!".
