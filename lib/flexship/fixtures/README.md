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
(21 Dec 2026; the whole log's first pages are POS sales). REAL layout, checked 21 Dec 2026 on #28083:
header Error Log ID | Marketplace Order ID | Information | Status | Action; each entry is TWO <tr> (5 cells,
then one colspan cell "Comments : …"). SKU = the label after "Affected by SKU" in Information; the Status
cell has a red fa-times icon (Fail) and "Date Added <span>2026-12-19 14:17:19</span>". Log ids are made up.
- `error-log-product-not-found.html`: #28083's 7 entries "Product not found in the product management"
  (PCLAYPOT CHICKEN RICE, PCHAR KEUY TEOW, PWAN TAN HOR, PKOLO MEE, PBANANA LEAF, PFISH HEAD CURRY,
  PKAM HEONG CRAB).
- `error-log-pos.html`: one POS entry "Location ID not match orders", no Affected by SKU (ignored everywhere).
- `error-log-empty.html`: the same header with "No results!" (the live empty page was not seen).
