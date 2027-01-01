# XCMS Operator Handbook

Read this first. It is written for the person (and their Claude) taking over
day-to-day operation of XCMS — everything here was learned the hard way while
building the system.

## What XCMS is

Xocks Consignment Management System for the Xocks sock brand (Malaysia).
Live at **https://consignmentportal.vercel.app**. One Next.js app serving:

- **Consignment core** — stores, products, stock, sales, monthly commission
  invoices (`XCSM-###` numbering), payments and receipt review.
- **Operations** — restock queue + predictions, delivery orders, booth events
  (own event stock: add/remove, separate from Office) and the Event Target Calculator.
- **Xocks Gang CRM** — public page at `/gang`: customers register orders,
  get monthly lucky-draw tickets, first-timers get two personal Shopify
  discount codes. Website orders auto-enroll via a Shopify webhook.
- **OEM calculator**, reports, exports, admin settings.

## Stack and where things run

| Piece | Where | Access needed |
|---|---|---|
| Code | GitHub `waynelww/consignmentportal` | repo collaborator |
| Hosting | Vercel (Hobby) — auto-deploys every push to `main` | push access = deploy ability |
| Function region | `syd1` (Sydney), set by `"regions"` in `vercel.json` (14 Dec 2026) so server code runs next to Supabase (ap-southeast-2). Hobby allows one region at no cost; the default was `iad1` (US East). Exception (21 Dec 2026): the three Flexship routes (order-tracker sync cron, Orders "Refresh now", "Test Flexship connection") set `preferredRegion = 'sin1'` in their route files, next to Flexship in Malaysia; see "Order tracker" → "Flexship region, time limit and kept session" | changing it = a code change |
| Database | Supabase project `mhdyurnrmpjxsjbhbxrp` | dashboard invite |
| Shop | Shopify store `3127c9.myshopify.com` (xocks.co) | staff account if dashboard work needed |
| Email marketing | Klaviyo | account invite if flows/templates needed |
| Transactional email | Resend | key in env |
| Monthly crons | GitHub Actions (`.github/workflows/`) | comes with repo access |

Secrets live in `.env.local` (never committed — get it from Wayne through a
password manager or AirDrop, never chat/email) and mirrored in Vercel project
env vars. Key names: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SHOPIFY_STORE_DOMAIN`, `SHOPIFY_ADMIN_TOKEN`, `CRON_SECRET`, `RESEND_API_KEY`.

## Hard-won rules — do not relearn these

1. **No psql / no ad-hoc DDL.** Schema changes are written as SQL files in
   `supabase/migrations/` first, then applied with the Supabase connector's
   `apply_migration` tool (not pasted by hand) — only after showing the
   current XCMS operator (whoever is running the session) the SQL and
   getting their explicit OK. The connector is scoped to project
   `mhdyurnrmpjxsjbhbxrp` (XCMS) only; never touch any other project.
   **Never drop or delete tables or data without the current operator's
   explicit approval.** Data reads/writes can use the REST API with the service key.
2. **`npx next build` does NOT catch TypeScript errors** (build config
   ignores them). Always also run `npx tsc --noEmit -p tsconfig.json`.
   A handful of pre-existing implicit-`any` errors are known and ignorable.
3. **This Next.js version differs from training data.** Read
   `node_modules/next/dist/docs/` before writing framework code (AGENTS.md).
4. **Vercel Hobby functions: 60 s is this repo's usual `maxDuration`** (Hobby with
   Fluid compute allows up to 300 s; the order tracker's Flexship routes use 300
   since 21 Dec 2026). A killed function returns an
   empty body, which Safari surfaces as "The string did not match the
   expected pattern". Long jobs must batch/parallelise (see
   `lib/shopify/sync-inventory.ts`) and clients must guard `res.json()`.
5. **Vercel Hobby caps at 2 cron jobs** — that's why monthly invoices and
   backups run from GitHub Actions instead (`CRON_SECRET`-protected
   endpoints, retried, idempotent).
6. **Money semantics:** `commission_amount` = the store's cut;
   `xocks_revenue` = what the store must transfer to Xocks
   (revenue − commission). Stores pay by the 7th. Never confuse the two.
7. **Invoice numbers (`XCSM-###`)** are permanent: assigned MAX+1 under a
   unique index (never COUNT — deletions must not reissue), backfilled
   001–042, generation-time numbers start at 100. Paid invoices' stored
   PDFs are immutable; pending ones may be regenerated.
8. **Sequential-code pattern:** anything needing gap-free-ish sequences
   (ticket numbers, invoice numbers, DO numbers) uses MAX+1 + retry on
   Postgres error 23505. Generic helper: `lib/sequence-code.ts`.
9. **Gang discount codes** avoid the characters O/I/L/0
   (`lib/gang/first-timer.ts`), are customer-restricted on Shopify, and the
   Shopify custom app token needs `write_discounts` + `write_customers`
   (already granted — app "Performance Tracker Integration").
10. **Gang webhook** (`/api/gang/shopify-webhook`): treats the payload only
    as "look up order X" — all facts re-fetched from Shopify; only
    `sourceName === 'web'` orders auto-enroll (POS/wholesale must not);
    always returns 200 to avoid Shopify retry storms.
11. **Verify on the deployed site, not just locally** — several past bugs
    only appeared under Vercel's limits.
12. **Never touch Office (HQ) stock.** Office is backup stock only. Nothing we
    build may read or change Office quantities: no code path may add to, take
    from, or check Office stock. Movements into and out of a sales location
    (events, Central Market) go from NULL or to NULL, never through Office.
    Exception, approved by the operator (17 Dec 2026): two features read Office
    (HQ) quantities live from Shopify, read-only, through the same read
    (`lib/catalogue/read-office-stock.ts`): the **Colour Catalogue** (display only)
    and the **store restock request check** (a store cannot request a colour with
    fewer than 4 pairs at Office; see "Store restock request: Office (HQ) check"
    below). Neither writes to Shopify, `location_stock` or `stock_transfers`, and
    no code may use those numbers to change stock.
13. **A user-client write that RLS blocks does not error: it changes 0 rows.** Every
    `.update()`/`.delete()` in `app/api` must `.select('id')` and treat 0 rows as a failure.
    Store sale edits (`PATCH /api/sales/[saleId]`, `lib/sales/edit-sale.ts`) had this bug from
    Sep to 22 Dec 2026: `sales` has no UPDATE policy for store_owner, so the sale never changed
    while stock did. The route now checks access itself, then reads and writes with the admin
    client in this order: sale (guarded on its old quantity) → stock (guarded on its old
    quantity; on failure the sale is put back) → `stock_movements` row last. Tests:
    `scripts/test-sale-edit.ts` (unit), `scripts/test-sale-edit-db.ts` (local DB),
    `scripts/e2e/sale-edit/run.mjs` (E2E, local DB).

## WhatsApp (Cloud API)

Store blasts and CS tracking run on Meta's WhatsApp Cloud API directly (no
BSP) — one-time Meta setup is in `docs/WHATSAPP_SETUP.md`. The moving parts:

- **Admin page** `/admin/whatsapp`: template blasts to active stores' PIC
  phones (preview → send in batches of 25 per invocation, resumable), test
  send, per-recipient delivery/read status, CS first-response times.
- **Webhook** `/api/wa/webhook`: Meta posts inbound messages + status
  events; signature-checked (`WHATSAPP_APP_SECRET`), always returns 200 to
  processing failures (like the Gang webhook, retry-storm avoidance).
- **Tables** `wa_contacts` / `wa_messages` / `wa_blasts` — one message log
  for both directions keyed by `conversation_key` (normalized phone, via
  `normalizePhone`), designed so the Phase 2 AI auto-replier can read whole
  threads. Raw inbound payloads kept in `wa_messages.payload`.
- **Tier awareness**: Meta caps unique recipients per rolling 24h
  (250/1,000/2,000…). `WHATSAPP_TIER_LIMIT` env var mirrors the current
  tier — bump it in Vercel when Meta upgrades the tier, or blasts will cap
  too early. Opt-outs (STOP/UNSUBSCRIBE/BERHENTI inbound) are honoured
  automatically.
- **Coexistence caveat**: CS replies typed in the WhatsApp Business app are
  invisible to the Cloud API (and the response-time metric) until app-echo
  webhooks are added; keep opening the Business app at least every ~13 days
  or API sending stops.
- Env keys: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`,
  `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_TIER_LIMIT`.
- Cost: marketing template ≈ RM0.35/msg (the launch dialog shows the total);
  utility ≈ RM0.056; inbound/service free for the first 1,000 convos/month.

## Performance dashboard & Shopify orders sync

`/admin/performance` shows revenue across channels (website via synced
Shopify orders, marketplaces via manual CSV upload on the same page).
A GitHub Action (`sync-shopify-orders.yml`) calls
`/api/cron/sync-shopify-orders` every 2 hours; tables come from
`supabase/migrations/20261026_performance_channels.sql` — like every
migration, it must be pasted into the Supabase SQL editor before the
feature (or the cron) works.

## Offline sales (`/admin/offline-sales`)

One phone-first page for every offline sale: tills, counters, events and consignment stores. Admins only
(super_admin, ops_manager). Read-only; no migration. API `/api/admin/offline-sales`, rules in
`lib/offline-sales/` (`facts.ts` sources and counting, `periods.ts` compare periods, `summary.ts`
totals, `load.ts` reads). Tests: `npx tsx scripts/test-offline-sales.ts`.

- **Counted once: one source per place and day.** Central Market is Shopify POS before `CM_TILL_START`
  (`lib/cm/pt-pay-config.ts`) and `cm_sales` from it. An event day with Event POS sales counts the
  Event POS only. Sales in the other source on such a day are shown as a warning, never added.
- **Left out:** voided sales, test tills, test events, test stores, cancelled and test Shopify orders.
- **Amounts:** after discounts, less refunds (Shopify: the lower of current total and original less
  refunds, as in PT pay). Stores = what shoppers paid (commission still inside). A sale's amount is shared
  over its items, so items, places, hours, part-timers and payments each add up to the total.
- **Names of Shopify events:** `events.shopify_location_id` + dates, then `event_history` mappings, else
  "Event A / B (Shopify, not named)".
- **Compared with:** one day = same weekday last week; month so far = same days of last month; else the
  days straight before. When the period ends today, the earlier one stops at the same time of day.
- **Not in the data:** part-timers and payment type on Shopify days (payment is read live from Shopify,
  last 60 days), time of store sales, Isetan, what outright stores sell on.
- **Sunway Pyramid:** an XCMS event whose name contains "Sunway Pyramid" (or "Isetan") shows with the counters.
- **Home-screen app:** `public/manifest-sales.json` (linked from this page only) opens on this page. The
  login page returns here after signing in (`?next=`, this one address only). `icon-192.png` and
  `icon-512.png` are the icons both manifests name.
- `/admin/performance` does not read `cm_sales` or `pos_sales`; use this page for offline figures.

## Restock Calculator (Wayne's method)

`/admin/restock-calculator` (super_admin + ops_manager), one store at a
time. Maths lives only in `lib/restock/wayne-calc.ts`; test with
`npx tsx scripts/test-wayne-calc.ts` (pins live data for Hyperground STR-015
and ONE NINE NINE STR-019 as of 27 Oct 2026). Separate from
`/admin/predictions`, which is unchanged.

- Period = 2 or 3 months (user's choice, remembered per user in the
  browser) counted back from the store's **last recorded sale**: end = last
  sale, start = end − N months + 1 day (last sale 26 Oct, 3 months →
  27 Jul – 26 Oct). Pairs/month = pairs in the period ÷ months covered. The
  period is split into N one-month blocks ending on the last sale for the
  per-month figures and the consistency check.
- Short history: if the first sale is after that start, the period starts
  at the first sale and months covered = (last − first sale days) ÷ 30.4
  (min 1), with a warning. Under 1 month of sales → "start with 30–50
  pairs", no calculation. Because the period ends on the last sale, the
  "last sale more than 7 days ago" warning matters: unentered sales are
  simply not counted.
- Pairs = sales RM ÷ price per pair. **Kids** (SKU K + number, K1–K12) use
  `restock_calc_price_kids` (RM11.99, their selling price; editable like the
  other prices, code default 11.99, no migration). Otherwise a product counts
  as Special Patches when its `selling_price` ≥ the
  `restock_calc_special_min_selling_price` setting (RM19), else Plain. Word
  SKUs starting with K (KHAKIDURIANC31) are not Kids. Product prices are never
  changed by the calculator. Prices, multipliers, the consistency %
  and stale-sale days are `restock_calc_*` rows in `public.settings`,
  editable from the page.
- **Split across codes** (`restock_calc_split_mode`, default `even`). The
  target is shared evenly across the codes the store carries: each code's
  target = target ÷ number of codes, **rounded up** to a whole pair, and send =
  max(0, code target − on hand). The total target is codes × that figure, so it
  can be a few pairs above pairs/month × 4 ("Target (sum of rounded-up codes)").
  Sold (pairs) and Share columns are for information only in this mode.
- **Switching back to the old method:** Restock Calculator → Settings →
  "Split target across codes" → **By sales share (old method)** → Save
  settings. Each code's target is then target × that code's share of pairs
  sold in the period, rounded to the nearest pair (the previous behaviour).
  Settings apply to the next calculation; plan levels follow at the next daily
  run or with "Recalculate plan".
- The split is stored in each saved calculation's `settings` (JSON). Calculations
  saved before this change have no `split_mode` key and were made by sales share.
- No migration is needed: the setting has a code default (`even`) and the first
  "Save settings" writes the row.
- Nothing is saved on selecting a store or changing 2/3 months. "Save
  calculation" (or "Create restock request", which saves first and links
  the two) writes a row in `restock_calculations`: `period_start` /
  `period_end` = actual dates used, `end_month` = month of the last sale,
  and `settings.period` holds months chosen, months covered and the
  short-history flag (no schema change). Rows are append-only (DB
  trigger): never deleted, only voided with a reason. "Create restock
  request" goes through the normal Restock Queue.
- Read-only bot endpoint: `/api/bot/restock-calc?months=2|3&store_code=`.

## Low stock (stocked levels)

Rule lives only in `lib/restock/low-stock.ts` (pinned by
`npx tsx scripts/test-low-stock.ts`); plan maths stays in `wayne-calc.ts`.

- **Stocked level per code.** Default = the store's `stores.pairs_per_code`
  (set on the new-store form and the store page; default 3). An admin can
  override one code (`store_inventory.stocked_level`, source `manual`) or
  set every code at once ("Set all codes to N", which also clears overrides).
  Delivery orders do not change stocked levels.
- **4-month plan.** A store whose average monthly RM sales over the last
  `restock_plan_avg_months` (3) is at least `restock_plan_min_monthly_sales`
  (RM250) is on the plan (`stores.on_stock_plan`). Its total is the
  4-month quantity from `wayne-calc.ts`, split across carried codes the same way
  as the Restock Calculator (even and rounded up by default; see "Split across
  codes" above), minimum 1 pair per code, so the total can be a few pairs over.
  Plan levels are read-only; they refresh in the 09:00 MYT daily job, or
  with "Recalculate plan" on the store page.
- **Low:** `0 < on hand ≤ max(1, stocked × low_stock_pct / 100)`
  (`low_stock_pct` = 50). **Out:** 0. **Store needs restock:** total on hand
  below `low_stock_pct`% of total stocked, shown as "X of Y pairs (Z%)".
- **Alerts:** no in-app, push or WhatsApp low-stock notifications. A
  `restock_alerts` row is kept for each new low/out code (feeds the
  dashboard). The daily email is the only alert.
- **Daily email:** `.github/workflows/low-stock-summary.yml` calls
  `/api/cron/low-stock-summary` at 09:00 MYT. It refreshes the plan levels,
  then emails `low_stock_alert_email` (vaernandbk@gmail.com) through
  Resend: stores needing restock, worst first, with their low codes.
- Migration `supabase/migrations/20261029_low_stock_levels.sql` backfills
  `stores.pairs_per_code` from the most common quantity on each store's
  initial DO (ties go to the larger quantity; no initial DO → 3). It does
  not touch `store_inventory` quantities. `restock_threshold` is no longer
  read and can be dropped in a later migration.

## Office (HQ) stock: red and amber warnings

The restock screens show live stock from the Shopify **Office (HQ)** location
only. Nothing else (no other Shopify location) feeds these numbers.

- **Where the numbers come from:** the Shopify location "Office (HQ)"
  (`gid://shopify/Location/97815986484`). Stored per product as
  `products.hq_available_qty` with `products.hq_synced_at`. Matched by SKU.
  Rule: `lib/stock/hq-availability.ts`; sync: `lib/shopify/sync-inventory.ts`.
- **Red "Out at HQ":** Office (HQ) has 0 of that product.
- **Amber "Only X at HQ":** Office (HQ) has fewer than the pairs being asked
  for. On the Restock Calculator it is the suggested Send; on Restocks it is the
  approved qty; on Delivery Orders it is the line qty; on Stock it is the pairs
  the low codes need to get back to their stocked level.
- **Warnings only.** Nothing is blocked. Admins can still add or approve red and
  amber items.
- **Stores** see only "Currently unavailable" on items HQ has 0 of, never the
  quantities (on the restock request page only for products not on the catalogue;
  catalogue colours use the live Office check, see "Store restock request").
- **A product with no record at HQ** counts as 0 (red), and the sync result lists
  up to 20 such SKUs in `not_at_hq_skus`. A product that has never been synced
  shows no colour and "—".
- **Refresh from Shopify** (admin, on Stock, Restocks, Restock Calculator and
  Delivery Orders) runs the same sync as the nightly job and shows "Shopify stock
  updated <time>". It must finish within Vercel's 60s limit.
- **Nightly:** `/api/cron/sync-shopify-inventory` (Vercel cron, 03:30 MYT) refreshes
  the same numbers. An hourly run does too (see "Hourly Shopify inventory sync").
- Migration: `supabase/migrations/20261108_products_hq_stock.sql` adds the two
  columns. It must be applied before the refresh or the restock screens work.
  The old `shopify_inventory_qty` columns are no longer written and are still
  there for now.

### SKU and photo sync (Shopify → XCMS)

- **SKU renames and photo changes** made in Shopify carry over to XCMS on
  **Refresh from Shopify** or in the nightly sync (same function,
  `lib/shopify/sync-inventory.ts`). Only `sku` and `image_url` change; name, price,
  barcode and `is_active` are never touched.
- The sync runs the SKU and photo step **before** the HQ stock step, so a renamed
  product gets its HQ quantity in the same run.
- **Linking:** a product is linked to its Shopify variant (`products.shopify_variant_id`)
  by SKU, only when exactly one variant has it, otherwise by name ("product title -
  variant title", only when exactly one matches).
- **Plain Series shared codes aren't linked by ID.** A code such as A9 that several
  variants share is listed under "Not linked" and stays on SKU matching.
- **History:** every SKU change is logged in `product_sku_changes` (source `refresh`
  or `nightly`). A rename that would clash with another product's SKU is not applied
  and is reported as a conflict.
- The result shows "SKUs updated: OLD → NEW, …", "Photos updated: N", conflicts and
  unlinked products. The nightly run logs the same lines.
- Migration: `supabase/migrations/20261109_shopify_variant_sku_sync.sql` must be
  applied before the next refresh.

### Which Shopify product a photo comes from (shared SKUs, collabs)

Several Shopify products reuse our regular SKUs (A/C/H/V/K numbers): "Plain Series - …",
"… (Offline)", colour bundles ("Cool Blues", "Playful Pinks", …) and collab products
("Xocks x Luwis — Socks", "We Want Jam x Xocks (Adults)" / "(Kids)"). Both photo syncs
(hourly / nightly / **Refresh from Shopify**, and the daily image sync /
**Products → Sync images**) pick the photo with one rule, `lib/shopify/catalogue-source.ts`
(pinned by `npx tsx scripts/test-catalogue-source.ts`):

1. A product whose title contains **Luwis**, **We Want Jam** or **WWJ** is never used.
2. ARCHIVED and DRAFT products are used only when no ACTIVE product has the SKU.
3. Order: title starting **Plain Series** (not a "Trial Bundle"), then title ending
   **(Offline)**, then any other active product.
4. The variant's own photo first, then the product's featured photo.

- **Names are never written by any sync** (Shopify variant titles carry the colour number,
  e.g. "28 Orange Ginger", which XCMS names leave out). Kids names stay
  "Plain Series - For Kids (4YO to 12 YO) - <colour>". No sync creates XCMS products.
- SKU links and the HQ stock step are unchanged by this rule.
- **Dry run (read-only):** `npx tsx scripts/dry-run-catalogue-sync.ts` lists every link,
  SKU and photo change the next runs would make, without writing anything.
- The old one-off scripts `scripts/backfill-shopify-images.mjs` and
  `backfill-images-from-mcp.mjs` used "last variant wins" and now refuse to run.

### Similar colours (suggestions)

For a Plain Series code (A/H/C/V/K + number) that HQ is short of, the warning
also shows up to two "Similar" colours. They are picked by closeness of colour
(CIEDE2000 on each yarn's hex colour, `lib/stock/yarn-colours.ts`), with the same
cut letter (Kids only for Kids, No Show only for No Show) and at least 3 pairs at HQ.
Ankle / Half / Crew suggestions come from the catalogue list only. Colours
with enough stock for the quantity come first. Colours already in the same restock
or DO are skipped. Anything that is not a Plain Series code gets no suggestion.

- **No Show (V):** the number is the yarn number (V27 = yarn 27 Classic Black); V46 and
  V55 show their shop names, Green Tiffany and Grey Clay.
- **Kids (K):** K numbers are not yarn numbers; `KIDS_COLOURS` maps K1–K10 to their yarn.
  K11 Soft Purple and K12 Pearl Grey have no yarn colour yet, so they get no suggestions
  and are never suggested. Add them to `KIDS_COLOURS` (with a yarn in `YARN_COLOURS`)
  when their colours are known.

- **Swap** (Restocks review and DO create/edit) changes that line's colour and
  keeps the quantity. Nothing swaps automatically. On Restocks the swap is saved
  when you press Approve.
- **A swap adds a colour the store may not have carried before.** Check that the
  store wants it before approving.
- **Restock Calculator** shows the suggestions for information only. Add the
  replacement on the request in the Restocks queue.
- **Store restock request** no longer uses these suggestions for catalogue colours:
  it has its own live Office check and tappable similar colours (next section).

## Store restock request: Office (HQ) check

Decision (Vaernand, 17 Dec 2026): a consignment store cannot request a colour that
is out of stock at Office (HQ); it is offered a colour that LOOKS similar instead.

- **Available** = 4 or more pairs at Office (HQ), the store catalogue's rule
  (`OFFICE_AVAILABLE_MIN_PAIRS` in `lib/catalogue/config.ts`; 3 is blocked, 4 allowed).
- **Page (`/store/restock-request`):** each open (and Retry) does ONE live,
  read-only Shopify read via `/api/restock/office-availability` (the Colour
  Catalogue's read). If it fails: "Couldn't load stock from Shopify, try again" +
  Retry, and nothing can be requested until it works. Colours not available are
  greyed with "Out of stock at Office" and cannot be selected (no quantity box).
  Products not on the catalogue (e.g. bundle SKUs like A26X10) behave as before
  (the old "Currently unavailable" note from the nightly sync still shows for them).
- **Similar colours:** under an out colour, "Similar colours in stock:" with up to 3
  tappable tiles (Shopify photo or grey tile, code, the "Flush" tag for flush colours).
  Same cut only (Ankle→Ankle, Half→Half, Crew→Crew, No Show→No Show, Kids→Kids),
  available colours only, by CIEDE2000 between the yarn hex colours
  (`lib/stock/yarn-colours.ts`, Kids through `KIDS_COLOURS`), closest first, never
  by name. Regular colours first, then flush. If none is within Delta E 25
  (`SIMILAR_MAX_DELTA_E`), the 3 closest still show, labelled "Closest available".
  A colour with no hex (K11, K12) gets no suggestions. Only colours that exist as
  products in XCMS are offered. Rules: `lib/catalogue/restock-check.ts`.
- **Tap a tile** = that colour is added to the request instead, with the same
  quantity (added to it if it was already selected); it shows "New colour for your
  store" if the store did not carry it. The out colour stays unselected.
- **Server check:** `/api/restock/request` re-reads Office (HQ) for store logins and
  refuses out colours with "<code> is out of stock at Office. Pick a similar colour."
  (409, the page then greys them). If the Shopify read fails: "Couldn't check Office
  stock, try again" (503), never let through unchecked. Admin/ops requests through
  the same route (Restock Calculator "Create restock request") are not checked.
- **No quantities** reach a store: the API answers carry yes/no, codes, names and
  photos only.
- **Admin side unchanged:** approve, dispatch and receive work as before; requests
  sent before this change keep working.
- **Tests:** `npx tsx scripts/test-restock-office-check.ts` (pure) and
  `node scripts/e2e/restock-office/run.mjs [outDir]` (built app + mocked Shopify,
  test stores AGK-001 / STR-009 only; submits 2 requests noted "E2E TEST
  (automated) - safe to reject").

## Colour Catalogue (live, read-only Office HQ)

Replaces the PDF that was made 3×/day outside XCMS. Admin + ops: Consignment →
**Colour Catalogue** (`/admin/catalogue`, with quantities, "Preview store view"
toggle). Stores: dashboard → Colour Catalogue (`/store/catalogue`, codes only).
There is no photo upload: photos come only from Shopify (see Photos below).

- **Live every time, read-only.** Each page open, Retry and PDF download runs a
  fresh Shopify Admin GraphQL *query* (`lib/catalogue/read-office-stock.ts`,
  through `shopifyGraphQL` in `lib/shopify/gang-perk.ts`, server only, `no-store`,
  20 s timeout). A guard refuses anything that is not a `query`. No cache, no use
  of the hourly sync tables. It never writes to Shopify, `location_stock` or
  `stock_transfers`, and never reserves or moves stock. Flexship is not read.
  If Shopify fails: "Couldn't load stock from Shopify, try again" + Retry; old
  numbers are cleared first, never shown.
- **Products (exact titles):** "Ankle (Offline)", "Half (Offline)",
  "Crew (Offline)", "Kids (Offline)", and the ONLINE "Plain Series - No Show
  Socks" (not its "(Offline)" twin). Office (HQ) = `gid://shopify/Location/97815986484`.
  Missing level or negative = 0. Collab SKUs (Luwis, We Want Jam) skipped.
- **Kept vs flush:** kept colour numbers live in `lib/catalogue/config.ts`
  (`KEPT_COLOUR_NUMBERS`); every other number is flush (discontinued). Ankle,
  Half, Crew split into Regular / Flush colours; No Show only shows a flush
  block if a non-kept number has stock; Kids is one block.
- **Who sees what:** store view = codes only, 4+ pairs only (`OFFICE_AVAILABLE_MIN_PAIRS`
  in `lib/catalogue/config.ts`, also used by the store restock request check).
  Admin view = 1+ pairs plus kept colours at 0 ("out of stock"), 3 or fewer in red,
  per-section summary. A store login always gets the store view from the
  server (asking for `?view=admin` still returns no quantities).
- **PDF:** "Download PDF" does its own fresh read. Names are
  "Xocks Colour Catalog (with qty) - <D Mon YYYY> <h:mma>.pdf" and
  "Xocks Colour Catalog - …" in MYT. Browsers replace the ":" with "_" when
  saving (they do not allow ":" in file names); the server sends the exact name.
- **Photos (Shopify only, since 17 Dec 2026):** each colour shows its Shopify
  variant photo (the variant's media, first image), read in the same live query.
  No photo → plain grey tile with the colour name. To change a photo, change the
  variant's image in Shopify. The screen asks Shopify for a 600 px copy; the PDF
  asks for a 400 px copy and re-compresses it to a small JPEG with `sharp`
  (`lib/catalogue/pdf-images.ts`), 12 images at a time, 6 s per image, so the
  PDFs stay small (about 1.9 MB admin, 1.5 MB store) and quick (about 1–2 s for
  the images) — well inside Vercel's 60 s and 4.5 MB limits.
- **No longer used (left in the database on purpose, not dropped):** the
  `catalogue_photos` and `catalogue_photo_log` tables and the private
  `catalogue-photos` bucket from migration `20261223_catalogue_photos.sql`
  (applied 17 Dec 2026). The Catalogue photos page, menu item and upload API
  were removed on 17 Dec 2026, and no code reads or writes them. Drop them
  only with the operator's explicit OK, through a new migration.
- **Tests:** `npx tsx scripts/test-colour-catalogue.ts [outDir]` (pure, sample
  PDFs) and `npx tsx scripts/check-colour-catalogue-live.ts [outDir]` (live,
  read-only).

## Stock list reader (paste or photo)

Turns a store's restock list into SKUs and pairs. It appears as **Paste list / photo**
next to the SKU search on the **Create DO** and **Edit DO** modals, and in the
**Add Store** initial stock step. It only fills the Items list. Nothing saves until
you press **Create DO**, **Save** or the store's save, as before.

- **Event page (Add / Remove stock):** the same reader replaces the old "SKU, Quantity"
  bulk box. What it reads goes to a **Preview** first (edit pairs, skip lines; lines with
  no quantity must get pairs or be skipped), then **Add N SKUs to list** fills the add or
  remove list. It matches only products that can go to events: the Special Patches Series
  is left out (`isExcludedFromPos` in `lib/pos/catalog.ts`; the AI route takes
  `scope: 'event'`). For **Remove**, each line is capped at what is left in the event less
  what is already on the list, and the preview says so. Ledger reasons, Office and Shopify
  are unchanged. The close modal's "Bulk fill Returned" still takes "SKU, Quantity" only.
- **"SKU, Quantity" lines** (spreadsheet / CSV, comma or semicolon; tab already worked)
  read as that SKU and that many pairs: "A27, 6" = A27 x6. A header row ("SKU, Quantity")
  is skipped. A cut list ("Ankle 06, 15") still means A6 and A15. **Upload CSV / TXT**
  (event page only) loads a file into the box.

- **Read list** (no AI): pure parser in `lib/stock-list/parse.ts`. Test with
  `npx tsx scripts/test-stock-list-parse.ts`. Change a rule there and in the test together.
- **Read with AI** (text, plus any photos) and **Read photo** (photos only): `POST
  /api/stock-list/ai-read`, admins only (super_admin, ops_manager). Same Anthropic key
  (`ANTHROPIC_API_KEY`) and model as the AI chat. The rules are in the system prompt in
  `app/api/stock-list/ai-read/route.ts`.
- Photos: JPG or PNG, up to 4. The browser resizes each to about 1600px JPEG (about
  1.2 MB at most) so the request stays under Vercel's 4.5 MB body limit. Photos are never
  stored or logged.
- The AI reply is checked against **active** products. A SKU that is not active, or has no
  clear quantity, goes to "Could not read".
- **Replace current items** (on by default): the read becomes the list. Off: the read is
  added to the existing items and repeated SKUs are summed.
- A SKU with no quantity is added with its pairs box empty and highlighted, and is listed in
  the note. **Create DO**, **Edit DO** and **Add Store** refuse to save until every line has
  pairs above 0, so no zero-pair line reaches a DO or a store's first stock.
- **No Show (V codes, Plain Series - No Show Socks)** are sold to consignment and read like
  Ankle, Half and Crew: "V26 x5" is V26, 5 pairs. "No Show" (or "noshow", "no-show",
  "invisible") works as a cut word, and a colour written with "No Show" matches the V product
  ("No show black 6" = V27 Classic Black, 6 pairs).
- **Kids (K codes, Plain Series - For Kids)** read the same way: "K5 x2", "Kids 1, 5, 9 x3"
  (K1, K5, K9, 3 pairs each), "Kids" / "Kid" as a cut word. A word SKU that only starts with K
  (KHAKIDURIANC31) is not a Kids code.
- **Colours:** a coded product also matches by the colour at the end of its name
  ("Plain Series - Crew - Classic Black" → "classic black"). With a cut word, part of a colour
  is enough when only one colour in that cut fits ("No show black" → V27); "Ankle black" fits
  A18 Grey Black and A27 Classic Black, so it is reported, not guessed.
- **Cuts:** a line with only Ankle, Half, Crew, No Show or Kids sets the cut for the lines below.
  A colour in more than one cut is never guessed: it is reported with the possible SKUs.
- The note always says "Check the quantities before saving." Re-read the Items list before saving.

## Test accounts (`stores.is_test`)

Stores used for staff training and system testing are flagged with the
"Test account" toggle on the store edit page (badge `TEST` on the Stores list
and store page). Current test stores: AGK-001 (Wayne Store) and STR-009
(Vaernand store); the flag is set in `supabase/migrations/20261030_store_is_test.sql`.

- A test store works normally in the store app (staff picker, sales,
  inventory) and still shows in the Stores list.
- It is left out of: the admin dashboard (KPIs, charts, Top/Bottom 10, Live
  Activity, Not keying in sales), Monthly Sales (every tab, Sales by staff,
  Monthly Average, CSV exports), the daily low-stock email, the Restock
  Calculator and predictions (including the bot `restock-calc` endpoint), the
  consignment figures on `/admin/performance`, every `/api/bot/*` store report
  (the single-store `store-performance` endpoint returns 404 for a test store),
  and the admin CSV export (`/api/admin/export`: sales, commissions, stores), and
  the Follow-ups checklist (`/admin/followups`).
- Commission invoices are **not** excluded: test stores get the monthly
  invoice like any other store, so they can be tested end to end.
- The rule lives in one place: `lib/stores/test-accounts.ts`
  (`loadTestStoreIds` + `isTestStore`). Every report filters with it; do not
  add a second rule.

## Test events (`events.is_test`)

A test event is a practice event. It works normally (till, part-timer sign-in,
its own stock location, targets, its sales list, part-timer table, MVP) but
never counts anywhere else. Same idea as test stores.

- **Flag:** `events.is_test`, set by `supabase/migrations/20261219_events_is_test.sql`.
  That migration sets it for **"Office"** (`b097bd50-7c6f-4246-88e5-0bdaac50f1ff`) and
  **"cm"** (`a8598a6c-25fa-49c4-a804-acf3405fd36a`). **Not applied yet**: the operator
  applies it. Both ids were checked read-only before the migration was written.
  **Apply it before deploying this code**: the till, the POS session and the event
  pages now select `events.is_test`, so they fail until the column exists.
- **Where you set it:** Create Event has a **Test event** checkbox (off by default).
  The event page has a **Test event** switch (admins; a confirm both ways). Switching a
  real event that already has sales to test needs a typed reason (at least 3 letters).
  Every switch is logged in `event_test_changes` (append-only).
- **Events list:** a red **TEST** badge, and **Hide test events** (on by default).
- **One rule:** `lib/events/test-events.ts` (`loadTestEventIds`, `isTestEvent`,
  `withoutTestRows`, `testStockMoveError`). The old name list (`TEST_EVENT_NAMES`) is gone.
- **Left out** of: the event history snapshot (close and the daily run), the history
  pages (the row is not shown), Similar past events and the crew check (the card says
  "not compared with past events"), layout auto-colour ranking, the Performance
  dashboard's events block and its targets, and the admin Stock page totals and
  transfer history.
- **Never Shopify.** A test event stores no Shopify location, and the Shopify sold
  read (`/api/events/[id]/shopify-sold`) refuses it. Nothing is written to Shopify.
- **Stock.** Adding stock to a test event moves it **from nowhere into the event's own
  location** only. Removing moves it to nowhere. Anything else is refused
  (`testStockMoveError`). Office and every real location are never named.
  A test event's location is not offered as a transfer source or destination.
- **Till:** a red strip, "Test event · sales don't count", on the part-timer till.
- **Reset test data** (event page, **super admin only**, confirm dialog): calls
  `event_reset_test_data(p_event_id)`. It refuses any event whose `is_test` is false. It
  deletes that event's sales, sale items, sale audit rows, part-timer sign-ins, write-offs,
  pack-checklist entries and loss confirms, and the ledger rows and stock lines of **its own
  location only**. Office, other events and real locations are not touched. The reset is
  logged in `event_test_changes`. Write-offs are included beyond the first list, so the
  event's stock and its write-offs stay in step.
- **Checks:** `npx tsx scripts/test-test-events.ts` (helper, switch reason, stock guard,
  exclusion filter, Shopify rule, snapshot skip). The reset rules are in
  `supabase/tests/event_test_reset_scenario.sql`: run it on a **scratch** Postgres after the
  migration (stub tables, rolls back). It has not been run yet.

## Resend a store owner's login

For a store owner who has forgotten their password or needs the welcome
message again. Admins only (super admin or ops manager).

1. Open **Stores → the store → Overview**. The **Store login** box shows the
   login email (the account's email, which can differ from the store's Email).
2. Pick who you are under **Working as** (the same name as Follow-ups and
   Onboarding). The reset button stays off until you do.
3. Press **Reset password & resend login** and confirm. The owner's current
   password stops working straight away.
4. The new temporary password and the welcome message appear **once**. Press
   **Copy**, or **Send on WhatsApp** (to the store's PIC phone), before you
   leave the tab. Leaving the tab or pressing **Done** clears it from the screen.
5. The password is not stored, logged or emailed. If it is lost, reset again.
6. Every reset is written to **store history** (who did it, and when). The
   last few entries show under the Store login box.
   - If the box shows a red "NOT recorded in store history" warning, the password
     was still reset. Write the reset down by hand and tell whoever runs the
     database.

- API: `GET /api/stores/[storeId]/reset-login` returns the login email and recent
  history (never a password). `POST` takes `{ by_member_id }` and returns the
  password once.
- Table: `store_history` (append-only, admins can read, service role writes).
  Migration `supabase/migrations/20261111_store_history.sql` must be applied
  before resets can be recorded.
- Code: `lib/stores/temp-password.ts` (also used by Add Store),
  `lib/stores/welcome-message.ts` (the same message as Add Store),
  `components/admin/StoreLoginCard.tsx`.

## Hourly Shopify inventory sync (Supabase pg_cron)

- **What:** every hour on the hour (`0 * * * *`, UTC) the database calls
  `/api/cron/sync-shopify-inventory`, the same sync as the Refresh button and the
  03:30 MYT Vercel cron. It keeps the Office (HQ) stock, SKUs and photos fresh
  during the day. Why it runs from the database: GitHub Actions schedules run
  hours late, and Vercel Hobby only allows daily crons.
- **Pieces:** pg_cron job `xcms-shopify-sync-hourly` runs
  `select run_hourly_shopify_sync()`. That function inserts a single-use row in
  `cron_tokens` (job `shopify-inventory`) and POSTs the token in an
  `x-cron-token` header with pg_net. The route accepts a token once, within 10
  minutes, then deletes it. Migration: `supabase/migrations/20261116_shopify_hourly_sync_cron.sql`.
  It must be applied before the job does anything.
- **Secrets:** none for this job. Nothing is stored in the database or pg_cron.
  The token is a throwaway that expires in 10 minutes and is deleted on use.
  Shopify and service keys stay in the Vercel environment variables.
- **Check it:** run in the Supabase SQL editor.

  ```sql
  -- Did pg_cron fire it? Status, timing and any error for each run.
  select runid, status, return_message, start_time, end_time
  from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'xcms-shopify-sync-hourly')
  order by start_time desc
  limit 10;

  -- Did the HTTP call succeed? status_code 200 means the sync ran.
  select id, status_code, timed_out, error_msg, created
  from net._http_response
  order by created desc
  limit 10;
  ```

  `cron.job_run_details` only shows that the function ran. The HTTP status is in
  `net._http_response`, which keeps responses for a short time only. For the
  summary lines, check the Vercel function logs for `[cron sync-shopify-inventory]`.
- **Pause:** `select cron.unschedule('xcms-shopify-sync-hourly');`
  This stops only the hourly job. The 03:30 MYT Vercel cron and the Refresh button
  keep working. To resume, re-run the `cron.schedule(...)` line in the migration.
- **History:** hourly runs are recorded as source `hourly` in
  `product_sku_changes`. The 03:30 MYT Vercel run is `nightly` and the Refresh
  button is `refresh`. The source column allows all three values. The migration
  changes the CHECK constraint to allow `hourly`.

## Order tracker (Shopify web, TikTok Shop and Shopee orders → Flexship → courier → customer)

Step 1 of the customer service work. It tracks every **paid** Shopify order with
`sourceName = 'web'`, from checkout to delivery, and alerts the **team** when an
order is late or stuck. Nothing goes to customers or to Flexship yet. Customer
emails and WhatsApp to Flexship are later steps.

- **Read-only, always.** It only reads Shopify (Admin GraphQL `orders`) and the
  Flexship portal. It never creates, changes or cancels anything in either, and
  never touches Office (HQ) stock. In Flexship it only signs in (the one POST),
  reads pages with GET and signs out. It reads at most a few requests a second and
  only orders that are not finished.
- **Which orders:** paid web orders only. Unpaid, refunded, cancelled and
  non-web (POS, drafts) orders are skipped. The first run backfills the last 30
  days. After that each run reads orders updated since the last cursor
  (`settings.order_tracker_shopify_cursor`). Shopify test orders are tracked but
  never open cases or count in the numbers.
- **Screens** (super_admin + ops_manager, phone-first). Simplified 24 Dec 2026
  for the CS / office team (layout only; no migration). Labels say "problem"
  and "status"; the code, API and tables keep "case" and "stage".
  - `/admin/orders`:
    - Header: **Orders**, a grey "Updated <time>" (last sync), one **Refresh**,
      a **Stats** link (dialog with the last-14-day numbers: shipped on time,
      order → label, delivered on time, order → delivered, open problems) and a
      **⚙** menu: **Targets**, **Test Flexship connection** (super_admin only),
      the last Flexship read, and "Flexship not connected…" when the env vars
      are missing (no grey banner any more).
    - One red line only when the last Flexship read failed: "Flexship couldn't
      be read at <time> — showing the last good data". The reason is in the
      line's tooltip and in the ⚙ menu.
    - Three tap-to-filter boxes (tap again to clear): **Needs action** (orders
      with an open problem), **On the way** (paid, not delivered or cancelled,
      no open problem: API `show=active`), **Delivered** (delivered / check-in
      due / done, delivered in the last 14 days, or paid in the More filters
      dates when set). The counts follow region and paid from/to.
    - **Needs action**: one row per order (several problems → "+N more
      problems"): order no, customer, the problem in one plain line (the case
      summary before " · Stuck at: …") and a grey who-to-chase tag from the
      summary's "Chase:" (Flexship / Courier / Us = Office). "Seen" when every
      problem on it is acknowledged; late / overdue promised update in red;
      the stuck-on-stock line on top. Tap a row → the order page. Problems are
      marked handled / seen there, not on this list. **Message Flexship (N
      orders)** at the top opens the Flexship chase (latest messages with Copy /
      Open in WhatsApp, and the orders waiting on Flexship by stuck point) when
      a chase message is ready; otherwise a small "Waiting on Flexship (N)".
    - **All orders**: one search box (order no, customer name, phone or email),
      status chips **All · Not shipped · On the way · Delivered · Needs
      action** (API `show=not_shipped|on_the_way|delivered|needs_action`;
      chip On the way = picked up / in transit / out for delivery), and **More
      filters** (closed by default): region, paid from/to, late only. Columns:
      Order · Customer · Status · Last update (the latest event time); cards
      with the same on a phone; 50 a page.
  - `/admin/orders/<order no>`:
    - Top card: order no, status pill, the team line, and a progress line
      Paid → Packed → Shipped → Delivered, from the pure `orderProgress()` in
      `lib/orders/progress.ts` (since 24 Dec 2026, #28121). Each done step is
      ticked with its time: Packed = label made (Flexship label / Delivery
      Order time); Shipped = ONLY when the courier has the parcel (first
      courier pickup / scan, or Flexship Stock Out / Delivered; a label or a
      Shopify fulfillment alone is not shipped; sent by hand with no tracking =
      the Shopify fulfilled time); Delivered = delivered. A later step done
      ticks the earlier ones. The current step is yellow, red with
      "due <time>" when past due. That time is the earliest late-list item
      for that step (`LateItem.step`: Label → Packed with no label; Label
      (fulfilled in Shopify, not shipped) and J&T pickup → Shipped; Next J&T
      scan and Delivery → Delivered), the same due times as the open problems
      ("No label yet", "Fulfilled in Shopify but not shipped; label was due …",
      "Label made, no J&T pickup"). Done and cancelled orders have no current step. "Sent by hand
      (Office)" / "Placed by hand in Flexship" stay as a small tag.
    - Key facts: Customer, Contact (phone `tel:`, email `mailto:`), Tracking no
      (tap → J&T tracking; GDEX shows the number only) and courier, Expected
      delivery. Small grey links: Shopify order · Flexship parcel.
    - **Message customer** and **Message Flexship** buttons; each opens its card
      (see "Message customer" below) only when tapped, one at a time. Message
      Flexship shows only while the order is stuck at Flexship; neither shows
      on a cancelled order.
    - Each open problem: its plain line, **Mark as handled** (= resolve, needs
      a note) and a smaller **Seen** (= acknowledge).
    - **Details** (closed by default): what the customer would be told, the
      late list, paid time, ship to, Flexship status, expected ship, address
      change, checked-in time, the timeline, and open / closed problems with
      their history and **Add note**.
    - The "Check-in done" button is gone from the page; the API
      (`POST /api/admin/orders/<no>/check-in`) is kept.
- **Tables** (migration `supabase/migrations/20261218_order_tracker.sql`):
  - `order_tracking`: one row per order, holding its stage, due time, region,
    Flexship and J&T facts, and the customer contact.
  - `order_tracking_events`: the timeline, unique on
    `(order_tracking_id, source, kind, at)` so re-runs never duplicate.
  - `cases`: numbered `C-0001` via `lib/sequence-code.ts`.
    - Types: `refused_by_flexship`, `insufficient_stock`, `fulfilled_not_shipped`,
      `not_shipped`, `not_picked_up`, `stuck`, `problem_scan`, `late_delivery`,
      `escalation`.
    - Status: `open`, `acknowledged`, `resolved` or `auto_resolved`.
    - Source: `tracker` or `customer`.
    - Fields kept for the CS AI: `promised_update_at`, `customer_words`,
      `ai_tried`, `compensation`.
    - A unique index allows only one open case per order per type.
  - `case_events`: `opened`, `note`, `status_change`, `alert_sent`,
    `auto_resolved`.
  - `order_tracker_runs`: one row per sync, refresh, Flexship test or email,
    with a summary and any error (secrets redacted).
  - `order_tracker_settings_log`: who changed which target, and from what to what.
- **Privacy:** these tables hold customer names, phones, emails and addresses.
  RLS is on with no policies, and `REVOKE ALL FROM PUBLIC, anon, authenticated`
  then `GRANT … TO service_role`. Only the server reads them, behind the
  admin/ops checks.
- **Stages:** `placed_paid → in_flexship → label → picked_up → in_transit →
  out_for_delivery → delivered → check_in_due → done`, plus `refused` and
  `cancelled`. The rules are in `lib/orders/stages.ts` (pure, no clock).
- **Check-ins are OFF by default** (since 18 Dec 2026, `order_checkin_enabled` =
  `false`). The tracker follows the parcel (Shopify → Flexship → courier →
  delivered); customer check-ins belong to the later CS build. Off: a delivered
  order is `done`, with no check-in stage, case or line ("Delivered on <date>.").
  The check-in targets sit behind the "Check-in (for the CS build, off)" toggle in
  Targets. On: exactly the behaviour below. All check-in code and tests are kept
  (the tests run with the switch on).
- **Check-in only for recent deliveries** (since 18 Dec 2026, when check-ins are on). An order delivered
  more than `order_checkin_window_days` (7) ago and never checked in goes straight
  to `done`: no check-in, no case, no alert, and any open case on it auto-resolves.
  An old delivery read for the first time (e.g. delivered 17–27 Nov, first read in
  Dec) never shows as `check_in_due`. The team line says "Delivered on <date>. No
  check-in (delivered more than 7 days ago)." An order still waiting for its
  check-in when the window ends also moves to `done` the same way.
- **Targets** live in `settings` and can be edited (and are logged) in the
  Targets panel:

  | Key | Default | Meaning |
  |---|---|---|
  | `order_label_hours` | 24 | Label within 24 h of payment. Sundays are skipped; Saturday counts. |
  | `order_pickup_hours` | 24 | J&T pickup within 24 h of the label. |
  | `order_scan_gap_hours` | 48 | A new scan at least every 48 h in transit. |
  | `order_delivery_days_peninsula` | 4 | Delivered within 4 days of payment (Peninsula). |
  | `order_delivery_days_east` | 10 | Delivered within 10 days (Sabah, Sarawak, Labuan). |
  | `order_checkin_days` | 3 | Check-in due 3 days after delivery. |
  | `order_checkin_window_days` | 7 | A check-in is only due for an order delivered within the last 7 days (1–30). No settings row is needed: the default applies. |
  | `dispatch_batches` | `14:00,18:00` | J&T collection times (MYT), never on Sunday. |
  | `order_tracker_emails` | (empty) | Who gets the daily digest and weekly report. |
  | `order_checkin_enabled` | `false` | Customer check-ins (for the CS build). Toggle in Targets. |
  | `order_chase_whatsapp` | `+60 11-3255 9998` | Flexship's WhatsApp number for chases. Editable in Targets. |

  Not on the Targets panel (settings table only, see "Flexship chase" below):
  `order_chase_enabled` (`true`), `order_chase_send` (`false`, test mode),
  `order_chase_hours` (`09:00-19:00`), `order_chase_after_hours` (`24`).

- **Cases.**
  - Cases open and auto-resolve on their own when the problem clears.
  - No case opens until Flexship has been read once, so nothing looks late
    while Flexship is not connected.
  - `not_picked_up`, `stuck` and `late_delivery` also wait until the order's
    courier page has been read at least once (a scan was read, or the marker
    event "Courier page read (no scans yet)", source courier). On 18 Dec 2026
    the first live run opened 51 cases on November orders whose courier pages
    had not been read yet.
  - **Every open case says where it is stuck and who to chase**, at the end of
    its summary (no new columns): "· Stuck at: <stuck_at> since <date, time>
    (stuck 1 d 6 h) · Chase: Flexship | Courier | Office". stuck_at is one of
    `Shopify → Flexship`, `Flexship (not packed)`, `Flexship (packed, not
    handed to courier)`, `Courier (not picked up)`, `Courier (in transit, no
    scan)`, `Courier (problem scan)`, `Office (sent by hand)`, plus
    `Flexship → Shopify (tracking not updated)` for the case below. Open cases'
    summaries are refreshed every run (`caseStuckAt` in `lib/orders/stages.ts`).
  - `tracking_not_in_shopify`: Flexship has a tracking number (or says Complete
    Distribution / Stock Out / Delivered) but Shopify has no fulfillment 6 h
    after the label (after payment when there is no label time). Flexship's
    Shopify update failed and the customer got no shipping email. Chase
    Flexship. Seen 17 Dec 2026: #28029, #28031. Instant alert.
  - `flexship_link_down` (one case for the whole shop, on the oldest missing
    order): recent paid web orders are not in Flexship AND no Shopify order has
    newly appeared in Flexship (its 'imported' event time) for 3 working hours.
    "Missing" (`linkMissing` in `lib/orders/sync.ts`, since 21 Dec 2026) counts
    only orders paid in the **last 48 h**, more than 3 working hours ago, not
    sent/placed by hand, and with no own `not_shipped` / `refused_by_flexship`
    case older than 48 h (an older order is that order's own case). Down needs
    **at least 2** missing orders, **or 1** missing for **6 h or more of
    dispatch hours** (Mon–Sat 09:00–19:00 MYT, `dispatchHoursBetween` in
    `lib/orders/time.ts`). One team alert "Flexship has stopped pulling Shopify
    orders since <time>; N orders missing: #…", again at most every 6 h while it
    lasts, and a "recovered" alert when it closes. Recomputed on every run with
    a clean Flexship read: an open case auto-resolves as soon as the rule no
    longer holds. Seen 17 Dec 2026 from ~13:15; false alarm C-0052 (18 Dec,
    still open at 19:17 on old November orders although the link worked again
    from ~15:25) led to the 48 h / 2-order rule.
  - `refused_by_flexship` with reason "Product not found…": the summary adds the
    order's Shopify SKUs and "SKU not in Flexship — place by hand or fix the
    SKU" (e.g. "· Shopify SKUs: PKOLO MEE ×1 · SKU not in Flexship — …"), and
    the Flexship chase line names them ("Shopify SKUs PKOLO MEE ×1 (not found in
    Flexship)"). Patch SKUs are stocked at Flexship under other codes (Shopify
    "PKOLO MEE" vs Flexship "KOLOMEE"). The Shopify SKUs are read with the
    order's line items and kept on its Shopify 'placed' event `raw_label`
    ("Shopify SKUs: …", no extra column); refused orders tracked before that are
    read by id from Shopify, up to 20 a run (`backfillRefusedSkus`; since 21 Dec
    2026 also every other paid web order not in Flexship, so the Message
    Flexship SKU line has them).
  - **Error log, per order** (21 Dec 2026, #28083 / Shopify id 7092302577972,
    refused 19 Dec for 7 patch SKUs with spaces (PCLAYPOT CHICKEN RICE … PKAM
    HEONG CRAB), but shown as placed_paid with
    link-down case C-0069). The whole error log's first pages are full of POS
    sales ("Location ID not match orders"), so older refusals were never seen.
    Now, when an order's Delivery Order search finds nothing, the same read
    (inside the due queue, oldest first; same pick of up to 90 orders a run, 400 ms
    between request starts and the run time budget) opens the
    error log filtered to that order: `filter_marketplace_order_id=<Shopify
    numeric order id>` (`errorLogSearchPath` / `shopifyNumericId` in
    `lib/flexship/config.ts`). Every entry is read (`parseOrderErrorLog` /
    `errorLogVerdict` in `lib/flexship/parse.ts`).
    - **Real layout** (checked 21 Dec 2026 on #28083, 7 entries; PR #125 had
      guessed a "Comments" column and so read every order as no rows; fixed
      the same day). Header: Error Log ID | Marketplace Order ID | Information |
      Status | Action. Each entry is TWO `<tr>`: row 1 has 5 cells (checkbox +
      log id; shopify icon, SHOPIFY and the order id in a `label-danger` span;
      Information: "AGENT" Xocks Shopify, then `<b><small>Affected by
      SKU</small></b>` and the SKU in a `label-primary` span, spaces kept, absent
      on POS entries; Status: an icon and "Date Added" with
      `<span>2026-12-19 14:17:19</span>` (MYT); buttons); row 2 is ONE
      `<td colspan="5">` "Comments : <text>". The parser pairs each entry with
      the Comments row after it (no Comments row = not read) and drops an entry
      whose order id is another order's.
    - Status icon: `fa-times` (red) = Fail; `fa-check` (green) = Success, which
      does not count; no icon = counted.
    - "Product not found…" rows → `flexship_refused_reason` "Product not found:
      <SKU, SKU, …>" (stage `refused`, a Flexship 'refused' event at the
      earliest row's date) → `refused_by_flexship` case naming the SKUs. Any
      other Fail comment becomes the reason as written. An order already
      refused is not looked up again.
    - **POS rows ("Location ID not match orders") are ignored everywhere**: never
      a reason or a case (counted only as `summary.flexship.posIgnored`).
    - Link-down: refused orders are not "missing". If the open
      `flexship_link_down` case sits on an order that turns out refused, it
      auto-resolves with the note "Was refused by Flexship, not a link problem"
      (`summary.link.refusedNotLink`); if the link is still down a new case
      opens on the next oldest missing order. An order whose log has only POS
      rows is still missing.
    - A page with no table with an "Information" header but "error log" text =
      no rows, counted as `summary.flexship.errorLogNoTable` (if that count is
      not 0, the layout changed again). The empty filtered page was not seen
      live (assumed: the same header with "No results!"). Lookups are counted
      as `summary.flexship.errorLogReads`.
  - Insufficient Stock by SKU: the Seller SKU lines of the Delivery Order row go
    into the `insufficient_stock` summary ("KB-8B ×1") and Orders shows "Stuck on
    stock: KB-5B 4 orders, KB-8B 4, …" with the oldest order date per SKU. They
    are kept on the 'insufficient_stock' event's `raw_label`; the Delivery Order
    ID is kept on the 'imported' event (`lib/orders/facts.ts`). Live layout
    (checked 21 Dec 2026 on #28119): each order is TWO `<tr>` in the results
    tbody. Row 1 holds the columns (status inside `<span class="order_status
    order_status_N">`); row 2 is ONE `<td colspan="8">` with "Reference No:
    #28119", "Marketplace Order ID", "Marketplace Status", "MYR …", then
    `<span class="label label-default">Seller SKU -</span>` and one
    `<span class="label label-*">` per line ("KB-8B (1)", "H10 (2)").
    `parseOrderList` attaches row 2 to the row above; the Reference No must
    match the searched order (another order's row is dropped). SKU codes are
    letters/digits/dashes, any case, kept as Flexship writes them (KB-8B, C26,
    CBlack3P, GX). `skusFromDetailHtml` reads each span, falling back to
    `skusFromText` (everything after "Seller SKU -"; older "Seller SKU: X x 1"
    forms still read). No Seller SKU line = no SKUs (never a guess); an older
    stock case with no SKUs is filled in on the order's next Flexship read.
  - A case a person resolved is not reopened while the same problem lasts. A
    new problem scan is the exception.
- **Alerts and reports** (`lib/notify/`): every send writes an `alert_sent`
  case event.
  - Instant in-app alert (notification type `order_case`, to super_admin and
    ops_manager) for `refused_by_flexship`, `insufficient_stock`,
    `fulfilled_not_shipped`, `problem_scan` and `tracking_not_in_shopify`
    (and the link-down alerts above).
  - The daily digest starts with "Flexship not resolving" (chased, followed up
    and still stuck 24 h after the first chase), with each order's chase
    history.
  - Daily digest at 09:00 MYT, and the weekly report on Monday at 09:00 MYT,
    emailed to `order_tracker_emails`. If that setting is empty the run is
    logged as failed with "no recipients".
- **Flexship chase** (`lib/orders/chase.ts`; runs inside the 30-min sync, no
  cron of its own; per Wayne 14 Dec 2026: the system messages Flexship itself,
  no middle person).
  - **Who:** orders with an open case whose chase is Flexship (not in Flexship /
    link down, refused, not packed, Insufficient Stock, packed but not handed
    over, tracking not in Shopify), placed more than `order_chase_after_hours`
    (24) ago. Sent by hand (Office) orders are never chased with Flexship, and
    neither is any order Shopify shows as fulfilled, unless the case is
    tracking-based (`fulfilled_not_shipped` with a Flexship Delivery Order)
    (`chaseable` in `lib/orders/chase.ts`; 18 Dec 2026).
  - **Superseded:** an unsent message (draft or failed, last 14 days) that lists
    an order since found fulfilled in Shopify with no Delivery Order is marked
    superseded at the next sync: every part of it gets an `error` starting
    "Superseded:" (its `status` stays, as the table allows only
    draft/sent/failed; no migration). Its history no longer counts, so the
    other orders in it go into the next message (in working hours). The view
    shows it as "superseded (do not send)" with no Copy / Open in WhatsApp. The
    first live chase draft (18 Dec 18:17 MYT, #26476, #26551, #26580, #26966,
    #27157) was superseded this way.
  - **When:** each order as soon as it is due, checked every sync, in working
    hours only (Mon–Sat, `order_chase_hours` 09:00–19:00 MYT). Every order due
    in the same sync goes into ONE message. Orders due outside working hours
    wait and go together in the first sync of the next working day.
  - **Message (Aisyah's group format, 21 Dec 2026):** the words live in
    `lib/orders/flexship-message.ts` (pure; the order page uses it too). It opens
    with the 3 tags `FLEXSHIP_TAGS` ("@Roy (Fulfilment Centre) @~R'z
    @~ateneykin98"; plain text, WhatsApp won't make them real tags) + "hi, " +
    the first group's ask. Orders grouped by stuck_at, oldest first, one ask per
    group (each later group's ask on its own line):
    - Shopify → Flexship: "these orders didn't come into Flexship, can help
      create them today?"
    - Not packed: "these are still not packed, can check and arrange to ship
      today?"
    - Insufficient Stock (not packed with `flexship_stock_issue` or status
      Insufficient Stock; its own group right after "not packed"; same stuck_at
      for the history): "these show insufficient stock, can check the stock and
      arrange to ship today?"
    - Packed, not handed over: "these are packed but not picked up yet, can
      make sure they go out in the next pickup?"
    - Tracking not updated: "these are shipped but Shopify still shows no
      tracking, can re-push the tracking?"

    One block per order, a blank line between blocks:
    `*#28119* (Shopify)` / `What's needed: ship today` / `SKU: KB-8B ×1, C26 ×2`
    (Flexship's Seller SKUs if read, else every Shopify line item "SKU ×qty",
    with " (not found in Flexship)" after each SKU a "Product not found: …"
    refusal names; no line only if neither is known; `skuLine` in
    `lib/orders/flexship-message.ts`, 21 Dec 2026) /
    `DO: <id> · Tracking: <no, if any> · Status: <Flexship status> · Stuck since
    <day, time>`. Orders NOT in Flexship (no Delivery Order and no Flexship
    status) also get `Name:`, `Phone:` and `Address:` (one line) before the DO
    line, read live from Shopify when the message is built (`fetchShopifyShipTo`
    in `lib/orders/shopify.ts`, read-only, never stored; "–" if the read fails,
    which is logged as `summary.chase.shipToError` and never stops the chase).
    Ends "Thank you! 🙏". Split into numbered parts "(1/2)" past 3,800
    characters; a block is never cut in two. Drafts saved before 21 Dec keep
    their old text.
  - **Never twice for the same stuck_at.** Exceptions: the one follow-up, and a
    once-a-day "Still waiting on these, any update?" section (same blocks, the
    DO line ending "· Chased N times") in the day's first
    message for orders chased on an earlier day and still stuck.
  - **Test mode (default):** `order_chase_send` = `false`: NOTHING is sent. Each
    message is saved as a draft, shown in Orders → Needs action → "Message Flexship (N orders)" with Copy
    message and Open in WhatsApp (a wa.me link with the text filled in; a person
    presses send), and the team gets an in-app alert "Flexship chase ready (N
    orders)". `order_chase_enabled` = `false` makes no messages at all.
  - **Sending:** only when `order_chase_send` = `true` (only Vaernand switches it
    on, in the settings table:
    `update settings set value = 'true' where key = 'order_chase_send';`, via an
    approved migration or the Supabase dashboard, never psql). Uses the WhatsApp
    Cloud API (`sendText` in `lib/wa/client.ts`) and logs the message in
    `wa_messages`. If WhatsApp is not connected or a send fails, the message is
    kept as a draft (status `failed`) and the team is alerted; it is never
    retried in a loop. **Meta only delivers free text inside the 24 h window**
    (Flexship messaged that number in the last 24 h). A business-initiated
    message outside it needs an approved template; until one exists, sends
    outside the window fail and stay drafts.
  - **Follow-up (Wayne):** sending on, and no reply from Flexship's number
    (inbound `wa_messages` with that conversation_key, read from
    `/api/wa/webhook`) within 2 working hours of a chase: ONE follow-up
    tags + "hi, any update on these?" + the same order blocks for the orders still stuck. In
    test mode the draft shows "follow-up due at <time>". A reply sets
    `replied_at` on the sent chases before it.
  - **Still stuck → team:** an order chased AND followed up (or replied to, or
    never actually sent) and still stuck 24 h after its first chase is raised
    to the team as "Flexship not resolving": an in-app alert and the top of the
    9 am digest, with its chase history. Same in test mode.
  - **History:** every message part is a row in `order_flexship_chases`
    (created_at, kind chase|follow_up|reminder, status draft|sent|failed,
    sent_to, message, order_names, error, replied_at; RLS on, service role
    only). Each order's part in it is an `alert_sent` case event: `Flexship
    chase [<stuck_at>] <status> · <chase id>`, `Flexship follow-up …`, `Flexship
    reminder …`, `Flexship not resolving [<stuck_at>] raised to team`. An order
    drops out as soon as its case is resolved.
  - Migration: `supabase/migrations/20261224_order_flexship_chase.sql` (case
    types, the table, settings insert-if-missing).
- **Message customer** (order page, 21 Dec 2026). `customerMessage(status, lang)` in
  `lib/orders/customer-message.ts` is pure and built from the same facts as
  `customer_line` (via `buildOrderStatus`, which adds `delivered_at`, `sent_at`,
  `customer_place`, `delivery_late` and `next_update_at`).
  - Voice (Wayne's CS handbook): friendly, short, light Malaysian feel, about one
    emoji per 2–3 sentences, "Hi <first name>! 👋", the order number, what is
    happening, a firm day, signed "— Xocks Team". EN and BM, same facts and rules.
  - Never names the warehouse, Flexship, the courier, the system or staff
    (`CUSTOMER_FORBIDDEN` on the text before the sign-off). A tracking number and
    the public tracking link are fine (J&T link; GDEX gets the number only).
  - By stage: not shipped yet (placed/in Flexship/refused/label) → packing, on the
    way on <next 2pm/6pm batch day, never Sunday>, arriving by <day>; picked up /
    in transit → on the way (now in <town>), arriving by <day>, "Track it here";
    out for delivery → reaches today + link; delivered/check-in due/done →
    delivered on <date>, parcel room hint, plus "How are the socks?…" when the
    check-in is due; sent by hand with no tracking → "sent on <date>".
  - Late (past the expected delivery day, not delivered): leads with the fix, no
    reason: "Sorry it's taking longer. We're pushing it out and I'll update you by
    <next batch after now>.", the tracking link if shipped, "1 free pair on us 🧦"
    on the next purchase, "I'll always be here until this is sorted." The free
    pair is offered only when late.
  - Cancelled: no message and no card.
  - The card: an editable preview, EN | BM (default EN; edits kept per language),
    **Open in WhatsApp** (`https://wa.me/<phone>?text=<the edited text>`, new tab,
    only with a phone), **Copy message** (always; for email, Shopee, TikTok) and
    "Nothing is sent until you press send in WhatsApp."
  - **Not logged.** `order_tracking_events` only allows source
    `shopify|flexship|courier` and has no `note` kind, so opening WhatsApp is not
    recorded (no migration was added for it).
- **Message Flexship** (order page, under Message customer, 21 Dec 2026). The
  order API adds `flexship` from `loadFlexshipCard` in `lib/orders/chase.ts`.
  - Shown when the order is stuck at Flexship: an open Flexship-chase case, or
    the order's own stuck point is a Flexship one, even before the 24 h chase
    time. Hidden for delivered / check-in due / done / cancelled orders, orders
    sent by hand, and orders Shopify shows fulfilled with no Delivery Order.
  - An editable preview of this ONE order's message, `flexshipOrderMessage()`
    (tags + ask + the same block as the chase + "Thank you! 🙏"). Name / Phone /
    Address are read live from Shopify (read-only) for orders not in Flexship; if
    that read fails the card says so and shows "–".
  - **Copy message** (for the Flexship group: paste it there) and **Open in
    WhatsApp** (wa.me to `order_chase_whatsapp` with the edited text, new tab).
    Nothing is sent from XCMS, nothing is written (no chase row, no case event),
    and the automatic chase is unchanged (`order_chase_send` as it is).
  - A small grey line under the buttons, `chaseStatusLine()` from the existing
    chase history of this order's stuck point (case_events "Flexship chase /
    reminder" rows; superseded messages never count): "Already chased N
    time(s), last <day time>" once chased (drafts count, as in the Chase
    Flexship view), else "Chase due <day time>" = placed + `order_chase_after_hours`
    moved into chase hours (Mon–Sat, `order_chase_hours`), or the next chase
    time when that is already past. Read only, no migration, nothing logged.
- **For the CS AI (later steps):**
  - `getOrderStatus` in `lib/orders/status.ts` looks an order up by order no,
    phone or email. It returns the stage, the dates, the open cases, and a
    `customer_line` that never mentions the warehouse, Flexship, the courier,
    the system or staff. A test checks that wording.
  - Admin-only API: `GET /api/orders/status?order=…` (or `?phone=…`, `?email=…`).
  - The `cases` table is the shared log of anything that needs a person.
- **Flexship sign-in.**
  - The username and password come only from the Vercel env vars
    `FLEXSHIP_USERNAME` and `FLEXSHIP_PASSWORD`. They are never stored, logged or
    returned, and the session cookie is kept in memory for one run only.
  - Without them everything still runs on Shopify alone, and the page shows
    "Flexship not connected".
  - The plain `/index.php?route=account/login` page is only a Merchant /
    Supplier / Dropshipper chooser. The merchant form is at
    `/index.php?route=account/login/getForm&type=1&merchant=1` (fields `email` and
    `password`, hidden `code` and `redirect`, `action=""` so it posts to the same
    address, no captcha). That is the default `FLEXSHIP_LOGIN_PATH`.
  - Sign-in is proved, not assumed: after the POST (cookies kept across the
    redirects) the reader opens `/index.php?route=account/account`. It counts as
    signed in only if that page does not end on any `account/login…` route and
    shows no password box. Otherwise the run stops with "sign-in refused or not
    kept" (wrong password, or a session the portal did not keep).
  - If the sign-in page shows a captcha or a second step, the run stops and the
    page says so. Nothing is clicked.
- **Flexship pages read** (all GET after the one sign-in POST; read-only):

  | What | Address (default) | Env override |
  |---|---|---|
  | Sign-in form | `/index.php?route=account/login/getForm&type=1&merchant=1` | `FLEXSHIP_LOGIN_PATH` |
  | Sign-in check | `/index.php?route=account/account` | `FLEXSHIP_ACCOUNT_PATH` |
  | Delivery Order (one order) | `/index.php?route=account/order&transaction_type=0&filter_reference_no=%23<no>&limit=10` | `FLEXSHIP_ORDER_LIST_PATH` (the path; the search params are added) |
  | Marketplace Order Error Log (one order) | `/index.php?route=account/marketplace_order_error_log&filter_marketplace_order_id=<Shopify numeric order id>` | `FLEXSHIP_ERROR_LOG_PATH` (the path; the filter is added) |
  | Parcel tracking | `/index.php?route=information/order_tracking/orderTrackingSearch&inline=1&order_tracking_search=<tracking no>` | — |
  | Sign-out | `/index.php?route=account/logout` | `FLEXSHIP_LOGOUT_PATH` |

  `FLEXSHIP_BASE_URL` is for local tests only; leave all of these unset in Vercel
  unless Flexship moves a page.

  Other Flexship env vars:

  | Env var | What | Default |
  |---|---|---|
  | `FLEXSHIP_USERNAME`, `FLEXSHIP_PASSWORD` | The sign-in (required to connect) | — |
  | `FLEXSHIP_TIMEOUT_MS` | How long one Flexship request may take. Pages normally answer in 1–2 s. On 18 Dec 2026 every cron run at exactly :00 / :30 stalled on its first pages at both 15 s and 30 s, while runs at other minutes read fine (see "Slow Flexship"); 30 s just let one stall eat the whole run. Clamped to 5000–45000 | `20000` |
  | `FLEXSHIP_CONCURRENCY` | How many orders a run reads side by side. Request starts stay 400 ms apart whatever this is (at most ~2.5 a second); `1` = the old one-at-a-time reading. Clamped to 1–4 | `3` |
- **Flexship region, time limit and kept session (21 Dec 2026).** Live runs on
  21 Dec took 20–39 s just to sign in from `syd1` (the account page alone up to
  20 s), had 1–4 timeouts a run, mostly ended out of time, and 9 of 20 read 0
  orders, while Flexship answers in ~0.4 s from Malaysia. So:
  - The three Flexship routes (`app/api/cron/order-tracker-sync`,
    `app/api/admin/orders/refresh`, `app/api/admin/orders/flexship-test`)
    export `preferredRegion = 'sin1'` (Singapore) and `maxDuration = 300` (the
    Hobby maximum). Every other route stays in `syd1` next to Supabase
    (`vercel.json` unchanged). The build records this in
    `.next/server/functions-config-manifest.json` (`regions: ["sin1"]`).
  - The run's budget is the route's `maxDuration` (`budgetMs`); Flexship stops
    reading new orders `flexshipReserveMs` before it: 30 s at 300 s
    (`lib/orders/sync.ts`). The pick of up to 90 orders a run is unchanged. The
    "one run at a time" lock covers budget + 10 s (was 70 s).
  - **Kept session.** The Flexship session cookie is kept between runs,
    server-side only, in `hr_secrets` key `flexship_session` (RLS on, no
    policies: service role only; `lib/flexship/session.ts`). No migration. A
    run reuses it with no sign-in request; the first page that goes to the
    sign-in route means Flexship dropped it: one sign-in (shared by the
    side-by-side readers), then the page is read again. A page that goes to
    sign-in right after a fresh sign-in = "sign-in refused or not kept" (and the
    saved session is forgotten). With a kept session the separate account-page
    check is skipped (the POST's own answer and the next page prove it). At the
    end the run saves the cookie and does NOT sign out. The cookie is never
    logged, returned, or written to a run summary. "Test Flexship connection"
    uses the same session (it says "Reused the saved session" or "Signed in").
    To force a fresh sign-in, delete that `hr_secrets` row.
  - Run summary (and cron log line): `summary.region` (`VERCEL_REGION`, e.g.
    `sin1`), `summary.flexship.totalMs` (the whole Flexship pass),
    `sessionReused`, `signIns` (fresh sign-ins this run) and `signInMs`.
- **Slow Flexship.** A GET that times out is tried once more; the sign-in POST
  is never sent twice. Both tries timing out = "could not reach Flexship
  (TimeoutError after N s)", a Flexship error. Since 21 Dec 2026 the run has
  300 s (see above; before: 60 s, 50 s budget, Flexship stopping 10 s before
  the end). If the time runs out, Flexship reads stop cleanly:
  `summary.flexship.outOfTime = true`, `flexship_ok` stays true, fewer orders are
  read (`ordersRead` of `due`), and the next run reads on. That
  is not an error and does not put cases on hold. The cron log line shows
  `flexship read=N/M (out of time)`, `retries=N`, `signIn=Nms`,
  `slowest=<page>:Nms` and `timeouts=N` (also in `summary.flexship`:
  `signInMs`, `slowest {route, ms}`, `timeouts`; the page name only, never an
  order or tracking number).
  - **Flexship is slow exactly on the half hour.** On 18 Dec 2026 (02:30–08:30
    UTC) every run at :00 / :30 but two read nothing (its first pages stalled),
    while runs at :26, :33, :41, :47, :51 read 4–24 orders. The sync job should
    therefore not run on :00 / :30 — see Schedules.
  - **Which orders a run reads** (up to 90 picked, read in this order until the
    time runs out): the 30 most overdue (`due_at`) and the 60 longest unread
    (`flexship_read_at`, never-read first), taken in turn. By due time alone the
    same urgent orders were re-read every run while 298 "label" orders had never
    been read; now every open order comes round.
  - **Side by side.** 3 orders are read at once (`FLEXSHIP_CONCURRENCY`), so
    one slow page no longer holds up the rest. The public tracking page is read **without** the session cookie
    (and the fresh `PHPSESSID` it hands out is not kept): the portal serves one
    session's pages one at a time, so tracking pages would otherwise queue
    behind the order searches. When a read stops the run (session lost,
    Flexship unreachable, out of time), no new order starts; the ones already
    in flight finish.
- **Delivery Order page.** It has no filter form: the boxes are loose inputs and
  "Search" is a JavaScript button that loads a GET address, so the reader builds
  that address directly. A Shopify order is found by its Reference No **with the
  `#`** (`#28023`, sent as `%2328023`); without it nothing is found.
  - Columns are found by their header text, never by position: Delivery Order ID,
    Shipping Note, Date Added, Shipping Deadline, Recipient, Delivery Method,
    Total(RM), Order Status, Action (the live page also has No. of Products).
    Recipient is never read. The header cells are `<td>` cells inside `<thead>`,
    and the first one holds a select-all checkbox before "Delivery Order ID".
  - Needed: Delivery Order ID, Shipping Note, Order Status. If one is missing the
    run stops with an error naming it and keeps the last good data.
  - The tracking number is taken from Shipping Note when there is one (a run of
    10+ digits, e.g. a J&T number).
  - Status values: Pending, In Process, Picking Completed, Complete Distribution,
    Stock Out, Delivered, Insufficient Stock, Insufficient Fund, Cancelled. Any
    other text is not guessed: that order keeps its last good status.
  - A search that finds nothing returns a page with **no results table at all**,
    only "You have not made any previous orders!" (the only tables are the footer
    ones). That page, or "Showing 0 to 0", = "not in Flexship yet", not an error,
    and the run reads the other due orders. A page with neither the results
    table nor that text is still a layout change (the run stops).
  - No row = "not in Flexship yet" (not an error). If a search returns several
    rows, the one showing the exact `#<no>` is used, else the only one that is not
    Cancelled; otherwise that one order is skipped with a reason.
- **Tracking page** (J&T and GDEX, `orderTrackingSearch&inline=1`). It has **no table**:
  each scan is a nested `<div class="tracking-item">` inside
  `#tracking > .tracking-list`, **newest first**. In each item, `.date` holds the
  date with the time in a `<span>` (Malaysia time), and `.content` holds the
  Chinese scan label followed by a `<span>` with the place (`, CHERAS, `; the
  commas and spaces are trimmed). Scans are stored oldest first.
  - The kind comes from the Chinese label only (快件揽收 picked up, 发件扫描
    departed, 到件扫描 arrived, 出仓扫描 out for delivery, 快件签收 delivered,
    问题件扫描 problem). The class `outfordelivery` on the newest item is only a
    CSS marker for the top row and is **not** read as out for delivery.
  - **GDEX parcels** (tracking numbers starting `MY`; 7 of 319 tracked orders
    on 18 Dec 2026) use the same page and the same nested divs, but the date is
    **day first** (`19/11/2026 <span>12:06:07</span>`, also `D/M/YYYY`, read as
    Malaysia time) and the status is an English word with the place in a span
    (`Delivered <span>Bangi</span>`; the place is kept as written, brackets
    included, e.g. `PJY Hub (Petaling Jaya)`). English statuses are matched
    ignoring case, spaces, underscores and hyphens: PickedUp / Picked Up / Pickup
    → picked up; InTransit and Arrived → arrived (a hub scan); Departed →
    departed; OutForDelivery → out for delivery; Delivered → delivered (sets
    `delivered_at`); Failed / FailedDelivery / Exception / Return /
    ReturnedToSender / OnHold → problem. Any other word is counted as
    unrecognised (no error), never guessed; add it to `SCAN_LABELS_EN` in
    `lib/flexship/parse.ts` once it is seen live.
  - **Courier** comes from the number: `MY…` → `GDEX`; everything else stays
    J&T. GDEX orders get no J&T link (the J&T site does not know them); the
    Flexship parcel link shows them.
  - The page script also builds `tracking-item` blocks from JSON templates;
    scripts are stripped before reading, so those are never taken as scans.
  - A tracking list with no items = no scans yet (fine, not an error). Older
    shapes (a table with a date column, or simple list rows) are still read as
    fallbacks.
  - **One bad tracking page never stops the run.** An unreadable page or an HTTP
    error on one parcel's page is recorded (`flexship_error` names the order,
    e.g. `#27803 tracking page: …`; `summary.flexship.trackingFailed` counts
    them; `flexship_ok` false, so cases stay on hold for that run). The order
    keeps what the Delivery Order page said and its last good scans, and the run
    reads the other orders. Only a sign-in bounce (session lost), Flexship being
    unreachable, or the run running out of time stops it. The cron log line shows
    `trackingFailed=N`.
- **By hand: "Sent by hand (Office)" or "Placed by hand in Flexship".** The
  wording (`handKind` / `HAND_LABELS` in `lib/orders/stages.ts`, 21 Dec 2026,
  per Vaernand): only orders with a GDEX (`MY…`) Shopify tracking number are
  "Sent by hand (Office)". Every other hand order is "Placed by hand in
  Flexship": Shopify shows it fulfilled but Flexship has no Delivery Order for
  its Reference No, because Flexship refused the Shopify SKUs (patch SKUs) and
  the team placed a manual order in Flexship. With no tracking number the team
  line is "Placed by hand in Flexship, no tracking. Fulfilled in Shopify on
  <day>."; with a J&T number it starts "Placed by hand in Flexship." and its
  stuck point is "Courier (not picked up)" until the courier picks it up. The
  order page badge (`hand_label` in the status) uses the same words. BOOM
  collab orders (and any like them) are packed
  at Office (HQ) and sent with GDEX, not by Flexship: the collab stock is never
  at Flexship, so Flexship shows them "Insufficient Stock" for ever, while
  Shopify shows them fulfilled with a GDEX number (e.g. #26782,
  `MY37388709509`). Festive/patch orders are also sent by hand, often with NO
  tracking number in Shopify (e.g. #26476, #26551, #26580, #26966, fulfilled
  23 Nov). Rule (`sentByHand` in `lib/orders/stages.ts`, widened 18 Dec 2026):
  Shopify has a fulfillment (with or without a tracking number) **and**
  Flexship says Insufficient Stock, or has no Delivery Order for it (after at
  least one read). Then:
  - **no tracking number** (`sentByHandNoTracking`): stage `done` at once,
    team line "Placed by hand in Flexship, no tracking. Fulfilled in Shopify
    on <day>." (the GDEX case cannot have no number), customer line "Your socks were sent on <day>."; no case (open ones
    auto-resolve), never read again, never chased;
  - `flexship_stock_issue` is false; no `insufficient_stock` or
    `fulfilled_not_shipped` case or alert is ever raised (an old one
    auto-resolves);
  - Flexship is not searched again; the order is tracked from the Shopify
    tracking number only, on the courier tracking page above; the courier
    cases (not picked up, stuck, problem scan, late delivery) still apply;
  - the order page shows "Sent by hand (Office)" (GDEX) or "Placed by hand in
    Flexship" (any other), and its team line starts with it.
- **Parsing and failures.**
  - All page parsing is in `lib/flexship/parse.ts`, with fixtures in
    `lib/flexship/fixtures/`.
  - If a page looks different from what the parser expects, the run keeps the
    last good data, logs the error, and shows
    "Flexship read failed at <time>: <reason>" on the tracker page. Nothing is
    guessed.
  - Flexship errors (including a request that fails outright) are filed under
    `order_tracker_runs.summary.flexship.error` and `flexship_error`, with
    `flexship_ok = false`, never under Shopify.
  - **While Flexship reads are failing or not connected, no case opens and none
    auto-resolves** (the facts may be stale, so "No label yet"-style cases would
    be false alarms). Stages and due times still update; cases of cancelled
    orders still close. The refresh toast says "cases on hold until Flexship
    reads work".
- **Test Flexship connection** (super_admin): signs in (with the proof above),
  looks up one known order on the Delivery Order page (the newest order Flexship
  has known, else the newest paid order), reads the error log and, if there is a
  tracking number, its tracking page, then signs out. It also saves to
  `order_tracker_runs.summary` (kind `flexship_test`):
  - `sign_in`: routes and yes/no only (which route the form was on, where the
    POST and the account check ended, whether a password box was shown, cookie
    names, hidden field names).
  - `snapshot`: a REDACTED structure of that order's Delivery Order page: header
    texts, cell and table class names, input/button names and ids, link
    addresses with numbers replaced by `N` and query values other than `route`
    hidden, the search script with numbers and strings masked, and the shape of
    each cell (letters → `a`, digits → `9`; nothing at all for Recipient or other
    personal columns). No customer text. Use it to tune `lib/flexship/parse.ts`
    when the portal changes; read it in the Supabase SQL editor with
    `select summary from order_tracker_runs where kind = 'flexship_test' order by started_at desc limit 1;`.
- **Schedules** (pg_cron, applied by the migration):
  - The jobs use the same single-use `cron_tokens` + pg_net pattern as the
    hourly Shopify sync.
  - The routes also accept `Authorization: Bearer $CRON_SECRET`.
  - Each run works in batches inside Vercel's 60 s limit.

  | Job | Schedule (UTC) | Route |
  |---|---|---|
  | `xcms-order-tracker-sync` | `*/30 * * * *` (migration); should be `7,37 * * * *` (see below) | `/api/cron/order-tracker-sync` |
  | `xcms-order-tracker-daily` | `0 1 * * *` (09:00 MYT) | `/api/cron/order-tracker-report?kind=daily` |
  | `xcms-order-tracker-weekly` | `0 1 * * 1` (Mon 09:00 MYT) | `/api/cron/order-tracker-report?kind=weekly` |

  **Move the sync off the half hour** (Flexship stalls at :00 / :30, see "Slow
  Flexship"). Run once in the Supabase SQL editor, by the operator (it only
  changes the time; the job's command and token stay as they are):
  `select cron.alter_job((select jobid from cron.job where jobname = 'xcms-order-tracker-sync'), schedule := '7,37 * * * *');`
  Check with `select jobname, schedule from cron.job;`.

  To pause a job: `select cron.unschedule('xcms-order-tracker-sync');` (or the
  daily or weekly job). Refresh now keeps working. To resume, re-run that job's
  `cron.schedule(...)` line from the migration. To check runs: open
  `/admin/orders`, which shows the last sync and the last Flexship read, or query
  `order_tracker_runs` (newest first) in the Supabase SQL editor.
- **Tests** (local test data only; never real customers, staff or passwords):
  - `npx tsx scripts/test-order-tracker.ts`: pure rules (stages, Sundays,
    regions, cases, parser fixtures, customer-line wording, the customer message
    for every stage in EN and BM, redaction), plus the
    real Flexship client against the mock portal (sign-in proof, a sign-in that
    bounces back to the login page, `#` in the search).
  - `scripts/mobile/with-local-env.sh npx tsx scripts/test-order-tracker-db.ts`:
    the full sync against a local Postgres, with a fake Shopify and Flexship. It
    refuses to run unless the URL is local.
  - `node scripts/e2e/order-tracker/run.mjs <outDir>`: Playwright at 1280 px and
    390 px against `next build && next start`, with mock Shopify (HTTPS, read
    only) and a mock Flexship portal. Set up the local stack first with
    `scripts/e2e/order-tracker/local-stack.sh`, and build with
    `scripts/mobile/with-local-env.sh npx next build` (a plain build bakes in the
    wrong Supabase URL and every signed-in check fails with 401). Stop any old
    `next start` on ports 3000/3001 first. It writes
    `scripts/e2e/order-tracker/last-run.txt`. Since the 24 Dec 2026 layout it
    also taps every box, status chip, More filters, the Stats dialog, the ⚙
    menu, Message Flexship (N orders), the order page's Message buttons,
    Details fold, Seen / Mark as handled, checks the progress steps, the
    who-to-chase tags and that every button is at least 44 px tall.
  - The mock portal (`mock-flexship.mjs`) has the real shapes: the chooser page,
    the getForm form with `action=""`, the Delivery Order page with loose filter
    inputs and a GET search that only finds `#<no>`, and modes `changed`,
    `captcha` and `bounce` (sign-in that is not kept).

### TikTok Shop and Shopee orders in the tracker (28 Dec 2026)

So the CS / office team see every parcel in one place, the tracker also follows paid TikTok Shop
and Shopee orders. Migration `20261228_order_tracker_marketplace.sql` (apply before deploying the code).

- **Same rules, still read-only.** Read-only on Shopify, Shopee, TikTok and Flexship. No customer
  messages: marketplace buyers are only ever contacted in the platform chat, so the order page
  shows the note "Reply in the TikTok/Shopee chat — never type a phone number there; send the CS
  number picture (or the OEM number picture for custom/bulk/corporate)" instead of the Message
  customer card. Office stock is never touched.
- **Calls used (no allow-list additions).** All of these were already on the allow-lists:
  TikTok `POST /order/202309/orders/search` (create_time or update_time window, sorted ASC),
  `GET /order/202309/orders?ids=` (≤ 50 ids), `GET /fulfillment/202309/orders/{id}/tracking`;
  Shopee `order/get_order_list` (`time_range_field` create_time or update_time, ≤ 15 days),
  `order/get_order_detail` (≤ 50 SNs, with `ship_by_date`), `logistics/get_tracking_number`,
  `logistics/get_tracking_info`. Connections and tokens are the ones in `hr_secrets`
  (`tiktok_tokens` / `tiktok_shop`, `shopee_*`); a disconnected channel is simply skipped.
- **Data.** `order_tracking.channel` is `web` | `tiktok` | `shopee`. Web rows need
  `shopify_order_id`; TikTok / Shopee rows need `marketplace_order_id`
  (`order_tracking_channel_id_check`), unique per channel (`order_tracking_channel_marketplace_key`).
  `order_name` is "TikTok 5764…" / "Shopee 2512…". `ship_by_at` is the platform's ship-by time
  (TikTok `rts_sla_time`, else `shipping_due_time`; Shopee `ship_by_date`). Stored per order: the
  order id, placed / paid time, ship_by_at, items as SKU × qty (on the `placed` event,
  "TikTok SKUs: …" / "Shopee SKUs: …"), the buyer name as the platform gives it (often masked) and
  the state. **No phone, email or address is stored, and none is ever logged.**
  `shopify_cancelled` means "cancelled on its own sales channel" for these rows. Events from the
  platforms have `source` `tiktok` / `shopee`. RLS and grants unchanged (service role only).
- **Sync.** Inside the same 30-min order-tracker job, after Shopify and before Flexship. Each
  channel gets its own slice: `min(15 s, max(5 s, 10% of the run budget))`, never past 60% of the
  budget, and stops with "out of time, continues next run" (`summary.tiktok|shopee.outOfTime`).
  The first run backfills 30 days by create time in 15-day windows; the checkpoint
  (`hr_secrets` `order_tracker_tiktok_cursor` / `order_tracker_shopee_cursor`, JSON
  `{phase, from, end, cursor}`) is saved after every page. After the backfill, reads are
  incremental by update time. Unpaid and cancelled orders are skipped; a tracked order that is
  later cancelled goes to stage Cancelled. Delete the cursor row to backfill again.
- **Flexship.** The Delivery Order is found by marketplace order ID (Delivery Order list GET with
  `filter_marketplace_order_id=<id>`, same reader as web; the row's "Marketplace Order ID: #…" must
  match). Not found → the error log by the same marketplace order ID (refused SKUs as for web).
  Web orders keep two of every three Flexship reads in a run (`pickDue`), so marketplace work never
  starves them. The link-down check and the Shopify SKU backfill look at web orders only.
- **Tracking.** From the platform: TikTok fulfillment tracking and Shopee `get_tracking_info`
  (picked up / in transit / out for delivery / delivered / problem). The platform tracking number
  counts as "label made". No courier pages are scraped for these orders, except the existing J&T
  reader when the platform gives a J&T-looking number and no tracking events of its own.
- **Targets.** Label due = the platform's `ship_by_at` when there is one, else the web target.
  Other targets as web. Same case types, one open case per order per type, plus **Missed ship-by**
  (`missed_ship_by`, instant alert) when the label or the pickup passes `ship_by_at`; in Needs
  action with the tag Flexship. The Flexship chase (still test mode, `order_chase_send` unchanged)
  includes these orders as "TikTok 5764… / Shopee 2512…" with their Seller SKUs, in the same
  Aisyah format; no ship-to lines (Flexship has the platform address).
- **Screens.** `/admin/orders`: a channel chip row "All · Web · TikTok · Shopee" before the status
  chips, a small channel tag on every row / card / Needs action row; the 3 boxes and the Needs
  action count cover all channels; search also matches marketplace order IDs. Order page: channel
  tag, ship-by, "Open in TikTok Seller Center" / "Open in Shopee Seller Centre" instead of
  "Shopify order", the chat note instead of Message customer, Message Flexship as for web.
  `/admin/tiktok/<id>` and `/admin/shopee/<sn>` show "Tracker: <status> · open in Orders" when the
  order is tracked (`GET /api/admin/orders/tracked`, admin + ops only).
- **Reports.** The daily digest has "By channel: Web n · TikTok n · Shopee n" (open cases); the
  Monday report has orders paid and open cases per channel.
- **Fix after the first live run (28 Dec 2026, no migration).** The 11:37 run backfilled oldest
  first and tracked 144 TikTok orders (28 Nov–1 Dec) + 46 Shopee, all at "label", with 0
  tracking reads (out of time). Recompute then opened 30 missed ship-by + 30 late delivery cases
  on month-old, almost surely delivered orders: 66 in-app alerts, team emails, a 30-order chase
  draft. The rules now:
  1. **The platform's own order status sets the stage, with no tracking read.** TikTok
     `IN_TRANSIT` and Shopee `SHIPPED` / `TO_CONFIRM_RECEIVE` → picked up (in transit);
     TikTok `DELIVERED` / `COMPLETED` and Shopee `COMPLETED` → delivered, at the order's update
     time (`statusScans` in `lib/orders/marketplace.ts`; events source `tiktok` / `shopee`,
     labels "TikTok: shipped/delivered"). Delivered orders then follow the web rule: straight to
     Done when older than the check-in window (or when check-ins are off).
  2. **No missed_ship_by, not_picked_up, stuck or late_delivery on a TikTok / Shopee order** until
     the platform has been read for it (the event "Platform status read", written once, source
     the channel, kind `label`, shown on the timeline as "TikTok/Shopee status read (first
     time)") or the platform says shipped / delivered. A J&T page read alone does **not** count
     for these orders (`platformRead` in `lib/orders/stages.ts`; web keeps `courierRead`). The
     marker is written after a platform tracking read, or after a status read when the order has
     no tracking number yet.
  3. **Quiet backfill.** While a channel's checkpoint is in phase `backfill`, its orders get stages
     and due times but no new case, so no alert, email or chase (`quietBackfill`;
     `summary.recompute.quietBackfill` counts the orders held back). Open cases still
     auto-resolve. Problems start on the first run after the backfill ends, and only for orders
     still open by then.
  4. **Run budget: open orders first.** Each channel's slice: (1) open orders (stages Placed &
     paid … Out for delivery, stalest first, up to 200): current status in batches of 50
     (`orders?ids=` / `get_order_detail`), then platform tracking for those with a tracking number
     (≤ 40 a run; one failed page never stops the others, three in a row stop the rest for this
     run), until 60% of the slice; (2) order pages (backfill or new/updated); (3) any open order
     not read yet this run, until the deadline. `summary.tiktok|shopee.statusReads` and
     `trackingReads` show it in every run row.
  5. **Existing false cases close on their own** on the next run (the usual auto_resolved path):
     their facts no longer qualify (delivered/done by status, or no platform read yet).
  6. **Chase.** Never includes a TikTok / Shopee order the platform says shipped or delivered
     (its own events, or picked up / delivered on the row), nor any order of a channel still
     backfilling (`marketChaseBlocked`).
  No new calls (same allow-listed reads), no migration, RLS / grants unchanged.
- **Shopee follow-up (28 Dec 2026, no migration).** After the fix above, TikTok orders moved
  to Done, but all 93 Shopee orders stayed at "label" although every run logged
  `shopee statusReads = 93`. The cause: the Shopee re-read made one `get_tracking_number` call per
  shipped order, one after another (≈ 93 calls). That outlasted the open-order share of the slice,
  and the loop checked the time **before** applying anything, so the status was counted but never
  applied. Now:
  - the status just read is always applied (database writes only);
  - the time limit only stops platform tracking pages;
  - the Shopee re-read skips `get_tracking_number` for orders whose tracking number the tracker
    already holds (`get(ids, { haveTracking })`).

  COMPLETED → delivered at the order's `update_time`, then Done as web.
  SHIPPED / TO_CONFIRM_RECEIVE → picked up (in transit).

## Customer service (email)

XCMS reads the customer service mailbox (`CS_MAILBOX` in `lib/cs/types.ts`), sorts each email, drafts a reply with AI, checks it, and shows it at **/admin/cs** (admin + ops_manager only). A person approves the reply. The goal is replies that go out on their own, with a person only for real problems.

**Testing mode is the default.** For the first 1–2 weeks, an approved reply becomes a **Gmail draft** in the customer's thread. A person opens Gmail, checks it and presses Send. Auto-send is built but switched off.

### Hard rules (code enforces them; keep them)

- **Sending.** XCMS sends to a customer only when all three are true:
  - `cs_send_mode` = `send`;
  - that topic's Auto is on (`cs_sops.auto_send`);
  - the checker passed.

  `cs_paused` = true stops all sending; drafts are still made.
- **Testing mode writes very little to Gmail.** It only creates, updates and deletes **drafts XCMS made** (ids in `cs_drafts.gmail_draft_id`), and adds or removes the `XCMS/*` labels.
  - It never deletes, archives, trashes or marks read a customer email.
  - It never touches a draft XCMS didn't make.
  - The E2E checks that no Gmail system label (INBOX, UNREAD, TRASH…) is ever changed.
- **No writes to Shopify, Flexship or GDEX**, except the address change (below). Refunds, reships, order edits, GDEX pickups and Shopify tags show as a **checklist** for the person. Each tick is logged with the person's name.
- **Customer data stays private.**
  - The `cs_*` tables have RLS on, service role only, and no anon/authenticated grants.
  - Email bodies, names, phones and addresses never go to logs, run summaries or alert subjects.
- **The Gmail refresh token** lives in `hr_secrets` (`google_gmail_refresh_token`), server-only like Drive. It is never sent to the browser and never logged.
- **Bank details** come from the settings `company_bank_*` (`lib/pdf/bank-details.ts`). The AI writes a placeholder line; the system fills it in. The checker blocks any other account number or bank name. A "long number" (10–16 digits) may only contain spaces, tabs or dashes **on one line** (since 24 Dec 2026): before, a line break counted as a space, so "Account no: 8605806682" followed by a "2." list line read as 86058066822 and blocked the #28148 v2 draft. The account written as "8605 806 682" or "8605-806-682" passes; a stranger's 12-digit number still blocks.

### Setup (once, before the first real use)

1. Apply `supabase/migrations/20261225_cs_email.sql` through the usual migration path, never psql on prod. It creates:
   - the 5 tables;
   - the settings rows, insert-if-missing, starting in Testing mode;
   - the seed SOPs, all with Auto off;
   - the pg_cron job `xcms-cs-poll`, every 5 min, via `run_cs_job()` → `/api/cron/cs-poll`.
2. Set these Vercel env vars:
   - `GOOGLE_GMAIL_CLIENT_ID` and `GOOGLE_GMAIL_CLIENT_SECRET`: a Google OAuth web client. Its redirect URI is `${NEXT_PUBLIC_APP_URL}/api/cs/gmail/callback`.
   - `ANTHROPIC_API_KEY`.
   - Optional: `CS_OAUTH_STATE_SECRET`. Without it, `CRON_SECRET` signs the OAuth state.

   A missing env var is named on the Settings page.
3. **/admin/cs/settings → Connect Gmail.** Sign in as the CS mailbox and tick the Gmail box.
   - Sign in as the wrong account, or leave the box unticked, and the page refuses it with a Retry.
   - **Test** shows the 3 newest subjects and writes nothing.
4. Fill in the **escalation emails**. While the list is empty, the inbox shows a red banner.
5. The address change needs the Shopify `write_orders` scope.

### How a conversation moves

- **Inbox.** The poll uses the Gmail History API; the first run backfills 7 days.
  - One Gmail thread = one conversation. Messages dedupe on the Gmail id.
  - **Email gate** (since 23 Dec 2026, `lib/cs/gate.ts`): each new email is checked **before** anything is stored. Only a customer-service enquiry that still needs our reply is imported. Checks run in this order:
    1. **Sender, no AI.** Skips: our own address (CS mailbox, SENT label or @xocks.co), no-reply senders, marketplace senders, auto-replies (Auto-Submitted, X-Autoreply, "out of office"…), and mailing lists or bulk mail (List-Unsubscribe, Precedence: bulk). Platform domains such as mailer@shopify.com are **not** skipped here, so a Shopify contact form can still get through; the AI decides those.
    2. **Already replied.** If the newest message in the Gmail thread (ignoring drafts, spam and trash) is ours, the email is skipped. If the customer writes again later, that new message is checked again.
    3. **Relevance, AI** (`claude-haiku-5-5`, `CS_GATE_MODEL`; prompt `GATE_SYSTEM` in `prompts.ts`). It sees only the subject and the first 1,500 characters of the newest customer message.
       - Import: a retail customer or would-be customer asking about an order, delivery, a wrong/defective/missing item, return/refund/exchange, changing address/design or cancelling, payment, a discount code, sizes/products/restock, the Central Market store, the free gift, or custom/OEM socks.
       - Skip: suppliers, consignment/stockist stores, invoices/receipts, job applications, pitches, newsletters, platform notifications, spam and internal mail.
       - **Unsure → import. An AI error → import.** The note says so, for a person to check.
  - A thread that is **already a conversation** skips the gate: its new messages are always stored, and our own replies still mark it Replied.
  - **Skipped mail is not stored** in `cs_messages` / `cs_conversations`, and no body is kept. Each skipped email is one `cs_skipped` row: gmail ids, sender email/name, subject (≤ 200), received_at, reason `sender | already_replied | not_cs`, and a short AI note (≤ 200). `safeNote` drops a note that quotes the email or holds an email address or phone number.
    - A Gmail id in `cs_skipped` or `cs_messages` is never fetched or judged again.
    - Skipped mail gets no XCMS label, no escalation email and no overdue alert.
  - **Skipped tab** on /admin/cs shows date, sender, subject, reason and the AI note. The search box filters by sender or subject.
    - **Import anyway** (`POST /api/cs/skipped/import`) fetches the whole thread from Gmail and imports it as a normal conversation. It removes that thread's `cs_skipped` rows, logs `imported_anyway` with the person's name, and drafts a reply if the newest message is the customer's.
  - **Thanks-only messages** (since 23 Dec 2026, `lib/cs/ack.ts`, no migration). A customer message that only acknowledges gets no reply.
    - **What counts.** A Gmail emoji reaction (MIME part `text/vnd.google.email-reaction+json`, parsed into `reaction`) or an emoji-only body always counts. Short thanks/ok text with nothing new also counts ("thanks", "tq", "ok noted", "terima kasih", "baik", "谢谢", "好的", 👍🙏…). It is judged after the quoted history and the signature are removed (`stripSignature`).
    - **Not an ack:** any `?`, an attachment, more than 280 characters, 3+ digits, an email or URL, or a word such as but/still/not/wrong/torn/where/can/please/tapi/belum/但是/还没 ("thanks, but the size is wrong").
    - **AI check.** Only text that has a thanks/ok word but isn't clearly one (e.g. "Thanks, have a blessed Christmas Eve") goes to Haiku (`CS_GATE_MODEL`, prompt `ACK_SYSTEM`, first 600 characters). The answer `ack_only` counts only if the message asks nothing, reports no new problem and needs no action. **Unsure, `needs_reply`, an AI error or no AI → not an ack**: it is drafted as normal.
    - **On an existing conversation** (`handleAcknowledgement` in `process.ts`, called from the poll's ingest). The message is always stored.
      - Settled (`pendingWork` finds nothing): the status becomes **done**, with no draft, no escalation email and no overdue alert. Event `ack_closed` "Customer acknowledged — closed, no reply needed" is logged, with " (emoji reaction)" or " (AI check)" added when that applies, and the XCMS/Done label is set.
      - Not settled: the status stays, with no draft and no alert. Event `ack_pending` "Customer acknowledged — no reply needed; still pending: …" is logged.
      - "Pending" means any of: status new / draft_ready / needs_person, an approved reply still a draft in Gmail, flexship_pending (address change), a `promised_update_at` in the future, or undone actions on the newest draft (refund, reship, pickup…).
    - **A later real message reopens it** and is drafted as normal.
    - **New thread** that only acknowledges: the gate skips it as `not_cs` with the note "Acknowledgement only", before the relevance AI.
    - **UI.** A conversation closed this way shows a grey line "Closed: customer only acknowledged" (`ackClosed` in the conversation API: status done and the newest status event is `ack_closed`). The Settings today counts add "Closed (thanks only) N" (`ack_closed` events since MYT midnight). The poll summary has `acknowledged` ("X thanks-only").
  - **Quiet import.** A new conversation whose newest customer message is more than **48 h** old when first imported (`QUIET_IMPORT_HOURS`) lands quietly: no escalation email and no overdue alert. `escalated_at` and `overdue_alerted_at` are set at import, and a `quiet_import` event is logged. A later customer message escalates as normal.
  - The ~155 older **Not CS** conversations from before the gate stay as they are. The Not CS tab still shows them; the default Ready tab doesn't. Inbox counts and alerts count imported conversations only.
  - "Move back" on a Not CS conversation still corrects a wrong guess.
  - **Check now** on the inbox runs the same poll.
  - **Gmail quota** (since 22 Dec 2026, after the first prod backfill hit "Quota exceeded … Units per minute per user" every run and stored nothing):
    - `httpGmail` (`lib/cs/gmail.ts`) spaces calls ~200 ms apart (`CS_GMAIL_MIN_GAP_MS`). It treats 429, and a 403 whose reason/message says rateLimitExceeded / userRateLimitExceeded / "Quota exceeded", as a **rate limit**: it waits 1 s, 4 s, 10 s (+ jitter, or Retry-After up to 15 s) and tries again. Still limited → `GmailRateLimited`. Any other 403 (e.g. insufficient permission) is a real error: `poll_error`, `ok:false`.
    - The poll fetches in batches of 25 and stores each batch straight away, at most **100 messages a run**. On a rate limit it stops cleanly: what is stored stays, `ok:true`, "Gmail rate limit — continues next run", and drafting still runs.
    - The 7-day backfill keeps a checkpoint in `hr_secrets` **`cs_gmail_backfill`** (JSON: the historyId taken at its start + the message ids not stored yet). The next run continues it without listing again. Only when nothing is pending is `cs_gmail_history_id` saved and the checkpoint deleted. To restart a backfill from scratch, delete both keys.
    - History mode saves the new historyId only once every listed message is stored, so a run cut short re-reads from the same start (dedupe on the Gmail id keeps it single).
    - `cs_gmail_last_poll_result` holds the last run in plain words (counts only). Settings shows it, plus "Catching up on the last 7 days — X emails left" while a backfill runs.
  - A thread first seen through our own reply (its customer email was older than 7 days) is Not CS (self) until the customer writes; then it is classified like a new one.
- **Order link** — only an order the **customer gave us** (Vaernand's rule, 23 Dec 2026; `linkOrder` in `lib/cs/link.ts`, no migration):
  1. **Reply to our order email** → that order. Subject with a reply/forward prefix (Re:/Fwd:/Fw:/Balas:/回复…) and "Order #N" / "[Xocks] … #N" / "Pesanan #N" (`confirmationSubjectOrder`), else the quoted history holds our confirmation wording (Shopify/Klaviyo "Thank you for your purchase", "Order #N confirmed", "your order is on its way", BM/ZH) + "Order #N" (`quotedConfirmationOrder`). The quote is checked before it is cut off; only the order number is kept, as a `cs_events` row `quoted_order` (body `#N`). Subject first, then the quote.
  2. **A number the customer typed** (subject or body). Several → the one on the sender's email, else none.
  3. **Nothing else.** No auto-link by email or name. The draft asks for the order number and the name on the order. Email/name matches (order_tracking, then Shopify read-only; names as before: ≥2 words, last 90 days) are only **team suggestions**: the page shows "Possible orders (not confirmed by the customer): #… #…" with a **Use this order** button each. They never go into the AI's facts or the reply (`cs_conversations.order_candidates` holds them).
  - **Use this order** (`pick_order`) links it; the next draft uses it with the normal facts and the sender check (sender's email/phone vs the order → Needs person if they don't match). A person's pick is kept on later runs unless the customer names another order.
  - How it was linked: `cs_events` `order_linked`, body `confirmation_reply|customer_gave_number|person_picked: #N` or `none` / `none (team suggestions #a, #b)` — order numbers only, never names. `linkSource()` reads it; links made by the old email/name rules (before 23 Dec) are looked at again on the next run and become suggestions.
  - The reply **names the linked order once** ("your order #27521"); if the AI leaves it out, `ensureOrderNamed` puts it into the first sentence about the order (EN/BM/ZH) before the check. A reply never writes an order number the customer didn't give (checker: "Names order …, which the customer didn't give us").
  - **Wrong order number** (since 24 Dec 2026, `fixOrderNumbers`). The AI only ever gets the linked order's facts, so with a linked order any other `#N` in the draft (one the customer didn't give) is changed to the linked order before the check, and a `cs_events` row `order_fixed` "Draft named #A: changed to the linked order #B" is logged. Numbers the customer gave stay. With **no** linked order, the checker blocks it (one rewrite, then Needs person).
  - The old name-only rules (PR 131: "If this isn't your order…" line, no address/phone in name-only replies, never auto-sent) are gone with the name link.
- **AI.** Three steps: **classifier → drafter → checker** (`lib/cs/ai.ts`, `prompts.ts`, `checker.ts`).
  - The checker has rule checks (forbidden words, promises the SOP doesn't allow, dates and times, the order number, another customer's data, OTP/password/card, bank details, language, sign-off) plus an AI check.
  - **Sign-off** (since 23 Dec 2026): end with "— Xocks Team". Never "We'll keep improving…" or any promise to improve (blocked). Wayne's line "I'll always be here until this is sorted." (`ALWAYS_HERE_LINE`, EN/BM/ZH) only while the issue is still **open** (holding reply, needs a person, an open action, or a future promised update); on an answered question it is blocked.
  - Words: no warehouse / Flexship / courier / system / staff / "our team" / hub / depot — say "we", "your parcel". A carrier brand (J&T, GDEX) is fine only when the order facts give it with the tracking number.
  - The AI check gets **ALLOWED FACTS** (firm update time, 2pm/6pm batches, the topic's SOP text such as store hours and lead times, tracking number + link, carrier) and **ALLOWED LINES** (Wayne's line while open) and must never block them. Reassurance ("we're on it") is not a promise. The tracking number never counts as a phone number.
  - **One rewrite:** a blocked draft goes back to the drafter once with the checker's reasons ("fix ONLY these, change nothing else") and is checked again. Passes → Ready ("drafted … after one rewrite"). Still blocked → blocked + Needs person with both lists (the first draft's reasons prefixed "First draft: "). An AI error on the rewrite keeps the first blocked draft ("rewrite failed (AI error)").
  - **Not from a customer:** the classifier's `not_customer` (automated reports such as the POS Closing Stock Report, ad reports, internal briefs, event organisers) → status Not CS, no holding reply (event `not_cs`). Not when a person ran it or moved the thread back to CS (`back_to_cs` / `imported_anyway` events).
  - **Blocked** → Needs person, with the reasons shown and the reply editable. "Approve anyway" is logged as an override.
  - An AI error is retried once. After that the page shows "AI couldn't draft this: …" with **Retry** and **Write it myself**.
- **Draft wording rules from the first real draft** (#28148, 23 Dec 2026, no migration; `lib/cs/greeting.ts`). Ms Loh replied to her order confirmation ("wrongly ordered colour, need black") and signed "Regards, Ms Loh". The draft said "Hi Yen" (the first name on the Shopify order), promised "We'll swap them for black on the spot", and ended "We'll check your reply by Thu 24 Dec, 1pm."
  1. **Greeting name** (`pickGreetingName`). Use the name the customer **signs with**, in their form: the line after (or on the same line as) a closing such as "Regards," / "Thanks," / "Terima kasih," / "谢谢," / "- Aina" in the last lines of the newest customer message ("Ms Loh", "Aina", "Siti", "王"). No sign-off → the From display name if it looks like a person (not a company/shop/team name, `looksLikeNonPerson`); else the order's first name; else "Hi there" / "Hai," / "您好！".
     - "Hi Yen! 😊" becomes "Hi Ms Loh, 😊": an emoji after the greeting stays on the greeting line.
     - **Never mix names.** The drafter is told `GREETING: start the reply with exactly "Hi Ms Loh,"`; `ensureGreeting` puts that greeting in before the check. The checker blocks a draft that also uses another name we know (e.g. the order's "Yen"): "Calls the customer "Yen" as well as "Ms Loh": use one name only".
     - The `drafted` event says where the greeting came from ("greeting from their sign-off" / From name / the order / none). The name itself is never logged.
  2. **No stock promises.** We have no stock check yet, so a draft must never say a colour/size/design is in stock or available, or that we'll swap "on the spot". The drafter prompt says so (STOCK line), and the checker blocks it (`stockClaims`): "in stock", "available", "on the spot", "swap … right away", "we have black / size M", "kami ada stok", "tersedia", "di tempat", "有货", "现货", "当场", "我们有黑色"… A claim is not blocked when a negation comes **before** it ("Black is not in stock yet"); "No problem, …" / "tiada masalah" / "没问题" is not a negation. "Tracking will be available…" / "we're available on WhatsApp" are fine. When a real stock check is added, pass `stockChecked: true` with its facts.
  3. **No "We'll check your reply by <time>".** `stripReplyWait` removes that sentence (EN/BM/ZH) before the check, and the checker blocks one that slips through. The draft's intended update time is kept on the draft (fact "Update time in this reply (counts once sent)"), not on the conversation — see **Update promises**. Tell the customer a time **only** for an update on something **we** are doing (e.g. a tracking update), never for waiting on their reply.
  4. **Hand reply = supersede** (see Reply seen).
- **Tabs:** Ready to approve, Needs person, Waiting on customer, Done, Not CS, Skipped (with Import anyway).
- **Buttons:** Approve, Save and check, Redraft (with a note), Reject (a reason is required), Hand to person, Mark done, Not CS, Move back.
- **Reply seen.**
  - When the thread has a SENT message from the mailbox, the conversation becomes **Replied**.
  - **A reply typed by hand in Gmail supersedes open drafts** (since 24 Dec 2026, `supersedeForHandReply` in `lib/cs/poll.ts`). If the sent message is not an approved XCMS draft (`sentFromDraft`: the approved draft's text is in the sent body, so a word added in Gmail still counts as ours), every **ready / blocked** draft on that conversation becomes **superseded**, with one `cs_events` row `draft_superseded` "Replied by hand in Gmail: open draft superseded (vN)" each. A customer message newer than the reply (read out of order) keeps its draft. The poll summary adds "N draft(s) superseded by a hand reply".
  - **One-time sweep** of rows from before the rule (`supersedeBackfillOnce`, first poll after deploy): open drafts on conversations whose newest message is ours and newer than the draft (and not an approved draft) are superseded the same way. It then sets `hr_secrets` **`cs_hand_reply_backfill_done`** (the time it ran) and never runs again. Delete that key to run it once more.
  - If the Gmail draft was deleted and not sent for 24 h, it goes back to **Ready**.
- **Escalation** (Needs person) does three things:
  - sends a holding reply with a firm update time;
  - raises an in-app alert;
  - emails the escalation list. The subject has no addresses or phones.

  Overdue conversations get a badge and an alert, and a list in the daily digest (`lib/orders/reports.ts`).
  - **Overdue rule** (`lib/cs/escalate.ts`; fixed 23 Dec 2026 after 7 needs_person conversations with a future `promised_update_at` re-alerted every 5 min: 65 `overdue` events and 130 notifications in 40 min).
    - **While `promised_update_at` is in the future, a conversation is not overdue.** It gets no alert and no inbox badge (`overdueReason`, also used by the inbox, the conversation page and the digest).
    - Otherwise it is overdue once a past promise has had no reply since, or the customer has had no reply within `cs_first_reply_hours` working hours.
    - **One alert per episode.** The episode starts at the latest of `last_customer_at` and a `promised_update_at` that is already past (`overdueEpisodeStart`), never a future time. No alert is sent if `overdue_alerted_at` ≥ the episode start.
    - **Guard:** never more than one alert per conversation in 4 h (`OVERDUE_MIN_GAP_HOURS`), whatever the data says.
    - Times are compared as times, not strings.
  - **Update promises** (`lib/cs/promise.ts`; fixed 28 Dec 2026, no migration, after #28148: the v1 draft wrote `promised_update_at` = 24 Dec 13:00 when it was *drafted*, it was never sent, the team replied by hand at 09:55, and at 13:00 a false "Promised an update by …" alert fired).
    1. **A promise counts only once the customer has been told it.** Drafting (reply and holding) never writes `promised_update_at`; the draft keeps its time in `cs_drafts.facts` (label `PROMISE_FACT`, ISO value; the page shows it as a day + time). When that draft is actually **sent** (auto send, or the approved Gmail draft seen as SENT by the poll) the time is copied to the conversation **only if the sent text names that day + time** (`textStatesInstant`, EN/BM/ZH).
    2. **Any reply we send clears the promise** (XCMS or typed in Gmail), unless that reply states a new update time ("we'll update you by Thu 2pm", "esok 11 pagi", "明天下午3点" — a future time in a sentence about an update), which becomes the promise (`promiseAfterReply`).
    3. Every promise set is logged as `cs_events` **`promise_set`** "Update promised by <day, time> (…) [promise=ISO set=ISO]"; every clear as **`promise_cleared`** with the old time.
    4. **Overdue on a promise only when it is live** (`livePromise`): `promised_update_at` matches a `promise_set` row, and no reply was sent after that row's set time. A `promised_update_at` with no `promise_set` row (written by a draft before 28 Dec) is ignored. A future live promise still holds off alerts.
    5. **A new customer message** uses the first-reply clock (`cs_first_reply_hours` from their message), as before; a cleared promise never comes back.
    - **One-time clean-up** (`promiseCleanupOnce`, first poll after deploy): for every **open** conversation (not done / not CS) with a `promised_update_at`, if our newest sent reply names that time it is kept (a `promise_set` row is added), otherwise it is set to null with a `promise_cleared` event "(was <day, time>, ISO)". Unread "Customer service overdue:" in-app alerts on the cleared conversations are **marked read** (not deleted). Sets `hr_secrets` **`cs_promise_cleanup_done`**, logs one `promise_cleanup` event, and the poll summary adds "one-time clean-up: N unsent promise(s) cleared". `promiseCleanupOnce(db, now, { dryRun: true })` counts without writing.
- **Gmail disconnected** (`invalid_grant`) triggers four things:
  - the status becomes "Disconnected — reconnect";
  - **one** admin alert is raised;
  - the poll stops;
  - every page shows the way out (Settings → Connect Gmail).
- **Every change is logged** in `cs_events`, with actor and time. Open it on the conversation page under **History**. Settings and SOP edits are logged too.

### Auto mode (switched OFF; turn on per topic later)

- **Turning it on.** Settings → Sending → **Auto** asks for a confirmation.
  - A topic's Auto switch needs "Ready for auto": in the last 14 days, ≥20 drafts, ≥95% approved unchanged, and 0 blocked in the last 7 days.
  - If a topic isn't ready, turning it on asks for an override, which is logged.
- **Safety limits.** At most 1 auto reply per thread per 10 min and 3 per day. Never to no-reply or bulk senders. If a send fails, it never sends twice. A clear refusal (401/429) is retried once. On a timeout, network error or 5xx it first looks in the thread for our message (by our `Message-ID`, else the same text): if it's there, it counts as sent; if not, it retries once. If the thread can't be read, it doesn't resend. Any failure that's left goes to Needs person and an alert is sent.
- **An auto topic that needs a person** gets an automatic holding reply.
- The daily digest lists auto-sent replies.

### Address change (the one write to Shopify / Flexship)

1. It runs only if the sender's email matches the order.
2. **Live re-check:** is the parcel still not packed?
3. Shopify `orderUpdate`, then a read-back to confirm.
4. The Flexship edit form (`lib/flexship/edit.ts`). The page is `account/order/edit&order_id=<N>`, where N is the digits after the last "-" of the Delivery Order id (`elg1-3388622` → `3388622`; checked on live Flexship). Every DO id the tracker has read so far is `elg1-<digits>`.

Outcomes:
- **Partial** (Shopify done, Flexship not) → Needs person, with a "Message Flexship" card and a "Flexship updated" tick. Mark done is refused until it's ticked.
- **Too late** → a "can't change now" draft with the rider tip.
- The old → new address is logged in `cs_events` only.

When it runs:
- **Testing mode:** it runs on **Approve**.
- **Automatically:** only when `change_address` is on Auto **and** the mode is `send`.

**Settings page counts.** Below the last poll, the Settings page shows today's counts (Malaysia day): "Today: Imported X · Skipped Y (sender A / already replied B / not CS C)". Imported = conversations created today that are not Not CS.

### Setup for the email gate

Apply `supabase/migrations/20261226_cs_skipped.sql` through the usual migration path (never psql on prod), with the operator's OK.
- It only creates `cs_skipped` with RLS on and no policies; it revokes all from public/anon/authenticated, grants to service_role, and adds two indexes.
- It changes no existing `cs_*` row.
- Until it is applied, the poll fails when it records a skip, so apply it **before** deploying the gate code.

### Settings (`settings` table)

| Key | Default | What it does |
|---|---|---|
| `cs_enabled` | `true` | `false` = the poll reads nothing (amber banner) |
| `cs_send_mode` | `gmail_draft` | `gmail_draft` = testing; `send` = Auto mode |
| `cs_paused` | `false` | `true` = nothing is sent (drafts still made) |
| `cs_escalation_emails` | `''` | comma-separated list for alerts |
| `cs_ai_model` | `claude-sonnet-5-5` | model for all three AI steps |
| `cs_first_reply_hours` | `4` | overdue after this many hours without a reply |

### Tests (local only; test data only)

`cs_drafts.approved_by` is **text** (the person's name, as in `cs_events.actor`), not a uuid. The DB tests found that a uuid column made the approve update fail silently, and every Approve made a new Gmail draft. The approve update now checks that a row was saved.

1. Start the local stack and export its env:
```bash
scripts/e2e/order-tracker/local-stack.sh start
```
```bash
eval "$(scripts/e2e/order-tracker/local-stack.sh env | sed 's/^/export /')"
```
2. Apply the CS migration locally (the `cron.schedule` line errors locally; that is expected):
```bash
scripts/e2e/order-tracker/local-stack.sh sql < supabase/migrations/20261225_cs_email.sql
```
```bash
scripts/e2e/order-tracker/local-stack.sh sql < supabase/migrations/20261226_cs_skipped.sql
```
3. Unit tests (MIME, filter, checker, prompts, time):
```bash
npx tsx scripts/test-cs.ts
```
4. DB tests (poll, statuses, actions, address paths, auto mode, invalid_grant, the #28148 replay with greeting / stock / reply-wait / hand-reply supersede, the one-time sweep, and update promises: the #28148 timeline draft 08:16 → hand reply 09:55 → no alert at 13:00 → customer 12:25 → first-reply clock, a sent "by Thu 2pm" holding reply that alerts after Thu 2pm, and the one-time promise clean-up incl. dry run). The replay prints the stored draft text:
```bash
scripts/mobile/with-local-env.sh npx tsx scripts/test-cs-db.ts
```
4b. Replay of the real prod drafts the checker blocked on 22–23 Dec 2026 (anonymised in `scripts/cs-fixtures/blocked-drafts-2026-12-22.ts`; code checker + a scripted rewrite, no AI key needed):
```bash
npx tsx scripts/test-cs-fixtures.ts
```
5. Browser E2E. It uses mock Google sign-in, Gmail, Anthropic and Resend (`scripts/e2e/cs/mock-cs.mjs`, port 8601) and presses every button on the four pages at 1280 and 390 px. Results go to `scripts/e2e/cs/last-run.txt`. `E2E_ONLY=desktop|phone` runs one size.
```bash
scripts/mobile/with-local-env.sh npx next build
```
```bash
node scripts/e2e/cs/run.mjs
```

The app reads these overrides only for the mocks: `GOOGLE_OAUTH_AUTH_URL`, `GOOGLE_OAUTH_TOKEN_URL`, `GMAIL_API_BASE`, `ANTHROPIC_BASE_URL` and `RESEND_BASE_URL`. Never set them on Vercel.

## Shopee orders (read-only lookup)

`/admin/shopee` (list), `/admin/shopee/<orderSn>` (one order), `/admin/shopee/settings` (connect).
Admin + ops only (`requireOrdersPage` / `requireOrdersAdmin`, same as `/admin/orders`); store owners
are sent away, event PTs and signed-out people go to `/login` (APIs 401/403). Menu: "Shopee orders"
under Orders. It is also the screen we screenshot for Shopee's Go-Live review, and
`lib/shopee/lookup.ts` → `shopeeOrderStatus(orderSn)` is ready for the Shopee/TikTok chat CS later
(not wired into email CS).

### Hard rules (code enforces them; keep them)
- **Read-only on Shopee.** `lib/shopee/client.ts` refuses any path outside these 8:
  `shop/auth_partner`, `auth/token/get`, `auth/access_token/get`, `shop/get_shop_info`,
  `order/get_order_list`, `order/get_order_detail`, `logistics/get_tracking_number`,
  `logistics/get_tracking_info`. Nothing ships, cancels, refunds, chats or changes stock/prices.
  The order page has exactly three buttons: Copy order SN, Copy tracking no, Open in Seller Centre (a link).
- **The Shopee pages store no orders.** Every page reads Shopee live; the connection lives in
  `hr_secrets`. Since 28 Dec 2026 the order tracker keeps a minimal copy of paid Shopee orders (see
  "TikTok Shop and Shopee orders in the tracker"), with no phone, email or address.
- **Tokens and the partner key never leave the server** and are never logged. Logs carry order
  counts and order SNs only (`[shopee] list all step 0: 50 orders`, `[shopee] order <SN>: 3 tracking
  events`) — never buyer names, phones or addresses.

### Vercel env vars
| Var | What |
|---|---|
| `SHOPEE_PARTNER_ID` | plain; the sandbox (test) partner id today is `1261005` |
| `SHOPEE_PARTNER_KEY` | **Secret**; signs every call (HMAC-SHA256 hex) |
| `SHOPEE_ENV` | `test` (default) or `live` |

Hosts (`lib/shopee/env.ts`):
| `SHOPEE_ENV` | API host | Seller Centre |
|---|---|---|
| `test` | `https://openplatform.sandbox.test-stable.shopee.sg` (Sandbox v2) | `https://seller.sandbox.test-stable.shopee.com.my` |
| `live` | `https://partner.shopeemobile.com` | `https://seller.shopee.com.my` |

Our app (partner_id `1261005`) is on Shopee's **Sandbox v2**. The old test host
`partner.test-stable.shopeemobile.com` answers `{"error":"error_sign","message":"Wrong sign."}` for
Sandbox v2 apps even when the sign is right (prod, 24 Dec 2026). Settings shows the host in use
("Shopee host: …", name only). The sandbox shop connected on 24 Dec 2026 is
"OpenSANDBOX150666c9bb1dca19c74" (228073093).
A missing var shows its NAME (never a value) on the Shopee pages; nothing else in XCMS breaks.
Optional overrides `SHOPEE_BASE_URL` / `SHOPEE_SELLER_URL` may be set on Vercel to point at another
Shopee host. An override that is empty or not `https` is ignored and the default above is used (http
is accepted only on localhost/127.0.0.1, for the local E2E mock). Signing (`lib/shopee/sign.ts`):
public calls sign `partner_id + path + timestamp`, shop
calls `partner_id + path + timestamp + access_token + shop_id`.

### Connect, refresh, disconnect
- Settings → **Connect Shopee shop** → Shopee's `auth_partner` page → back to
  `https://consignmentportal.vercel.app/api/shopee/callback` (built from `NEXT_PUBLIC_APP_URL`; the
  page shows it — the Shopee app's redirect domain must match). A signed one-time state (cookie
  `xcms_shopee_state`, 15 min) is checked on return.
- The callback swaps the code (`auth/token/get`) and saves in `hr_secrets`: `shopee_shop_id`,
  `shopee_access_token`, `shopee_refresh_token`, `shopee_access_expires_at` (~4 h),
  `shopee_refresh_expires_at` (~30 d), `shopee_connected_at`, `shopee_env`, `shopee_shop_name`
  (from `get_shop_info`), `shopee_status` (`ok`/`disconnected`). Errors come back to Settings in
  plain words with **Try again**.
- Refresh: an access token expiring within 10 min (or one Shopee refuses) is refreshed first
  (`auth/access_token/get`), single-flight, both new tokens saved.
- Refresh refused or refresh token expired → `shopee_status=disconnected`, pages say "Disconnected —
  reconnect", and ONE in-app alert goes to admin/ops ("Shopee disconnected", links to Shopee
  settings). A network error or rate limit never disconnects.
- A saved shop from the other env (e.g. test shop, `SHOPEE_ENV=live`) → "Reconnect".
- **Disconnect** (with a confirm) deletes all `shopee_*` rows. **Test connection** calls
  `get_shop_info` and shows the name.

### The pages
- List: `get_order_list` by `create_time`, last 15 days; **Older/Newer** step 15 days back to 90.
  50 a page, **Load more** follows Shopee's cursor. Tabs: All · To ship (READY_TO_SHIP, PROCESSED,
  RETRY_SHIP) · Shipped (SHIPPED, TO_CONFIRM_RECEIVE) · Completed · Cancelled (IN_CANCEL, CANCELLED) ·
  Return/refund (TO_RETURN); unknown statuses show as Shopee sends them under All. Details in batches
  of ≤50. Tracking numbers are read only for statuses that can have one.
- Search: an exact order SN asks Shopee for that order (any date); anything else filters the LOADED
  rows by buyer username / item and the page says so.
- Order page: items (name, variation/SKU, qty, price), totals, payment + paid time, status (+ history
  if Shopee returns it), carrier, tracking no + events newest first, recipient.
- **Masked buyer details:** until Shopee approves our app for buyer data, Shopee sends names/phones/
  addresses masked (`*`). The page shows what Shopee gives plus the grey note "Shopee hides buyer
  details until our app is approved for them".
- Errors: plain words + one way out (Retry / Reconnect / Settings). Rate limit → wait 2 s and retry
  once, then "Shopee is busy, try again in a minute".
- **Open in Seller Centre** links to `<seller centre>/portal/sale/order?search=<SN>` — the URL shape is
  a best guess (unchecked against a live Seller Centre); fix `sellerCentreLink` in
  `components/shopee/shared.tsx` if it lands on the wrong page.

### Going live after Shopee's Go-Live approval
1. In Vercel set `SHOPEE_ENV=live`, put the LIVE app's `SHOPEE_PARTNER_ID` / `SHOPEE_PARTNER_KEY` in,
   **remove `SHOPEE_BASE_URL` (and `SHOPEE_SELLER_URL`) if set**, and redeploy. Settings should show
   "Live · Shopee host: partner.shopeemobile.com".
2. Settings now says the saved shop is a test shop → press **Reconnect** and sign in as the real
   Xocks Shopee shop. The yellow "test shop" banner disappears.
3. Check the list against Seller Centre for a day you know.

### Tests (local only; mock Shopee, no real calls)
- Unit: `npx tsx scripts/test-shopee.ts` (sign vectors checked with openssl, refresh + single-flight,
  disconnect-once, rate limit, status mapping, 15-day windows, masked note, error messages,
  read-only path guard, list/detail/tracking and `shopeeOrderStatus` against a mocked Shopee).
- E2E: local stack + `scripts/mobile/with-local-env.sh npx next build`, then
  `node scripts/e2e/shopee/run.mjs` (mock Shopee on :8602 checks every sign and flags any other path;
  a second app on :3001 has no partner key for the missing-env case). Every button on the three pages
  at 1280 and 390 px; results in `scripts/e2e/shopee/last-run.txt`.

## TikTok orders (read-only lookup)

`/admin/tiktok` (list), `/admin/tiktok/<orderId>` (one order), `/admin/tiktok/settings` (connect).
Admin + ops only (same guards as Shopee orders); store owners are sent away, event PTs and signed-out
people go to `/login` (APIs 401/403). Menu: "TikTok orders", next to "Shopee orders".
`lib/tiktok/lookup.ts` → `tiktokOrderStatus(orderId)` returns
`{ order_id, status, status_label, items, paid_at, tracking_no, carrier, latest_event, customer_line }`
(the same shape as `shopeeOrderStatus`) for the chat CS AI on the Mac mini later (not wired in yet).

TikTok app: **"Xocks Customer Service"** (Custom / Seller in-house, Malaysia local sellers),
service id `7721475047118046997`. Scopes: `seller.order.info`, `seller.fulfillment.basic`,
`seller.logistics`, `seller.shop.info`, `seller.authorization.info`. Until TikTok approves a scope,
pages say "TikTok has not approved this permission for our app yet (scope awaiting review)".
Redirect URL on the app: `https://consignmentportal.vercel.app/api/tiktok/callback`.

### Hard rules (code enforces them; keep them)
- **Read-only on TikTok.** `lib/tiktok/client.ts` has an allow-list of exactly 7 calls and throws on
  any other method or path, before any request is made:
  `GET /open/authorize` (services.tiktokshop.com), `GET /api/v2/token/get`, `GET /api/v2/token/refresh`
  (auth.tiktok-shops.com), `GET /authorization/202309/shops`, `POST /order/202309/orders/search`,
  `GET /order/202309/orders?ids=`, `GET /fulfillment/202309/orders/{order_id}/tracking`.
  Nothing ships, cancels, refunds, replies to chats or changes stock/prices. The order page has exactly
  three buttons: Copy order id, Copy tracking no, Open in TikTok Seller Center (a link).
- **The TikTok pages store no orders.** Every page reads TikTok live; the connection lives in
  `hr_secrets`. Since 28 Dec 2026 the order tracker keeps a minimal copy of paid TikTok orders (see
  "TikTok Shop and Shopee orders in the tracker"), with no phone, email or address.
- **Tokens, the shop cipher and the app secret never leave the server** and are never logged. Logs
  carry counts and paths only (`[tiktok] list all step 0: 50 orders`) — never buyer names, phones or
  addresses. The token calls carry `app_secret` in the query (TikTok's rule), so the client never
  logs a URL.

### Vercel env vars
| Var | What |
|---|---|
| `TIKTOK_APP_KEY` | plain |
| `TIKTOK_APP_SECRET` | **Secret, Production only.** Previews don't have it, so preview TikTok pages show "TikTok Shop is not set up: TIKTOK_APP_SECRET not set in Vercel." and Settings shows no Connect/Test buttons; nothing else breaks |
| `TIKTOK_SERVICE_ID` | optional, default `7721475047118046997` (digits only) |
| `TIKTOK_AUTH_BASE` / `TIKTOK_API_BASE` | optional overrides for the auth/authorize host and the Open API host. https only; empty or bad values are ignored; http only on localhost (local E2E mock) |

Defaults: authorize `https://services.tiktokshop.com`, tokens `https://auth.tiktok-shops.com`, API
`https://open-api.tiktokglobalshop.com`. Settings says "Live shop · TikTok host: …" (host name only).
Sign (`lib/tiktok/sign.ts`, checked against TikTok's doc example): query params except `sign` and
`access_token`, sorted by key, joined as key+value; path in front; JSON body after; wrapped in the
app secret both ends; HMAC-SHA256 hex with the app secret. Shop calls add `shop_cipher`
(not Get Authorized Shops); the token goes in the `x-tts-access-token` header.

### Connect, refresh, disconnect
- Settings → **Connect TikTok Shop** → `services.tiktokshop.com/open/authorize?service_id=…&state=…`.
  **Sign in with the MAIN TikTok Shop login, not the 012 sub-account** (a sub-account sees no shop →
  "TikTok lists no shop for that sign-in"). TikTok sends the person to the app's registered redirect
  URL with `?code&state`; the signed one-time state (cookie `xcms_tiktok_state`, 30 min) is checked.
- The callback swaps the code (`token/get`, `grant_type=authorized_code`; codes are single-use, 30 min),
  reads Get Authorized Shops (MY shop preferred) and saves two `hr_secrets` rows (service role only;
  RLS on, no policies):
  - `tiktok_tokens` — JSON `{access_token, refresh_token, access_expires_at, refresh_expires_at, status}`
    (`status` `ok` / `disconnected`). TikTok sends `*_expire_in` as unix timestamps (~7 d access).
  - `tiktok_shop` — JSON `{shop_id, shop_cipher, shop_name, region, connected_at}`.
- Refresh: an access token expiring within 10 min (or one TikTok refuses) is refreshed first
  (`token/refresh`, `grant_type=refresh_token`), single-flight, both new tokens saved.
- Refresh refused or refresh token expired → `status=disconnected`, pages say "TikTok disconnected —
  reconnect", and ONE in-app alert goes to admin/ops ("TikTok Shop disconnected", links to TikTok
  settings). A network error or rate limit never disconnects.
- **Test connection** calls Get Authorized Shops and shows the shop name (and refreshes the saved
  name/cipher). **Disconnect** (with a confirm) deletes both rows.
- **Force a reconnect:** Settings → **Disconnect** → **Connect TikTok Shop** (main login). Or just
  press **Reconnect**: a successful connect replaces both rows. Use this after a password change, a
  revoked authorization in Seller Center, or when TikTok approves new scopes.

### The pages
- List: Search Orders by `create_time`, last 15 days; **Older/Newer** step 15 days back to 90.
  50 a page, **Load more** follows TikTok's `page_token`. Tabs: All · Unpaid · Awaiting shipment
  (AWAITING_SHIPMENT, ON_HOLD, PARTIALLY_SHIPPING) · Awaiting collection · In transit · Delivered ·
  Completed · Cancelled. Unknown statuses show as TikTok sends them under All. Empty range: "No TikTok
  orders in this range."
- Search: TikTok's order search has **no buyer-name filter**. An exact order id (15–20 digits) asks
  TikTok for that order (any date); anything else filters the LOADED rows by buyer name (as TikTok
  shows it) / item / SKU, and the page says so.
- Order page: items (SKU, name, variation, qty, price — TikTok sends one line item per unit, we group
  by SKU), totals, payment status + method + paid time, shipping provider, tracking no + events newest
  first (only for statuses that can have tracking; the MY tracking number is empty until shipped),
  recipient as TikTok returns it.
- **Masked buyer details:** TikTok hides name/phone/address for orders it ships itself, and sends none
  before payment (UNPAID / ON_HOLD) or after a cancel. The page shows what TikTok gives plus the grey
  note "TikTok hides buyer details for orders it ships itself, and before payment or after a cancel".
- Errors: plain words + one way out (Retry / Reconnect / Settings). Rate limit (429 / 36009002) →
  wait (Retry-After, max 10 s, else 2 s) and retry once, then "TikTok is busy, try again in a minute".
- **Open in TikTok Seller Center** links to `https://seller-my.tiktok.com/order/detail?order_no=<id>` —
  the URL shape is unverified against a live Seller Center; fix `sellerCenterLink` in
  `components/tiktok/shared.tsx` if it lands on the wrong page.

### Tests (local only; mock TikTok, no real calls)
- Unit: `npx tsx scripts/test-tiktok.ts` (TikTok's doc sign example, env overrides, allow-list refusing
  ship/cancel/refund/chat/stock/price paths, refresh single-flight, disconnect-once, rate limit, scope,
  qty grouping, list/detail/tracking and `tiktokOrderStatus` against a mocked TikTok).
- E2E: local stack + `scripts/mobile/with-local-env.sh npx next build`, then
  `node scripts/e2e/tiktok/run.mjs` (mock TikTok on :8603 plays all three hosts, checks every sign and
  flags any other call; a second app on :3001 has no `TIKTOK_APP_SECRET`, like a preview). Every button
  on the three pages at 1280 and 390 px; results in `scripts/e2e/tiktok/last-run.txt`.

## GDEX return pickups (CS step 2)

A person books a GDEX **reverse-charge (RC) pickup** from the customer's address to our office, gets
the consignment note (CN) PDF, sends it to the customer in the email thread (draft-first) and follows
the status. **Nothing is booked without a person pressing Book pickup → confirm.** The CS AI may
*suggest* the card (topics `change_design`, `return_refund`); it never books.

Where: the card "GDEX return pickup" on `/admin/cs/<id>` (shown for those two topics, when a pickup
exists, or when a person presses the collapsed "GDEX return pickup" button); `/admin/gdex` (all
pickups: Open / Picked up / Cancelled / All, search by order no or CN, Refresh status, Cancel, links to
the conversation and to `https://gdexpress.com/tracking/?consignmentno=<CN>`); `/admin/gdex/test-report`
(every GDEX call in test mode + "Copy as text", for GDEX's sign-off). Admin + ops only
(`requireOrdersPage` / `requireOrdersAdmin`); menu "GDEX pickups". The four API routes run in `sin1`.

### Hard rules (code enforces them; keep them)
- **Allow-listed GDEX operations only** (`lib/gdex/client.ts`): GetPostCodeLocation,
  GetPickupDateListing (max 5 days ahead), GetAvailablePickUpTimeSlots, CreateRCShipment,
  GetConsignmentNotePDF, GetShipmentStatusDetail, CancelConsignment (only while Pending), CancelPickup.
  No refunds, no reship orders, no stock changes. `gdex_calls.operation`'s CHECK still lists the old
  names, so GetPostCodeLocation is logged as `GetPostcodeValidity` and CancelPickup as `CancelPickUp`
  (`GDEX_LOG_NAME`; no migration).
- **Never book twice.** CreateRCShipment is never retried automatically. Before the call the pickup is
  locked (`booking_unclear_at`); a timeout or unclear answer keeps the lock, and Book stays blocked until
  a person presses **Look up booking** (GetShipmentStatusDetail with our orderID = order no without `#`,
  ≤30 chars). GDEX has it → saved as booked; GDEX has none → Book allowed again. A clear GDEX refusal
  ("s" not "success") is not locked. The DB also allows one open pickup per order and env (unique index).
- A booking found by **Look up** has no pickup reference in our mapping, so Cancel skips CancelPickup
  and says "call GDEX so no rider comes". Cancel needs a reason (also a table check).
- **CancelPickup** = `PUT {base}/CancelPickup?pickupNumber=<pickup_reference_no>` (confirmed 28 Dec 2026).
  GDEX cancels only pickups dated **tomorrow or later**; on the pickup day it answers `e` "Only pick-ups
  scheduled for tomorrow onward can be cancelled…". Then the consignment is still cancelled, the pickup
  shows "Cancelled in XCMS; pickup NOT cancelled at GDEX: call GDEX", and the person gets GDEX's text
  plus "Call GDEX to cancel the rider (pickup …)" in an amber message that stays 20 s.
- **Cancelling the consignment also cancels the pickup** (live sandbox, 28 Dec 2026): CancelConsignment
  then CancelPickup answered `400 (GDEX): Pick-up already cancelled.`. Any CancelPickup answer saying
  "already cancelled" (any case or spacing, `alreadyCancelled` in `lib/gdex/client.ts`) is **success**:
  green "Pickup cancelled.", status text "Cancelled (consignment and pickup)", no error event (the call
  log still records GDEX's answer as given). Amber "call GDEX" is only for the same-day refusal or another
  failure. Test pickup TEST-GDEX-1 (cancelled before this fix) keeps its old status text; it is test data.
- GET calls: 20 s timeout, one retry. CreateRCShipment: 20 s, no retry. A 2xx `s:"fail"` shows GDEX's
  `e` text. **Any non-2xx keeps the answer's own message, labelled by who gave it** (on the card, in
  events and in `gdex_calls.error_text`; secrets removed, max 300 chars): `401 (APIM): Access denied due
  to invalid subscription key…` = Azure API Management rejected `GDEX_SUBSCRIPTION_KEY` (JSON
  `{statusCode, message}`); `401 (GDEX): 401 Access Denied` = GDEX rejected `GDEX_API_TOKEN`;
  `404 (APIM): Resource not found` = no such operation path on that host.
- **Postcode check** = `GET {base}/GetPostCodeLocation/{postcode}` (postcode in the path; confirmed
  28 Dec 2026; the old `GetPostcodeValidity?postcode=` answered APIM's 404). Valid:
  `{"s":"success","r":{"results":"valid","city":["Kuala Lumpur"],"state":"Kuala Lumpur"}}` → green note
  with city/state, and the card fills **empty** City / State from it (never overwrites; "Pulau Pinang" →
  Penang, "Wilayah Persekutuan …" prefix dropped). Invalid: `s:"fail"`, `e` "Invalid Postcode" → red.
  **It stays optional:** anything but GDEX's own answer shows an amber "Postcode not checked (…).
  Get pickup dates checks it." and blocks nothing; GetPickupDateListing (which takes the postcode) is the
  real check. Look up after an unclear booking also counts only GDEX's own "no shipment" as freeing the
  Book button: an APIM 404/401 keeps it blocked.
- **Token and key never leave the server**: not in logs, events, `gdex_calls`, browser errors or tests
  (`redactSecrets`). **Customer address/phone go only to GDEX**: the list page, events and the call log
  carry no address or phone (`publicPickup`); only the conversation's own card shows them.
- `change_design` = RM5.30 bank transfer: Book stays blocked until "Payment proof seen" is ticked
  (who/when saved; also a table check). `return_refund` within 7 days of delivery = free (suggested;
  a person can change the rule).
- "Make reply with consignment note" makes a normal CS draft (code template, through the checker) with
  the CN PDF attached, the pickup date and "pack the socks unused, in the original packaging … hand it
  to the GDEX rider". Approve puts it in Gmail as a draft; a person sends it.
- Test and live never mix: each deployment lists, refreshes and books only pickups of its own env.

### Data (migration `supabase/migrations/20261228_gdex_pickups.sql`)
`gdex_pickups` (one row per pickup try), `gdex_pickup_events` (append-only: update/delete refused by a
trigger except the cascade when a pickup row is deleted; kinds created/booked/pdf_fetched/status/
cancelled/error; no tokens, no full address), `gdex_calls` (one row per GDEX call: time, operation,
ok/fail, `e` text, CN; feeds the test report), private bucket `gdex-cn` (PDFs; admins get 5-minute
signed links via `/api/gdex/<id>/pdf`). RLS on with no policies; revoked from public/anon/authenticated;
service_role only. Settings: `gdex_account_no` `1323719`, `gdex_default_weight_kg` `0.3`,
`gdex_transport` `Motorbike`, `gdex_pickups_enabled` `true`. **Apply the migration before deploying the
code** (the pages show "not readable" until then).

### Status refresh
A slice of the order-tracker sync (every 30 min): open pickups of this env with a CN, oldest check first,
max 20 per run, stops 25 s before the run's budget. Status only moves forward. Delivered → status
delivered + one in-app alert "Return arrived: <order>" (link to `/admin/gdex`).

### Vercel env vars
| Var | What |
|---|---|
| `GDEX_ENV` | `test` → `https://myopenapi.gdexpress.com/api/demo/prime/`; `live` → `https://myopenapi.gdexpress.com/api/prime/`; anything else = not configured (card and pages say so, no calls) |
| `GDEX_API_TOKEN` | **Secret**; sent as header `ApiToken` |
| `GDEX_SUBSCRIPTION_KEY` | **Secret**; sent as header `Subscription-Key` (confirmed 28 Dec 2026 on GDEX's developer portal; **not** `Ocp-Apim-Subscription-Key`) |
| `GDEX_BASE_URL` | tests only; honoured **only for loopback** (127.0.0.1/localhost) so a mock can stand in; never set it in Vercel |

Banners: test "GDEX TEST — sandbox, nothing is real"; live "Live — real pickups, GDEX charges apply".
The confirm dialog shows name, phone, address, date and TEST/LIVE before booking.

### Going live
1. GDEX approves our test results (send them the `/admin/gdex/test-report` "Copy as text").
2. Vaernand swaps `GDEX_API_TOKEN` to the Production User Token, `GDEX_SUBSCRIPTION_KEY` to the live
   key, and sets `GDEX_ENV=live`.
3. Redeploy. `/admin/gdex` should show the live banner.

### Confirmed on GDEX's developer portal (28 Dec 2026)
Headers `ApiToken` + `Subscription-Key` (a portal "Try this operation" GetPickupDateListing with our sandbox
token + key returned 200 success); `GetPostCodeLocation/{postcode}` and its answer shape; `CancelPickup?pickupNumber=`
and its same-day refusal.

### Not confirmed against GDEX's docs
GetConsignmentNotePDF response (binary or base64: both handled); time-slot params; the status words (mapped loosely in
`mapGdexStatus`); whether GetShipmentStatusDetail accepts our orderID for Look up. Check these during
GDEX's test review and fix `lib/gdex/client.ts` if they differ.

### Tests (local only; mock GDEX, no real calls)
- Unit: `npx tsx scripts/test-gdex.ts` (env selection, headers, success/fail, APIM vs GDEX 401, APIM 404, timeout, no retry of
  CreateRCShipment, body lengths, PDF formats, status mapping, reply text through the checker, MIME).
- DB: local stack, then `scripts/mobile/with-local-env.sh npx tsx scripts/test-gdex-db.ts` (RLS/grants,
  bucket, proof rule, book, double-book guards, look-up, cancel, sync max 20 + one alert, append-only
  events, no secrets/PII in logs).
- E2E: local stack + `scripts/mobile/with-local-env.sh npx next build`, then
  `node scripts/e2e/gdex/run.mjs` (mock GDEX on :8603 checks both headers on every call; mock Gmail on
  :8601; a second app on :3001 in live mode). Every button on the card, `/admin/gdex` and the test report
  at 1280 and 390 px; results in `scripts/e2e/gdex/last-run.txt`.

## Automation inventory (GitHub Actions + webhooks)

- Vercel cron `/api/cron/event-history-import` — daily 04:30 MYT (20:30 UTC): read-only Shopify import for event history (see Event history).

- Supabase pg_cron `xcms-order-tracker-sync` — every 30 min, reads Shopify web orders and Flexship (read-only) and opens or closes order cases (see Order tracker). Lives in the database.
- Supabase pg_cron `xcms-order-tracker-daily` / `xcms-order-tracker-weekly` — 09:00 MYT daily digest and Monday weekly report emailed to `order_tracker_emails` (see Order tracker).
- Supabase pg_cron `xcms-shopify-sync-hourly` — hourly Shopify inventory sync (see "Hourly Shopify inventory sync"). Lives in the database, not GitHub.
- `monthly-invoices.yml` — 1st + 2nd of month, generates commission invoices.
- `monthly-report.yml` — 1st of month 09:30 MYT, emails last month's report
  (PDF + Excel) to `monthly_report_email`. See "Monthly report" below.
- `low-stock-summary.yml` — daily 09:00 MYT low-stock email (see Low stock).
- `daily-sales-report.yml` — daily 22:00 MYT internal sales PDFs, batched (see Daily sales report).
- `hr-report.yml` — 1st of month 10:00 MYT, emails last month's HR report (see HR).
- `nightly-backup.yml` — nightly database backup.
- `drive-uploads.yml` — scheduled every 15 min (in practice GitHub runs it only every few hours), uploads any delivery orders and invoices still queued for Google Drive. A backup: most copies upload right away (see Google Drive copies).
- `sync-shopify-orders.yml` — every 2h, pulls Shopify orders for the
  performance dashboard.
- Shopify `ORDERS_PAID` webhook → `/api/gang/shopify-webhook` (Gang
  auto-enrollment).
- Meta webhook → `/api/wa/webhook` (WhatsApp inbound + statuses).
- Gang verification bot: endpoints under `/api/bot/` gated by `BOT_API_KEY`
  — the daily upload of valid orders flips pending Gang submissions to
  valid, assigns tickets and grants first-timer codes (the "6PM" pass).

## Gang extras

- `gang_members.birthday` column exists; two Klaviyo birthday email
  templates are built (XzUjST day-of, U8i5qc day-after) but the Klaviyo
  *flow* that sends them still needs to be created in the Klaviyo UI.
- Speed challenge module (`/api/speed/*`, migration
  `20260910_speed_challenge.sql`): its admin endpoint needs the
  `SPEED_ADMIN_CODE` env var (set in Vercel; add to `.env.local` if
  working on it locally).

## Store owner guided tour

An overlay tour for store owners in the store app (`/store/*`). It only adds
an overlay: pages keep their layout and behaviour. Apart from the tour mount
in `app/(store)/layout.tsx`, the only edits to store pages are `data-tour="..."`
attributes.

**Migration:** `supabase/migrations/20261116_store_owner_tour.sql`. Apply it
with `apply_migration` after operator OK, and **before** deploying the code
that inserts `tour_status` (Add Store), or the insert fails on the unknown column.

**Data (`profiles`):**
- `tour_status`: `new` | `offer` | `snoozed` | `declined` | `in_progress` | `completed`. Null = no tour (non-owners).
- `tour_step`: the stable step id (1–21), saved as the owner moves through the tour.
- `tour_lang`: `en` | `bm`, saved from the EN/BM switch.
- `tour_completed_at`: set on finish. A replay keeps the original date.
- Existing store owners were backfilled to `offer`. Add Store creates the profile as `new`.
- The browser role can update only the four `tour_*` columns (column grant). Its other profile
  writes (name, phone, role, store) go through the service-role API, as before.

**What shows, and when:**

| Status | On the next browser session in the store app |
|---|---|
| `new` | Welcome sheet (👋) → Start / Maybe later |
| `offer`, `snoozed` | Offer popup (✨) → Start / Maybe later / No thanks |
| `in_progress` | "Continue your tour?" at the saved step → Continue / Not now |
| `completed`, `declined` | Nothing. Replay from **Home → Start tour** |

- Maybe later → `snoozed`. No thanks → `declined`. Skip mid-tour → `in_progress` + `tour_step`. Finish → `completed` + `tour_completed_at`.
- "Next login" = the next time the browser session starts (sessionStorage). Within one session the prompt appears at most once.
- A popup that gets no answer stays `offer`, so it comes back next session until the owner answers.
- Replays from Home do not downgrade a `completed` status.

**Steps and copy:** `lib/tour/content.ts` (EN and BM). Step ids are stored in
`tour_step`, so **never renumber**. Add new steps at the end, or migrate the data.
Step 15 (first DO signature) is dropped unless the store has an initial DO that
still needs its signature (`needsStoreSignature`, `lib/delivery-orders/initial-signature.ts`).
Targets are CSS selectors tried in order: the first visible match wins, so a step
whose item is missing (empty cart, no history) falls back to the nearest section.
Bottom-nav tabs and the bell are found by their `href`, so they need no attribute.

**Logic:** `components/store/tour/StoreTour.tsx` (mounted in the store layout), with pure helpers in `lib/tour/logic.ts`.
`data-tour` attributes are on the Home, Sales, Inventory, Deliveries and Info sections.
The **Start tour** button is next to Tutorial Guide on Home (event `xcms:start-tour`).

**Admin:** store Overview → **Owner tour** card (`components/admin/StoreTourStatus.tsx`).
It is read-only: Not started / Snoozed / Declined / In progress at step N / Completed on <date>.

**Don't:** add `data-tour` to elements that would change layout or styling, or move
the help page (`/store/help`), which stays as it is.

## Running in claude.ai/code (cloud)

The cloud environment starts from a fresh clone — anything not in GitHub
does not exist there. Setup script:

```bash
npm install
npx next build
npx tsc --noEmit -p tsconfig.json || true
```

Paste every `.env.local` variable into the cloud environment's secrets.
Node 22 is the known-good version.

## Monthly rhythm

- **1st, 09:00 MYT** — GitHub Action calls `/api/cron/generate-commissions`:
  creates invoices for last month (skip-if-exists, zero-sales stores get
  nothing), assigns invoice numbers, notifies stores (in-app + email + push).
  A sweep retry runs on the 2nd.
- **By the 7th** — stores transfer `xocks_revenue` (bank details are on the
  invoice, from Settings → Company Info; see "Commission invoice layout" below)
  and upload receipts; admin reviews in Payments.
- **Gang draw** — tickets are scoped to the current Malaysia-time month
  (`draw_month`); winners drawn manually, announced on WhatsApp end of month.

## Commission invoice layout and bank details

Two invoice layouts exist. The period decides which one is used
(`usesLegacyInvoiceLayout` in `lib/pdf/generate-statement.ts`):

- **Period October 2026 or earlier: legacy layout.** Code:
  `lib/pdf/generate-statement-legacy.ts`, a verbatim copy of the layout on `main`
  before the redesign. Figures, wording, the payment reminder and the fixed bank
  line are exactly as before. Do not edit that file.
- **Period November 2026 onward: new plain A4 layout.** Code: the invoice builder in
  `lib/pdf/generate-statement.ts`. Both the store download route
  (`app/api/commissions/[periodId]/pdf/route.ts`) and the Drive renderer
  (`lib/drive/render.ts`) use it, so they print the same thing.

New layout:

- **Page:** company name and address/contact (top left) · title · STORE
  INFORMATION (left: store, PIC, address, wrapped) and the details block (right) ·
  product table with the header repeated on extra pages · dashed rule and TOTAL ·
  bank details and payment reference (bottom left) · total sales revenue, store
  commission and amount to transfer (bottom right) · footer · "Page X of Y".
- **Right-hand block:** INVOICE NO, STATEMENT PERIOD, GENERATED, STATUS (PAID in
  green), PAYMENT REFERENCE (the period's stored `payment_reference`, when set) and
  PAID ON (when a paid date is set). The bottom-left payment reference is the
  `XCSM-### / STORE-CODE – Month YYYY` string, as on the legacy layout.
- **No payment reminder.** The transfer-within-N-days line and the 10% late-payment
  line are removed. `paymentTermsDays` is still passed but not printed.
- **Figures are unchanged.** Commission rows are the same per-product, per-staff sums
  as before. No rounding adjustment is applied, so rows can differ from the total by
  a few sen, as they always did. The TOTAL row and the amount to transfer are the
  stored period values.
- **Address:** the store address now wraps in full. The legacy layout cut it at
  60 characters. This is the only change the layout brief asked for in the content.
- **Company Info** (Settings → Company Info) feeds the top-left block:
  `company_name`, `company_reg_number`, `company_address`, `company_contact`.
  The registration number prints in brackets after the company name
  (e.g. `WAYNE GROUP HOLDING SDN BHD (1543772-U)`) and is left out when empty.
  There are no separate phone or email fields, so those do not print.
- **Bank details** are editable in Settings → Company Info:
  `company_bank_name`, `company_bank_account_name`, `company_bank_account_no`.
  Settings opens with the current values filled in; the first Save stores them.
  No migration is needed. An empty field falls back to its current value
  (CIMB Bank / Wayne Group Holding Sdn Bhd / 8605806682) in `lib/pdf/bank-details.ts`.
  The legacy layout keeps its fixed bank line and does not read these settings.

Stored PDFs and Drive are not changed by this:

- The download route serves a stored PDF (`pdf_url`) as it is. It generates and
  stores a PDF only when `pdf_url` is empty. Nothing regenerates a stored invoice.
- The Drive renderer uses the stored PDF when one exists. Otherwise it generates the
  PDF at upload time. Saving settings does not queue anything. Drive uploads are queued
  only by the existing actions (invoice generation, `commissions/ensure`, retry and
  backfill). The backfill covers invoices created from 1 Nov 2026 only, so October 2026
  and earlier invoices are never re-queued by it.

Changing the layout: run `npx tsc --noEmit -p tsconfig.json`, then check a generated
invoice on the live site. Never change the legacy file.

## Monthly report (PDF + Excel)

Emailed on the 1st at 09:30 MYT to the `monthly_report_email` setting (never
hard-coded). Settings → General → Monthly Report has **Send test report**
(last month's files to info@xocks.co) and **Download PDF**.

- Rule module: `lib/monthly-report/` — `compute.ts` (all numbers, bands,
  action cards, watch list; pure), `load.ts` (database reads), `pdf.ts`,
  `excel.ts`, `index.ts`. Pinned by `npx tsx scripts/test-monthly-report.ts`.
- Scope: active stores that are not test accounts (`lib/stores/test-accounts.ts`).
  Invoices and Xocks revenue come from `commission_periods` (same numbers as the
  invoices). Store counts for the prior month use today's `status` (no status
  history is kept), so "active stores" last month is an approximation.
- Sales bands: `monthly_report_band_high` (250) and `monthly_report_band_mid`
  (100) settings rows; the restock % is `low_stock_pct`; "not keying in" uses
  `sales_reminder_days`.
- Endpoints: `/api/cron/monthly-report` (CRON_SECRET, `?month=YYYY-MM` to
  re-run a month) and `/api/admin/monthly-report` (admins: GET download, POST
  test send). Nothing is stored; each run rebuilds from the live database.
- Seed rows: `supabase/migrations/20261030_monthly_report_settings.sql`
  (must be applied before the first run, or the cron refuses to send).

## Daily sales report (internal only)

Every day at 22:00 MYT, each store whose **Daily sales report** switch is on
is emailed as a PDF of that day's sales. Recipients are Xocks team addresses in
`store_daily_report_settings` (one row per store), which only admins can read,
so store users never see them. The switch defaults to off and can't be on
without at least one recipient (also enforced by a DB check).

- Set on the new-store form (step 2) and the store page (Edit Store). The store
  page's **Send test report** emails today's sales so far (up to now) to the
  saved recipients, and lists the last sends.
- One email per recipient address with one PDF per store that had sales that
  day. Stores with no sales that day are skipped. Test accounts are excluded
  from the daily run (`lib/stores/test-accounts.ts`).
- "Sales that day" = `sales.sale_date` = that day, keyed in before 22:00 MYT.
  Entries keyed after 22:00 are not in that day's report.
- PDF: its own layout in `lib/pdf/generate-statement.ts` (daily mode, unchanged
  when the monthly invoice was redesigned): titled "Daily Sales Report", with the sales date in place of the
  invoice number. Sales only: product, code, quantity, price, amount, keyed in
  by, with totals for pairs and sales (RM). No commission figures, payout box,
  amount to transfer, XCSM number or bank details. The email shows pairs and
  sales per store, nothing else.
- Code: `lib/daily-report/` (`settings.ts` rules and dates, `aggregate.ts`
  maths and grouping, `report.ts` reads and PDF, `deliver.ts` sending and
  logging, `send-log.ts`). Pinned by `npx tsx scripts/test-daily-report.ts`.
- Endpoint: `/api/cron/daily-sales-report`, CRON_SECRET-gated, batched by
  recipient (`?offset=&limit=`, max 10 per call, `?date=YYYY-MM-DD` to re-run a
  day). The workflow loops through `next_offset` and fails the run if any send
  failed. A failed batch is retried whole, so a retry can re-email addresses
  that already got theirs before the timeout. Check the send log before re-running.
- Log: `daily_report_sends` (one row per store per recipient per attempt, kind
  `daily` or `test`), shown as "Last sends" on the store page. Migration
  `supabase/migrations/20261101_daily_sales_report.sql` (creates the settings
  table, backfills one row per store, creates the log) must be applied before
  the first run.
- Settings writes go through `PUT /api/stores/[storeId]/daily-report` (admin
  check, then the service role). Missing settings row = off.

## Follow-ups checklist (admin)

`/admin/followups` (Operations → Follow-ups, admins only) is the monthly checklist
of consignment follow-ups. Default month is last month (Malaysia time).

- **Rows:** every active, non-test XCMS store, plus every "extra store" (a store
  that is not in XCMS, added with **+ Add store**). **Hide** keeps a store's past
  ticks; **Restore** brings it back from the bottom of the page.
- **Sales Report, Invoice and Payment are automatic for XCMS stores** and cannot
  be ticked by hand, only noted: Sales Report = a sale keyed in that month
  (`sales.sale_date`); Invoice = a `commission_periods` row for that month;
  Payment = that invoice is `paid` (a receipt that is uploaded but not paid shows
  "receipt uploaded, awaiting review"; a rejected one shows "receipt rejected").
- **Restock is ticked by hand for every store**, XCMS stores included. It is no
  longer read from delivery orders. Each tick is recorded like an extra-store tick.
- **Extra store boxes are ticked by hand.** Every tick, untick and note is a row
  in `followup_log` with who did it (the "Working as" name, shared with
  Onboarding) and when. The log is append-only and each row is a snapshot of the
  cell, so the newest row is its current state. Open a cell (the note icon) to
  see its history.
- **Still to follow up** shows only rows with a box not ticked. The counts at the
  top are how many rows still need each column.
- Rules: `lib/followups/build.ts` (auto rules and assembly) and `lib/followups/entry.ts`
  (what one save writes). Pinned by `npx tsx scripts/test-followups.ts`.
- Migration `supabase/migrations/20261102_followups.sql` creates
  `followup_extra_stores`, `followup_extra_store_history` and `followup_log`.
  It must be applied before the page works.
- Migration `supabase/migrations/20261103_followup_restock_manual.sql` widens the
  `followup_log` shape rule so XCMS restock rows can be ticked. Apply after `20261102`.
- APIs: `GET /api/followups?month=YYYY-MM`, `POST /api/followups/entries`,
  `POST /api/followups/extra-stores`, `PATCH /api/followups/extra-stores/:id`.

## Barcode scanning (store app + admin)

- **Record a Sale** (`/store/record-sale`): the **Scan** button opens the rear
  camera (iPhone Safari and Android Chrome, via ZXing). Each scan adds 1 pair of
  that product, only if the store carries it in stock. Scanning the same pair
  again adds another. Unknown codes and products the store does not carry are
  reported, and the staff member picks the product manually. The staff picker
  rule is unchanged: Confirm Order still asks who keyed in the sale.
- **Matching** lives only in `lib/barcode/normalize.ts`. A 13-digit code starting
  with 0 is the same as the 12-digit UPC-A (`0726529949100` = `726529949100`).
  Pinned by `npx tsx scripts/test-barcode.ts`.
- **Admin → Products**: the **Missing barcode** filter lists products with no
  barcode. **Scan to set barcode** (row icon, or the button in the product form)
  saves the code straight after one read. A code another product already has
  shows a warning; "Save anyway" is recorded.
- Barcodes are no longer typed in the product form. Every change goes through
  `POST /api/products/[productId]/barcode` and the `set_product_barcode()`
  function, which writes `product_barcode_log` (who, when, old and new code,
  any override) in the same transaction.
- Migration `supabase/migrations/20261104_product_barcode_log.sql` creates the
  log and the function. It must be applied before "Scan to set barcode" works.
- Camera access needs HTTPS (production is fine). If the camera is blocked, the
  scanner offers "Type code instead".

## HR (claims, leave, MC, late penalties)

Staff = the Xocks team list (`xocks_team_members`). Staff never use an XCMS
account for HR; they use the **staff link `/hr`**.

- **Staff link `/hr`** (public path, skipped by `proxy.ts` like `/gang`):
  1. Shared link password → cookie `xcms_hr_gate` (30 days). Stored only as
     a scrypt hash in `hr_secrets` (server-only table: RLS on, no policies);
     changed from HR Admin → Report & settings (never in git). Missing = link locked.
  2. Pick your name + personal 4–6 digit PIN (`xocks_team_members.hr_pin_hash`)
     → cookie `xcms_hr_member` (12 h). First visit (or after an admin reset)
     the person creates their PIN. New people add name + PIN themselves.
  Cookies are HMAC-signed (key from `HR_PORTAL_SECRET`, else derived from
  `SUPABASE_SERVICE_ROLE_KEY`) and carry a fingerprint of the hash they were
  issued against: changing the link password or resetting a PIN signs those
  devices out. Wrong tries are capped via `rate_limit_attempts` (password 10
  per IP / 15 min; PIN 5 per person / 15 min). Code: `lib/hr/portal-session.ts`,
  pinned by `npx tsx scripts/test-hr-portal-session.ts`; routes `/api/hr-portal/*`.
  Staff only ever see and cancel their own records; the person always comes
  from the PIN session, never the request body.
- **HR Admin** `/admin/hr/manage` (**wayne@xocks.co only**: super_admin AND on the email list in `lib/hr/admins.ts`; checked in `lib/hr/access.ts` for every `/api/hr/*` route):
  approve/reject, mark claims paid, log late penalties (manual, default
  `hr_late_penalty_default`), PIN status + reset, per-person entitlements
  (`annual_leave_days`, `mc_days`), public holidays, link password, settings,
  and the **Activity log**.
- **Leave entitlements = Employment Act 1955 minimums from `join_date`**
  (`statutoryEntitlements` in `lib/hr/rules.ts`): annual 8/12/16 days and MC
  14/18/22 for under 2 / 2–5 / 5+ completed years. Annual leave is pro-rated by
  completed months in the joining year (s.60E(1A): ≥ half a day rounds up) and
  switches tier from the month the anniversary is reached; MC is not
  pro-rated and uses the highest tier reached that year. Staff give their join
  date when creating a PIN / adding their name, or once via a prompt; after
  that only the admin can change it (logged). `custom_entitlement` = use the
  typed `annual_leave_days` / `mc_days` instead — the API refuses numbers below
  the statutory minimum. No join date yet → typed numbers (defaults 8/14).
  Hospitalisation leave (s.60F, 60 days) is not modelled.
- **Replacement leave**: staff log rest-day / public-holiday work
  (`hr_rest_day_work`, the API decides the day kind from `hr_work_days` and
  holidays and refuses normal working days); each approved row earns 1 or 0.5
  days. Leave type `replacement` draws on it (all-time balance, no expiry),
  and the API refuses more than the remaining balance.
- **Lockdown (migration 20261107)**: no HR table has a read policy; RLS on
  and revoked from anon/authenticated, so ops_manager and store logins can't
  read HR data even directly. Every read/write goes through the API with the
  service role after the HR-admin or PIN check. PIN hashes live in
  `hr_member_pins`; HR settings (`hr_report_email`, `hr_late_penalty_default`,
  `hr_work_days`) and the link password hash live in `hr_secrets` — not in
  `public.settings`, which every login can read and ops can write.
- **Activity log** `hr_audit_log` (`lib/hr/audit.ts`): every link unlock,
  wrong password/PIN, sign-in, submission, cancel and admin change, with
  actor, IP and device. Admin actions done *to* a person carry
  `details.for_member_id`, so filtering by person shows both.
- **Rules** `lib/hr/rules.ts` (pure; `npx tsx scripts/test-hr-rules.ts`):
  leave days = working days (`hr_work_days`, ISO 1–7) minus
  `hr_public_holidays`; half day = 0.5. `days` is stored at submission, so
  adding a holiday later doesn't change old requests. Balances are per
  calendar year; emergency leave uses annual entitlement; approved + pending
  are both deducted from "left".
- **Files**: private bucket `hr-documents`, path `{member_id}/…`, uploaded via
  signed URL (`/api/hr-portal/upload-url`), streamed by
  `/api/hr-portal/requests/[kind]/[id]/file` (own files) and
  `/api/hr/requests/[kind]/[id]/file` (admin).
- **Monthly report**: `.github/workflows/hr-report.yml` → `/api/cron/hr-report`
  on the 1st at 10:00 MYT for the previous month: HTML summary + Excel
  (Summary, Claims, Leave & MC, Penalties) to `hr_report_email`. HR Admin →
  Report & settings has Download Excel and "Email it now".
- **Google Drive copies** (`lib/hr/drive.ts`): on approval, the receipt / MC
  slip is also uploaded to `Xocks HR Receipts / YYYY-MM / Name /` and
  `drive_url` saved on the row (shown as "Drive" links and in the Excel). The
  Supabase copy stays the source of truth; a failed Drive copy never blocks the
  approval — "Copy N waiting files now" (HR Admin → Report & settings) retries.
  Setup: Vercel env `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET`
  (OAuth Web client, redirect URI `https://consignmentportal.vercel.app/api/hr/drive/callback`,
  consent screen **published to Production** or Google expires the token in 7 days),
  then "Connect Google Drive". Scope `drive.file` = only files the app made.
  Google's Allow screen has a tickbox per permission: if the Drive box is left
  unticked the callback refuses the connection (`drive-box-not-ticked`).
  "Test" (next to Disconnect) writes a note into the root folder to prove the
  connection works end to end.
  Refresh token, account email and root folder id live in `hr_secrets`.
  **Status (2 Nov 2026): set up and connected** — Google Cloud project
  `xocks-hr` under waynelww2000@gmail.com (consent screen "Xocks HR", In
  production, client "XCMS"), folder My Drive / Xocks HR Receipts.
- Migrations: `supabase/migrations/20261102_hr_module.sql`, then
  `20261105_hr_drive_secrets.sql` (hr_secrets, moves the link password hash
  out of `settings`, Drive columns), then `20261106_hr_join_date_replacement.sql`
  (join_date, custom_entitlement, hr_rest_day_work, leave type replacement).

## Event POS and Event Targets (booth events)

Booth events sell on the **Event POS** (`/pos/[eventId]`), a phone-only page
that replaces Shopify POS at events. It sells **only from the event's own XCMS
stock location** (`events.stock_location_id`, filled by "Add stock to event"),
never from Shopify stock. Migration: `supabase/migrations/20261127_event_pos.sql`.

- **Event stock is separate from Office stock.** Office in XCMS is overwritten
  hourly by the Shopify HQ sync, so events never move stock to or from Office.
  Ledger rows (`stock_transfers`) for an event location:
  - **Add stock to event** (`POST /api/events/[id]/checkout`; list filled by search or the
    stock list reader, see "Stock list reader"): from = NULL,
    to = event, reason `Event stock added: <event>`. Office is not checked.
  - **Remove stock from event** (`POST /api/events/[id]/return`, corrections):
    from = event, to = NULL, reason `Event stock removed: <event>`; never below 0.
  - **Close**: sold above POS → `Sold at event (outside POS): …`; then
    everything left in the event location is zeroed with
    `Event closed — returned: <event>` (to = NULL). The admin's Returned
    figures are kept per SKU in `event_close_counts` (expected left, typed
    returned, variance, closed_by, closed_at; migration
    `20261127_event_close_counts.sql`), saved before any stock moves — if the
    table is missing the close is refused with nothing changed. The closed
    event page shows "Counted back" and Variance from it.
    Returned stock is **not** added to Office — update Office in Shopify.
  - Add/remove return `done` (product ids applied) so a partly failed batch
    is never applied twice on retry; close checks all quantities before writing.
  - Per-SKU Added / Sold (POS) / Removed-Returned / Left come only from the
    event location and its ledger (`lib/events/stock-ledger.ts`, which also
    reads old `Event checkout:` / `Partial return:` / `Event return:` rows).

- **Targets live on the event.** The Event Target Calculator is the "Targets"
  section of each event page (`components/events/target-calculator.tsx`, maths
  unchanged in `lib/events/target-calc.ts`), saved with `event_targets.event_id`
  (one per event); name + start date come from the event. Day row N = start
  date + N−1 days (that's how a sale's date finds its tiers). Global settings
  are the **Target settings** button on the Events list (admin and ops manager),
  including `profit_unlock_amount` (default RM1,000). `/admin/events/targets`
  redirects to `/admin/events`; old unlinked targets show under "Unlinked
  targets" with "Link to event".
- **Part-timers** (`pos_staff`, one per person, reused across events;
  `event_staff` links them to an event, `hidden` = off the POS but sales kept).
  PIN hashes are in `pos_staff_pins` (server-only like `hr_member_pins`). A
  blank PIN is generated and shown once. Remove only with no sales on the event.
- **POS link**: public path (skipped by `proxy.ts`), all data via
  `/api/pos/[eventId]/*`, which checks the signed cookie `xcms_pos_<event>`
  (`lib/pos/session.ts`; event + person + PIN fingerprint, 16 h). Works only
  while the event is `active`. 5 wrong PINs → that person locked 5 minutes
  (`rate_limit_attempts`, keyed by person, not IP). Barcode scan reuses the
  ZXing scanner (works on iPhone Safari too).
- **Catalogue rules** (`lib/pos/catalog.ts`): Special Patches Series never shows;
  add-ons = patches, tote bags, boxes (not pairs); "Design" = category `design`;
  chips Ankle / Half / Crew / No Show / Kids follow the product category; Kids (RM11.99)
  and No Show (RM13.99) are pairs for every discount, and "RM11.99 per pair" (RM2 off
  RM13.99 pairs) never applies to RM11.99 Kids pairs;
  "FREE 6 / 10 Patches" are POS items at RM0 recorded on the RM4 patch product
  (SKU `Patches`) as 6 / 10 patches.
- **Patches have no event stock** (too many to count). "(RM4) Per Patches",
  "FREE 6 Patches" and "FREE 10 Patches" are always in the POS Add-ons tab for
  every active event, whatever the event stock: no "N left", never greyed out,
  no stock check, and no stock taken from any location. Socks keep the strict
  event-stock check. Every patch line is still written to `pos_sale_items`
  (RM4 = qty sold; FREE 6 / 10 = `stock_qty` 6 / 10 at RM0). "Free 1 Set
  Patch" (RM8 off = 2 RM4 patches) works off the RM4 patch item as before.
  Rule: `isPatchSku` in `lib/pos/catalog.ts`; SQL: migration
  `20261128_event_pos_patches_no_stock.sql` (`pos_record_sale` /
  `pos_void_sale` skip the stock check, `location_stock` and `stock_transfers`
  for patch lines). **Apply that migration before deploying this code**, or
  patch sales fail with "Not enough stock for Patches".
- Patches are never event stock: not in the Add / Remove stock reader or search
  (the API refuses them too), not in the event's stock table, not in the close
  Returned counts, and close leaves any old patch stock row untouched.
- **Patches given** card on the event page: RM4 patches sold, free patches
  (FREE 6 / 10) and the total, per day and for the whole event, from POS sales
  (voided excluded), to plan how many to bring next time (`lib/pos/patches.ts`).
- **POS sales section, day filter** (event page, admin and ops manager only: the
  `/api/events/[id]/pos-sales` API is gated by `requireEventsAccess`). Chips at the top:
  **All days** (= whole event, default) plus one per `pos_sales.event_day` that has non-voided
  sales (so Today and Yesterday are their own chips). The chip drives the summary card
  (total, sales, pairs, patches, QR / Card / **Cash to count**, discounts, last sale), the
  part-timer table and the sales list. Table columns: **Joined** (first sign-in that day
  from `pos_event_signins`; whole event = earliest – latest join; with no sign-in record
  it is the first sale of the day, marked "(first sale)"), **Hours on** (today only: now −
  first join), **Days**, Sales, Pairs, Total, **Avg / day**, **Best day**, Bonus-eligible,
  Tier, **Bonus earned**. A **MVP** badge marks the MVP. The sales list is collapsed:
  "Sales (N)" opens it, showing the latest 20 with "Show more" adding 20 at a time.
  Filters apply to all of it. CSV exports exactly what the list shows (voided rows marked).
  All worked out in the browser (`lib/pos/sales-summary.ts`, `lib/pos/event-people.ts`,
  pinned in `scripts/test-pos.ts`). The Event summary card (profit, bonuses unlocked,
  MVP line) stays whole-event.
- **MVP** (admin only, `lib/pos/mvp.ts`): one per event, **RM100** award. The part-timer
  with the highest average sales per day, among those who worked at least 2 days (days
  worked = days with a live sale). Ties: higher total, then name. Shown on the Event
  summary and as a badge. The RM100 is not added to "Bonus earned" (it is a separate award).
- **Sign-in log** (migration `20261217_pos_event_signins.sql` — **not applied yet**; apply
  after the operator's OK, before deploying the code that reads it). `pos_event_signins`
  (event, part-timer, Malaysia day, `first_at`, `last_at`), written by `pos_record_signin`
  on every successful till sign-in (first sign-in kept, last moved on). Service role only.
  If the table is missing, the admin page shows first sales instead and says so.
- **Costs check** (admin target calculator, `lib/pos/goal.ts` → `costLines`): "Sales needed
  to cover costs" = `fixed_cost` (includes part-timer pay); "Sales needed to unlock bonuses"
  = `fixed_cost + profit_unlock_amount`. KL Bike: RM3,260 and RM4,260.
- **Discounts** (`pos_discounts`, `lib/pos/discounts.ts`): rules, not RM amounts;
  one per sale; cheapest pairs go free; % applies after free pairs; a discount
  that stops qualifying is dropped with a note. `event_id` NULL = global (seeded
  list). Pinned by `npx tsx scripts/test-pos.ts`.
- **Sales** are written only by the SQL function `pos_record_sale` (one
  transaction, event row locked): idempotency key, stock check at the event
  location, `sale_no` per event, `pos_sales` + `pos_sale_items`, stock out with
  ledger reason `Event POS sale: <event> #<n>`. Prices and discount are
  recalculated by the API first. **Void** (admin, event page) = `pos_void_sale`:
  stock back (`Event POS void: …`), audit row in `pos_sale_audit`.
- **Bonus**: event profit = POS sales (not voided, after discounts) − the
  target's `fixed_cost` (sock cost not included). Until profit reaches
  `profit_unlock_amount`, sales don't count; the crossing sale counts only the
  part above the line. Stored per sale in `bonus_eligible_amount` (in sale
  order); recalculated by `pos_recalc_bonus` after a void, a target save/delete
  or a settings change. Tiers: that day's per-person tier 1/2/3, highest hit
  only, bonus from settings (RM20 / RM50 / RM100 per person per day — unchanged).
  No target saved = bonuses off.
  **Team goal** = `fixed_cost + profit_unlock_amount` (`lib/pos/goal.ts`, the same
  threshold `eligibleAmounts` uses). It is the only money figure a part-timer sees
  besides their own sales and bonus tiers: the amount and whether it is reached
  (`team_goal` in `/me` and `/team`). Bonus tiers and pay are unchanged: only
  `bonus_eligible_amount` counts toward tiers and bonus, so before the goal is hit
  nothing counts and no tier is earned.
  **Part-timers never see event profit, fixed cost, the unlock amount, costs or
  anything about the MVP** — the APIs return no such field (the day rows carry only
  the part-timer's own sales, bonus-counted amount, tier and bonus), and
  `scripts/test-pos.ts` fails if a PT route names one (`FORBIDDEN_PT_KEYS`,
  `lib/pos/pt-views.ts`).
- **Part-timer screens** (header: ⚠️ Damaged, 🧾 Me, 🏆 Team; `/me` and `/team`
  APIs, `lib/pos/pt-views.ts`):
  - **Me** (one tab, phone-first): today's total (tap for Cash / Card / QR),
    pairs and discounts; then **one bar** for the chosen day (default today). The
    bar's fill is the part-timer's **total sales that day**, so it moves with every
    sale. Before the team goal is hit the fill stops at the first tier line. After
    the goal it follows total sales. The **You** marker sits at the end of the fill.
    Tier markers (RM20 / RM50 / RM100) light up, and the fill takes that tier's
    colour, only when that day's `bonus_eligible_amount` reaches the tier, never
    from total sales. The bar has no text. Then **Days so far**: date, sales, tier
    (from bonus-counted sales), bonus; tap a day to show its bar. Then today's
    sales list.
  - **Team**: the leaderboard with names and sales, switch **Today / Whole event**.
    Columns: rank, name, sales, days worked, average per day; team total on top.
  - **Team goal line** (Me and Team): "Team goal RM4,260 · RM … to go", or
    "Reached ✓". Amount only, never the fixed cost or profit. It is the only line
    of text about the goal; bonus status is not labelled on the till.
  - **Preview before the start date**: sign-in and browsing work; selling is locked
    with the banner "Selling opens on Fri 18 Dec". The sale API refuses too
    (`SELLING_NOT_OPEN`, `lib/pos/selling.ts`).
  - Only the signed-in part-timer's own sales are in `/my-sales` (filter by the
    session's staff id, never a request parameter). Amounts wrap, never "…".
- **Products sold** (admin event page, super_admin / ops_manager only — data
  from the admin `pos-sales` API): non-voided `pos_sale_items` grouped by type,
  rule only in `lib/pos/products-sold.ts` (pinned in `scripts/test-pos.ts`).
  Order: SKU "Patches" → Patches (RM4) / FREE 6 / FREE 10 (checked first: the
  patch product's category is "ankle"); a whole A/H/C/V/K code (`parseCutCode`
  in `lib/products/cut.ts`, codes only — category never makes a cut, since
  hundreds of word-SKU products carry category "ankle"); category `design` →
  Design; else Other (listed by product name). Items = line qty; gross = qty ×
  unit price **before discounts** (the note under the table shows the filter's
  discounts so gross − discounts = Sales total). Colours merge by SKU (a collab
  A55 counts with Plain A55). Follows the Sales day chip (shared state). UI only.
  Under it, **Combos & discounts used** (`summariseDiscounts`, same file): one
  row per `pos_sales.discount_label` (times used = sales, total discount RM),
  plus "No discount", voided excluded, same day filter; its total always equals
  the discount note above it.
- **Closing an event that used the POS**: Sold is pre-filled from POS sales
  (already out of event stock); only a number above it is deducted as
  "Sold at event (outside POS)".

- **Damaged-sock write-offs (event POS)** — migration
  `20261209_event_pos_writeoffs.sql` (**not applied**; apply after
  `20261128_event_pos_patches_no_stock.sql`, before deploying the code).
  - **Not a sale:** no money. Never in `pos_sales`, POS totals, cash/card/QR,
    bonus, profit, targets, products sold or discount reports. Socks only;
    patches stay untracked (the Patches SKU is refused with `NOT_EVENT_STOCK`).
  - **PT:** header button "⚠️ Damaged" on `/pos/[eventId]` (signed-in PT).
    Photo tiles of the event's socks (no numbers), qty (default 1), reason
    (Failed patch / Damaged / defect / Other — Other needs a note), required
    camera photo compressed on the phone. **Needs a connection** (no offline
    queue at events); offline it says so and saves nothing. Short stock reads
    "Not enough stock", never a number. Route `POST /api/pos/[eventId]/writeoff`.
  - **Stock:** `pos_record_writeoff` (one transaction, idempotent on `client_id`,
    event row locked): takes from the event's stock location, ledger row
    event → NULL, reason `Event write-off: <reason>`. Stamped with the PT and the
    event day (Malaysia date). Office is never touched. The close screen's
    expected-left is the location quantity, so write-offs are already in it.
    The event page stock table shows them under "Removed / Returned / Written off"
    (`writtenOff` in `lib/events/stock-ledger.ts`, `quantity_written_off`).
  - **Admin (event page → "Write-offs (damaged socks)"):** photo (signed URL,
    click to enlarge), date/time, PT, event day, SKU, qty, reason/note; totals by
    PT; CSV (`/api/events/[eventId]/writeoffs?format=csv`). **Void** (active event
    only, reason required): `pos_void_writeoff` puts the pairs back into the event
    location, ledger NULL → event `Event write-off void: <reason>`; the row stays,
    marked voided, and leaves totals and flags.
  - **Flag:** a PT with more than N write-offs in one event day (setting
    `settings.pos_writeoff_flag_threshold`, default 2, editable on the section;
    applies to all events). Shown on the section and on each row.
  - **Photos:** private bucket `pos-event-photos` (jpeg/png/webp, 2 MB; the server
    also caps at 1.5 MB and sniffs the file type). Path `writeoffs/<eventId>/<client_id>`.
    Service role only; admins see 10-minute signed URLs. PTs can't list or open photos.
  - **Errors** (`posDbError`): `WRITEOFF_SHORT`, `NOT_EVENT_STOCK`, `BAD_REASON`,
    `NOTE_REQUIRED`, `PHOTO_REQUIRED`, `BAD_QTY`, `REASON_REQUIRED`,
    `WRITEOFF_NOT_FOUND`, `WRITEOFF_VOIDED`. Pure rules in `lib/pos/writeoffs.ts`,
    pinned in `scripts/test-pos.ts`.

## Kiosks (Central Market, Sunway Pyramid)

The kiosk module (code name **CM**, from Central Market, its first kiosk) runs every kiosk on
the XCMS till: Central Market (live 29 Dec 2026) and Sunway Pyramid (pushcart, from 1 Jan
2027). See "Kiosks: one code path" below for what is shared and what is per kiosk. The rest of
this section describes Central Market; the same holds for every kiosk unless it says otherwise.

Central Market is its **own module**. It shares nothing with events except the
stock location machinery. Nothing lives under Events. Event reports, targets,
bonuses and products-sold never read CM data, and CM never reads event data.

- **Isolation (hard rule):** CM never reads or writes `pos_sales`, `pos_sale_items`,
  `pos_staff`, `pos_staff_pins`, `event_staff`, `pos_discounts` or event targets.
  Its tables all start `cm_`. Event files are not edited for CM; CM copies the
  event POS UI and imports only pure helpers (`lib/pos/catalog.ts`,
  `lib/pos/discounts.ts`, `lib/shopify/catalogue-source.ts`).
- **Where it lives:** admin sidebar "Central Market" (`/admin/central-market`:
  Overview, Shifts, Variance, Stock, Write-offs, Exchanges, Restock counts, Parked sync, Settings); PT POS at the public route `/cm`
  (PIN login, `proxy.ts` public path). PT APIs: `/api/cm/*`. The device cookie
  `xcms_cm` holds up to **3 signed-in PTs** (`lib/cm/session.ts`); each PT's
  entry is tied to their PIN, so an admin PIN reset signs them out everywhere.
  Admin APIs: `/api/admin/cm/*` (super_admin + ops_manager).
- **Routes (PT):** `login` (adds a PT to the device), `logout` (one PT; a helper
  leaves the shift with no count; the owner of the open shift is refused until
  the handover is done), `shift/open` (first shift of the day only),
  `shift/handover` (end of day only: no incoming PT), `handover/start|status|cancel|info|join|check|recount`
  (QR + spot-check handover, see Shifts), `sales`, `sales/[id]/void`, `refills`,
  `state`, `catalog`, `writeoffs`, `exchanges`, `incoming`, `incoming/events`. `sales`, `void`, `refills`,
  `writeoffs`, `exchanges` and `incoming` require the acting `staff_id`.
  The old `shift/start` and `shift/end` routes are removed.
- **Migration:** `supabase/migrations/20261208_central_market.sql` (applied on XCMS).
  Every write goes through the `cm_` SQL functions (`cm_open_shift`,
  `cm_handover`, `cm_leave_shift`, `cm_apply_counts`, `cm_record_sale`,
  `cm_void_sale`, `cm_refill`, `cm_admin_adjust`, `cm_confirm_opening`), each one
  transaction with row locks, and idempotent on `client_id`.

### Kiosks: one code path for Central Market, Sunway Pyramid and any later kiosk

Since `20261231_cm_kiosks.sql`, the CM module runs **every** XCMS-till kiosk. There is one
code path: a fix lands once for all kiosks. "CM" in table and function names means the module,
not only Central Market.

| Kiosk | `cm_kiosks.code` | Till | Admin | Stock location | Till start (PT pay) |
|---|---|---|---|---|---|
| Central Market | `cm` | `/cm` | `/admin/central-market` | the CM location (`204fd1da-…`) | `CM_TILL_START` 2026-12-29 (Shopify POS before) |
| Sunway Pyramid (pushcart) | `sunway` | `/sunway` | `/admin/sunway` | new "Sunway Pyramid (Pushcart)" | 2027-01-01 (XCMS till only, no Shopify) |

- **Shared by every kiosk** (no `kiosk_id`): PTs and PINs (`cm_staff`, `cm_staff_pins`; one
  PIN works at any kiosk), prices, discounts (`cm_discounts`) and the Xocks Card, the SKU
  eligibility rule (`cm_is_eligible`), the PT pay rules (RM10/h, the shifts, tiers, Thu–Wed
  week) and the pay week itself (`cm_pay_weeks`: one payout per PT per week). The two flag
  thresholds stay in `cm_settings`.
- **Per kiosk** (`kiosk_id NOT NULL`, backfilled to `cm`): stock location, zones and test
  zones, float, par, go-live opening count, test baseline, till start (all in `cm_kiosks`), and
  every record: shifts, sales, voids, refills, write-offs, exchanges, restock counts,
  adjustments, flags, handovers/QR tokens, start checks, shift counts, parked items and opening
  drafts. Reports, shift reports, WhatsApp texts ("Closing Sunway Pyramid", "Handover Sunway
  Pyramid") and CSVs are per kiosk. "One open shift" and "first shift of the day" are per kiosk.
- **On-list SKUs:** Sunway started as a copy of CM's active list at 0 stock with CM's default
  par. After that each kiosk turns SKUs on and off on its own.
- **`cm_settings`** is left in place and is no longer read for location, float, par or the
  baseline (they moved to `cm_kiosks`). Don't edit those columns: they change nothing.
- **SQL:** every `cm_` till function takes the kiosk (`p_kiosk UUID`, first argument) or reads it
  from its shift or row, and raises `CM:KIOSK_MISMATCH` when a shift, sale, token or record
  belongs to another kiosk. A PT can't be on an open shift at two kiosks at once:
  `cm_open_shift`, `cm_handover` and `cm_handover_join` (the incoming PT) raise
  `CM:OPEN_AT_OTHER_KIOSK:<kiosk name>`, shown on the till in BM and
  EN ("still on a shift at Central Market"). `cm_location_sync` maps a change on **any** kiosk
  location to that kiosk's BACK. `cm_test_reset()` resets the test data of **all** kiosks.
  `transfer-stock` "BACK only" applies to every kiosk location. Unchanged signatures:
  `cm_test_reset()`, `cm_pay_save_week`.
- **Picking the kiosk (server):** the till sends header `x-cm-kiosk: <code>` with every
  `/api/cm/*` call; admin pages call `/api/admin/cm/*?kiosk=<code>`. `?kiosk=` wins over the
  header. **Neither given = `cm`**, so old phones, old links and old offline items keep working
  as Central Market. An unknown code is refused (404 "Unknown kiosk."), never treated as `cm`. `lib/cm/kiosk-db.ts`
  resolves it to the `cm_kiosks` row.
- **Per kiosk on the phone:** cookie `xcms_cm` (Central Market, unchanged) or `xcms_cm_<code>`
  (`xcms_cm_sunway`), and IndexedDB `xcms-cm-pos` (unchanged) or `xcms-cm-pos-<code>`. Each
  offline item carries its kiosk; an item queued before kiosks existed has none and syncs as `cm`.
  So CM phones need nothing after the deploy.
- **PT pay:** each kiosk's lines come from its own till (CM: Shopify before 29 Dec, XCMS after;
  Sunway: XCMS only). A PT's week holds lines from both kiosks, each labelled `CM` / `Sunway`;
  one payout per PT. The roster is per kiosk; approving a week approves both. Flag
  `two_kiosks` = a PT rostered at two kiosks on the same shift. The Faiz sheet keeps the one CM
  PT tab: Sunway shifts go below the weekly summary in O–R as `Sunway · Thu 1/1 · Morning`, and
  the PT's summary R adds them (`lib/cm/pt-pay-sheet.ts`). The cron is unchanged (it only drafts).
- **Sunway go-live opening:** a PT does the blind count at `/sunway`, or an admin uses
  Sunway Pyramid → Settings → **Go-live opening count**: paste SKU + qty into Display or Back
  (every other listed SKU is set to 0), Preview, then Confirm. Runs once, same rules as CM.
- **Not for kiosks:** no Shopify POS at Sunway; kiosks never touch event POS or event tables,
  Office (HQ) stock, or customer messages.
- **Routes:** `/cm` and `/admin/central-market` are Central Market's own routes. Every other
  kiosk is served by the shared dynamic routes `app/[till]` (till, QR handover) and
  `app/(admin)/admin/[kiosk]` (each page re-exports the Central Market page); both 404 for a
  segment that isn't a kiosk. The admin sidebar has one section per kiosk and the titles read
  "Sunway Pyramid · Shifts" etc. `proxy.ts` makes every kiosk till path public (`isTillPath`).

**Adding a third kiosk** (no new code path):
1. A migration that inserts its `stock_locations` row and its `cm_kiosks` row (code, name,
   location, float, par, `till_start`) and its zones and test zones (copy the pattern in
   `20261231_cm_kiosks.sql` step 2–3: CM's active list at 0 stock). Operator's OK, after hours.
2. One entry in `KIOSKS` in `lib/cm/kiosks.ts` (code, name, short label, till and admin
   segments). The till route, admin pages, sidebar section, titles and public path follow from it.
3. Run the kiosk tests below. If the PT pay sheet needs it, the new kiosk's lines already go
   below the summary with its short label.

**Tests for kiosk changes:** `npx tsx scripts/test-cm-kiosks.ts` (unit),
`scripts/test-cm-kiosks-migration.sh` (applies the migration to a scratch copy and checks CM is
unchanged), `scripts/test-cm-sql-scenarios.sh`, `npx tsx scripts/test-cm-opening-db.ts`,
`npx tsx scripts/test-cm-kiosks-http.ts` (isolation over HTTP), and the E2E
`scripts/e2e/cm-kiosks/run.mjs` (both tills, cross-kiosk refusal, offline at `/sunway`, every
admin page of both kiosks at 1280 and 390). All run on the local stack only.

**Sell screen shows only what the kiosk holds (1 Jan 2027).** The till's sell tiles are the kiosk's on-list SKUs with Display + Back > 0, plus patches (`ptSellTiles` in `lib/cm/pt-view.ts`, used by `/api/cm/catalog`). A listed SKU at 0/0 is left off the sell screen (and off scan matches) and comes back by itself once stock lands (restock count, Add stock). Display 0 with Back stock still shows, greyed (needs a refill). Counts, restock and the SKU list still use every on-list SKU. The Refill screen lists only SKUs below par that have pairs in BACK to move; a colour at 0/0 that is physically there comes in through Restock count (source Other) first.

### Gift set (Sunway)

A trial to lift the average sale at Sunway Pyramid (`20261231_cm_kiosks_gift_set.sql`). Decided
by Vaernand.

- **What a set is:** RM29 = 1 pair of socks (any on-list pair SKU of the kiosk: Ankle, Half,
  Crew, Kids, No Show) + gift box + card + 1 patch. Box and card are packaging: no designs on
  the till and **not stock**. The patch is **automatic**: the PT never types or picks it. Each
  set gets one line of the till's unlimited Patches item (the PATCHES product, the same one the
  normal sell screen uses) at RM0; the customer chooses the physical patch from the board and
  the till does not record the design. A 2nd pair in the same box is an
  ordinary loose sock line at the normal price (the PT scans it as a normal sale item).
- **Price:** every 3 sets in one sale cost RM69 (3 = RM69, 4 = RM98, 5 = RM127, 6 = RM138).
  Automatic, the PT picks nothing. Computed on the server (`priceSale` in `lib/cm/pricing.ts`,
  in sen) and checked again in `cm_record_sale`; the phone never sends a price.
- **Discounts:** the till's one-discount-per-sale applies to the **loose** items only. A set's
  pair and patch never count towards a discount (pairs needed, bundle, free cheapest,
  `addon_free` patches, min spend) and never get one. The Xocks Card also applies to the loose
  items only. Sale money: `subtotal` = loose + sets × price; `discount_amount` = the loose
  discount; `gift_set_saving` = the 3-for saving; `total` = subtotal − discount − saving.
- **Till (`/sunway`):** the **Gift set (RM29)** tile on Sell opens a sheet ("Includes gift box,
  card and 1 patch"): scan (camera) or search the pair (on-list pairs only, out-of-stock greyed),
  then **Add to cart**. There is no patch step. The cart shows `Gift set · H26 + 1 patch · RM29`
  with Remove, and from 3 sets the line `3 gift sets RM69 −RM18`. Pay with cash, card or QR as
  usual; offline sales queue as usual.
- **Stock:** the set's pair comes off the kiosk's DISPLAY exactly like a sale (same ledger line
  "<kiosk> sale (display)", same offline shortfall flag). The patch is unlimited (no stock), as
  today. **Void** puts the pairs back like any void. **Exchange:** the set's pair is exchanged
  like any pair (no money).
- **Records:** each set is two `cm_sale_items` rows with the same `gift_set_no` (1, 2, …):
  kind `gift_pair` (the pair, `unit_price` = set price, `is_pair` true) and kind `gift_patch`
  (the PATCHES product's id and SKU, qty 1, name `Patch (gift set)`, price 0). The till sends
  only the pair; the server adds the patch line. A `patch` field from an older queued sale is
  ignored. `cm_sales.gift_sets`,
  `gift_set_total` (paid for the sets after the 3-for) and `gift_set_saving`.
- **Reports:** Overview "Gift sets sold today" (count + RM, not voided); Shifts: a Gift sets
  column, a per-day line and the Sales CSV (`gift_sets`, `gift_set_total`, `gift_set_saving`, and
  items as `Gift set 1 · H26 + 1 patch`); shift detail stat, item list and CSV. Cash
  expected and PT pay commission include sets (they are part of the sale total). The cash
  WhatsApp message adds `Gift sets: N` (closing: the day; handover: the shift) at a kiosk with
  gift sets on; Central Market's text is unchanged.
- **Config (per kiosk, `cm_kiosks`):** `gift_set_enabled` (Sunway on, CM off),
  `gift_set_price` (29), `gift_set_bundle_price` (69, must be ≤ 3 × price). Change them in
  **Sunway Pyramid → Settings → Gift set**, no build. The column `gift_set_patches` (a patch
  design list, added by the migration) is **unused**: the code never reads or writes it, and it
  stays in the database only because the migration was already written; ignore it.
  A kiosk with gift sets off shows no tile, and the server refuses a gift set line with
  `CM:GIFT_SET_OFF` (403, "Gift set tak dijual di kiosk ini. / Gift sets are not sold at this
  kiosk."). A tampered set (wrong price, patch priced, set numbers) is `CM:GIFT_SET_INVALID`.
- **Switching it on for another kiosk:** tick **Gift set on** in that kiosk's Settings → Gift
  set (and check the prices). Nothing else.
- **No tile?** The tile also needs the till's PATCHES product (an unlimited patch SKU in the
  catalogue); without it the catalogue hides the tile, because the sale could not record the patch.
- **Careful:** a sale queued offline with gift sets is refused on sync (parked) if the admin
  switched gift sets off or changed the price before it synced. Change the price after closing.
- **Tests:** `npx tsx scripts/test-cm-gift-set.ts` (pricing), `npx tsx scripts/test-cm-gift-set-http.ts`
  (DB and API on the local stack), E2E `scripts/e2e/cm-gift-set/run.mjs` (1280 and 390).

### Stock zones and the location total

- The Central Market location (`204fd1da-b517-4651-81ba-58785b373053`, see
  `cm_settings.location_id`) is the total: **Display + Back = location total**,
  always. `cm_stock_zones` holds Display, Back, par and the on-list flag.
- **Sales come off DISPLAY.** Refills move BACK → DISPLAY (total unchanged).
- **Office → CM transfers** keep using the existing transfer flow. The trigger
  `cm_location_sync` puts any change to the CM location that CM code did not make
  into **BACK**, and refuses a change that would take BACK below 0 (so a CM → Office
  move can never take Display stock).
- **Add / Remove stock (admin, Central Market → Stock):** the paste list uses the
  shared StockListReader. **Add** = from NULL to the CM location, reason `CM stock
  added`; it lands in BACK through `cm_location_sync`. **Remove** = from the CM
  location to NULL, reason required, refused if BACK is short (`transferStock` checks
  BACK first). Both go through `transferStock` (`lib/cm/stock-move.ts`), never through
  Office. Refused until the go-live count is confirmed, and only for SKUs on the list.
- **Stock added report** (`/api/admin/cm/stock/received`, page title "Stock added"):
  lists the CM add and remove rows plus the old Office → CM transfers, each with a
  Type column. It reads Office history only; it changes nothing.
- **DELETE on the CM location row** is treated as quantity → 0, with the same
  BACK guard (so it fails if BACK holds stock). Nothing can silently drop CM stock.
- **CM → Office transfers** (`lib/inventory/transfer-stock.ts`) check CM BACK first
  and return `Not enough in CM back stock for <SKU>: X available`, not a database
  error.
- Counts and manual adjustments set the zone(s) and move the total by the same
  amount, logged in `stock_transfers`. Nothing else writes CM quantities.
- **Par:** default 6 per SKU on Display (editable per SKU, plus "set all").
- **SKU list:** a SKU is sold at CM when its zone row is on the list. Collab
  products (Luwis / We Want Jam / WWJ), Special Patches Series and the Patches SKU
  are never on it (`cm_is_eligible`, mirrored in `lib/cm/eligibility.ts`). Stock a
  non-eligible SKU holds is kept, inactive, so it still reconciles.
- **Patches** sell with no stock tracking, same as the event POS (the RM4 patch
  and FREE 6 / 10 tiles never take stock).

### Shifts (PIN login at `/cm`)

- **One open shift at a time** on the kiosk. A shift has one **owner** and any
  number of **helpers** (`cm_shift_staff`, role `owner` or `helper`). Every sale,
  void, refill and count is stamped with the PT who did it.
- **Handover (QR + spot check).** Only the **owner** of the open shift can hand over.
  The outgoing PT counts on their own till: DISPLAY (each row starts empty with a grey
  "target N" hint from its PAR; the PT types the real count in every box), cash by note and coin, and the card terminal total. They
  choose **Stay as helper** or **Log out**, then tap **Hand over**. Nothing closes yet.
  - The till shows a **QR code** (`/cm/handover/<token>`) and a **6-character short code**.
    The code is single use and expires after `cm_handover_token_minutes` (default 10). Only
    the token's hash is stored. Tapping Hand over again replaces an open code; **Cancel
    handover** voids it.
  - The incoming PT opens the QR on their own phone (or types the short code on the sign-in
    screen, "Taking over a shift? Enter the code"), picks their name and signs in with their
    **own PIN**, then counts a spot-check set of SKUs **blind**: names and photos only, no
    quantities and no expected figure. The set is `cm_handover_spot_skus` SKUs (default 5):
    the SKUs where the outgoing count differs most from the system's expected DISPLAY are always
    included, the rest are random, and the order is shuffled. The incoming PT also enters cash: by total (default) or
    by denomination, per `cm_handover_cash_mode`.
  - **Match** on every SKU and on the cash: the existing `cm_handover_cash()` runs unchanged.
    The shift closes, the incoming PT owns the new shift, and the float is the counted cash.
  - **Mismatch:** both PTs run **Recount together** for the mismatched SKUs (and the cash, if
    it differed), each counting separately from blank fields. They must agree. If they still
    differ, the same lines are recounted again. Agreement is re-checked in SQL, so the app
    cannot complete a mismatch.
  - While a handover is pending on a shift, sales, refills, voids, write-offs and exchanges
    on that shift are refused (`CM:HANDOVER_PENDING`, shown as "A handover is in progress").
    The code can be cancelled, expires, or completes. Once a PT has joined, each step
    extends the expiry by the same minutes (sliding).
  - **Sync:** Hand over first flushes the Sync list. It does not start while anything is still
    waiting or needs attention ("X sales are still waiting to sync", with a button to the Sync
    list). After a handover completes, is cancelled or expires, both phones run a full sync:
    the Sync list, the shift state and the stock figures are refreshed at once. A queued item
    refused with `HANDOVER_PENDING` stays pending (no attempt counted, never "needs attention")
    and is sent by the next sync after the handover.
  - **Not on the shift:** after a handover the outgoing PT (unless kept as a helper) is no
    longer on the shift. Signing back in works, but Home says "This is <owner>'s shift. You
    are not on it…" and greys out Sell, Refill, Void, Damaged sock, Online exchange, Handover
    and End of day ("Not on this shift"); Sync list and Log out stay. A queued item refused
    with `NOT_ON_SHIFT` is **parked for the admin** (see Offline → Parked sync items):
    "Rung up by <PT> after they left the shift. It is sent to the admin to sort out. Nothing
    is lost." PTs have no Remove button. To work again the PT takes the shift back through a
    handover.
  - The outgoing PT sees the closing result (variance and cash) after it completes, as they
    always have. If they chose **Log out**, they are signed out after that result screen.
  - A **helper** leaves with **Log out** and no count (`cm_leave_shift`). The owner cannot log
    out while they own the open shift.
- **First shift of the day:** `shift/open` with the opening float (no previous handover).
  Refused if a shift is already open.
- **End of day (no incoming PT):** the closing count through `shift/handover` as before.
  No QR, no spot check. BACK is counted too. The route refuses `incoming_staff_id`,
  flags and recounts and points the till to the QR handover.
- **Admin view:** the shift detail "Handover" card and Test activity's "Test handovers" list
  show who handed over and who received, the picked SKUs for each round with both PTs'
  counts (differences shaded), the cash rounds, and whether a recount together happened
  (`GET /api/admin/cm/handovers`).
- **Variance** belongs to the shift that closed. The admin shift detail and the
  variance report list **every PT on the shift** (owner + helpers), and each of
  them carries that shift's variance. Summing rows across PTs double-counts a
  shift with helpers; use the per-shift view for totals.
- **Handover counts (per shift):** the outgoing PT's blind count of DISPLAY
  (every SKU; each row starts empty with a grey "target N" hint, the PAR hanger
  target, shown as placeholder text only; the PT types the real count, and every
  box must be filled before submit). On the last shift of the day, BACK is counted too, starting
  empty (there is no par for BACK). Then cash counted, and the card terminal settlement total. QR is shown,
  not entered.
- **Blind count (hard rule):** a PT's phone never receives a DISPLAY or BACK
  quantity or an expected figure. Par is the fixed hanger target and is shown
  (as the grey hint in the empty DISPLAY count box; it is never a value). Specifically:
  - `catalog` returns tiles with `in_stock` (yes/no), the SKU list with each
    SKU's par, and `below_par` (SKU, photo, the par top-up target). Par is the
    target, not the stock on hand.
  - `state` returns the last handover's close time only, not its counts.
  - A sale or refill that the stock won't cover returns a message with no
    numbers ("Not enough on display. Refill first.").
  - The only figures a PT receives are the ones the handover response returns
    after submit (variance, the result screen).
  - `lib/cm/pt-view.ts` builds these shapes. `scripts/test-cm.ts` scans them for
    quantity keys and fails if one appears. Admin pages keep the full numbers.
  - Cash expected = opening float + non-voided cash sales in the shift.
  - Card expected = non-voided card sales in the shift; compared with the
    terminal total.
  - Variance = counted − expected, logged to the shift that ends
    (`cm_shift_counts`). Variance appears only after submit.
  - **Likely rung wrong:** in the same shift, a SKU at −N and another SKU of the
    same type (category) at +N are both marked likely rung wrong. They show
    apart from missing stock (`lib/cm/variance.ts`, classified on read).
- **Voids:** only sales from the **open** shift, reason required, stock back to
  DISPLAY, audit row in `cm_sale_audit` (who voided, when). Voiding an earlier
  shift's sale is an admin stock adjustment, not a void.
- **Share to WhatsApp:** `wa.me` with prefilled text, no phone number
  (`lib/cm/share.ts`), for the stock result and the cash result.

### Test mode (practice before go-live)

- **Who:** a PT whose `cm_staff.is_test` is true. Admin sets it in Settings → Staff
  (the "Make test" / "Make real" toggle; a Test badge shows on the row).
- **What a test PT sees:** the full till flow (sell, void, refill, first shift,
  handover with a second test PT, end of day, Share to WhatsApp). Every screen
  shows an orange **"TEST MODE — nothing is real"** banner, and the WhatsApp text
  starts with the same line.
- **Sandbox:** test activity reads and writes `cm_test_stock_zones`, a copy of
  `cm_stock_zones`. Every test shift, sale, refill, count and flag is stamped
  `is_test = true`.
- **What test mode never touches:** `location_stock`, `cm_stock_zones`,
  `stock_transfers`, real shifts, real sales, real cash/card/QR figures.
  `supabase/tests/cm_test_mode_scenario.sql` proves this (a snapshot of all of
  these is unchanged after a full test flow).
- **Independence:** a test shift never blocks a real shift and a real shift never
  blocks a test shift (each mode has its own single open shift). Test mode works
  **before go-live**; it does not need the baseline count.
- **Practice opening count:** before or after go-live, a test PT can tap **"Practise the
  opening count"** on Home. It is the same blind screen, on `cm_test_stock_zones` and
  `cm_test_opening_draft_lines`. Confirming it (`cm_test_confirm_opening`) sets only the sandbox
  zones and `cm_settings.test_baseline_at`; it **never** sets `baseline_at`. It runs once until
  Reset test data, which also clears the test draft lines and `test_baseline_*`.
- **Mixing is refused:** a real PT and a test PT cannot be signed in on the same
  device at once (login returns 409). A PT on the wrong-mode shift gets
  `CM:MODE_MISMATCH`.
- **Admin views exclude test data.** Shifts, shift detail, variance, sales,
  overview/Today, stock refills, flags and every CSV read real rows only. The
  **Test activity** tab (`?scope=test`) shows test shifts, sales, counts and
  variance, with an orange "TEST DATA — not real" banner.
- **Reset test data:** Test activity → "Reset test data" (asks for confirmation).
  It calls `cm_test_reset()`: deletes every test shift, sale, refill, flag, restock count (with its photo)
  and parked test sync item (with its photo), and
  re-copies `cm_stock_zones` into the sandbox. Real data is not touched. The route
  is `POST /api/admin/cm/test/reset` with `{"confirm":"RESET TEST DATA"}`.
- **Scenario tests (run on a fresh database after the migration):**
  `supabase/tests/cm_handover_qr_scenario.sql` (QR + spot-check handover: match, pending block,
  one-time token, expiry, cancel, mismatch and two recounts, cash-only recount, write-off block,
  test-mode isolation, mode mismatch, test reset; prints `CM HANDOVER QR SCENARIO PASSED`),
  `supabase/tests/cm_handover_scenario.sql` (the earlier overlap handover, kept in the database;
  not run for this change) and
  `supabase/tests/cm_test_mode_scenario.sql` (test mode isolation, mode guards,
  reset, go-live independence). Each prints a PASSED line on success.

### Offline (speed)

- The catalogue (with photos), the PT session and the discounts are cached on the
  device. Taps never wait on the network.
- Sales, voids, refills and end-of-shift counts queue in IndexedDB and send in
  order when back online. Each has a client-generated `client_id`, and every RPC
  is idempotent on it, so a retry can never record twice.
- Offline, a sale is never blocked on a stock check. On sync, anything that runs
  past DISPLAY is recorded and flagged in `cm_flags` for admin to resolve
  (Settings → Flags).
- Starting a shift and the handover need a connection. Both PTs must be signed in
  on the device (their PIN sessions), so the handover can't be queued without them.

### Parked sync items (dead queue items go to the admin)

- **Why:** a queued item whose shift has closed (or was wiped by Reset test data), whose
  PT left the shift, or whose mode no longer matches can never send. It used to sit in the
  Sync list with only Retry and "1 need attention" forever. Decision (Vaernand): PTs must
  **never** delete a sync item themselves, since they would remove real sales or stock
  changes just to clear the badge. Dead items go to the admin.
- **Which refusals park:** exactly `NO_OPEN_SHIFT`, `NOT_ON_SHIFT` and `MODE_MISMATCH`
  (409 with the exact message; one helper `parkableRefusal` in `lib/cm/errors.ts`). Any other
  refusal still shows Retry as before.
- **Phone side (`lib/cm/sync.ts`):** the item is first marked `park` in IndexedDB, then
  POSTed to `/api/cm/parked` (needs a signed-in PT on the device). It only leaves the phone
  after the server answers with the parked row's id. Offline, signed out or a 5xx keep it
  queued and marked, and it parks on the next sync. If the server says it is still sendable
  (`STILL_SENDABLE`, e.g. the shift reopened), the mark is cleared and it shows Retry. The
  Sync list shows "Sent to the admin · Nothing is lost." for items parked in the last 24h
  (kept on the device only). PTs see no stock numbers, profit or costs there.
- **Server:** table `cm_parked_items` (service role only, RLS on). `cm_park_item(...)` is
  idempotent on `client_id`, refuses items that could still send, and sets `is_test` from
  the original shift (or the PT if the shift was wiped). A write-off, exchange or incoming
  photo is stored at the path the original record would have used, and the payload keeps
  `photo_path` instead of the image bytes.
- **Admin (Central Market → Parked sync, `/admin/central-market/parked`):** each item
  shows the PT, why it was refused, the original shift, device, the lines and the photo.
  Overview shows an amber banner when any are waiting. CSV export at
  `GET /api/admin/cm/parked?format=csv`.
  - **Apply to open shift** (refill, write-off, exchange, void, incoming): `cm_resolve_parked`
    re-runs the action on the **currently open shift of the same mode** (test items only on a
    test shift, never real stock) through the normal `cm_` function, with the original
    `client_id` and PT, in one transaction. Ledger rows are stamped `created_by` = the admin
    and their reason is prefixed "Parked item applied:". A void applies only if its sale
    belongs to the open shift. Refused with no open shift.
  - **Sales and end-of-shift counts cannot be applied** (the cash is already in the drawer
    and the shift is closed): Discard only, with a note.
  - **Discard** needs a note with at least 3 letters. Nothing is deleted; the row stays with
    status `discarded`, who and when.
  - Either action is refused if the item is already resolved.
- **Migration:** `supabase/migrations/20261222_cm_parked_items.sql` (**not applied yet**;
  apply with the operator's OK before deploying this code). It also redefines
  `cm_open_shift_of` (a transaction-local `xcms.cm_parked_apply` setting, set only inside
  `cm_resolve_parked`, skips the member and mode checks) and `cm_test_reset`.
- **Tests:** `npx tsx scripts/test-cm.ts` covers which refusals park, the messages, the
  apply and discard rules, and that the phone lets go only after a confirmed park.

### Damaged-sock write-offs and online exchanges

Migration `20261209_cm_writeoffs_exchanges.sql` (**not applied**; apply after
`20261208_central_market.sql`, before deploying the code). CM only: tables
`cm_writeoffs`, `cm_exchanges`, `cm_exchange_items`; never shared with events.

- **Not sales:** no money. Never in `cm_sales`, shift cash/card/QR expected,
  bonus/target figures, products sold or discount reports. Socks only
  (`isCmSock`: CM list rules, no collab, no Patches SKU, no add-ons); patches
  stay untracked.
- **Write-off (PT):** home button "Damaged sock" (needs an open shift). SKU photo
  tiles, qty (default 1), reason (Failed patch / Damaged / defect / Other — Other
  needs a note), zone (DISPLAY default, BACK option), required camera photo
  (compressed on the phone). Route `POST /api/cm/writeoffs`.
  `cm_record_writeoff`: takes from the zone and the CM location with `cm_internal`,
  ledger CM → NULL `CM write-off: <reason>`.
- **Online exchange (PT):** home button "Online exchange" (needs an open shift).
  Returned SKU(s)/qty (any sock product), given SKU(s)/qty from photo tiles with a
  zone per line, pairs given = pairs returned (1-to-1) and not the same SKU,
  customer first name (required), phone (optional, `normalizePhone`), note,
  required photo of the returned pairs. No money, no Shopify lookup, no order
  number, no time limit. Route `POST /api/cm/exchanges`. `cm_record_exchange`:
  given pairs come off their zone and the CM location, ledger CM → NULL
  `CM online exchange: given`. **Returned pairs are not added to stock.**
- **Handover / count:** expected figures read the live zones, so write-offs and
  exchanges are already in the next expected count (never a variance).
- **No numbers to the PT:** a short zone reads "Not enough on display" /
  "Not enough on back" (`CM:SHORT_ZONE:<zone>`).
- **Offline:** both queue in IndexedDB with the photo (kinds `writeoff`,
  `exchange`) and are idempotent on `client_id`. An offline replay is never
  blocked on stock: it takes what the zone has, and `qty_taken` (vs `qty`) records
  any shortfall for admin to see.
- **Admin tabs** (`/admin/central-market/writeoffs`, `/exchanges`): date range,
  photo thumbnail (click to enlarge), date/time, PT, shift, SKU/qty, zone,
  reason/note (write-offs) or customer, returned and given lines (exchanges);
  totals by PT (and by reason for write-offs); CSV export (`format=csv`). The
  shift detail page lists that shift's write-offs and exchanges with its flags.
- **Flags:** a PT with more than N write-offs, or more than N exchanges, in one
  shift. `cm_settings.writeoff_flag_threshold` / `exchange_flag_threshold`,
  default 2, editable on each tab. Computed on read; voided rows don't count.
- **Void (admin, reason required):** `cm_void_writeoff` / `cm_void_exchange` put the
  pairs back into the zone they came from (only what was actually taken), in the
  same transaction, ledger NULL → CM `CM write-off void: …` /
  `CM online exchange void: …`. **If a count has run since the record, the void
  raises stock above that count**: check the shift's variance before voiding.
- **Test mode:** a test PT's write-offs/exchanges use the sandbox
  (`cm_test_stock_zones`) only, are stamped `is_test`, never reach the real tabs
  (shown with "Show test data"), and are cleared by Reset test data, which also
  deletes their photos (stored under `test/`).
- **Photos:** private bucket `cm-pos-photos` (jpeg/png/webp, 2 MB; server cap
  1.5 MB with a file-type sniff). Paths `writeoffs/<client_id>` /
  `exchanges/<client_id>` (`test/` prefix in test mode). Service role only;
  admins see 10-minute signed URLs. PTs can't list or open photos. A refused
  record removes its uploaded photo.
- **Checked:** both migrations applied in order on a scratch Postgres with stub
  tables; record, retry (idempotent), short-zone refusal, offline shortfall,
  exchange 1-to-1 and same-SKU refusals, voids, test-mode sandbox and reset all
  behaved as above, and no `cm_sales` rows were written. Not yet run against the
  live database or in a browser.

### Barcode scanning on Sell

- The **Scan** button (ScanLine icon, next to the product search, aria-label "Scan barcode")
  opens the shared `BarcodeScanner` in continuous mode, "Scan to add". It is the same
  component as the event POS and the store app, not a fork.
- A scan matches **pair tiles only**, by barcode, with the same 12/13-digit rule
  (`lib/barcode/normalize.ts`, through `lib/cm/scan.ts`). Patches and add-ons have no tag to
  scan and keep working by tap.
- A match adds **exactly one pair** through `addOne` (`lib/cm/cart.ts`), the same add the
  tile tap uses. So display limits, test mode and the test sandbox, the Xocks Card re-check,
  discounts and cash exact all apply, exactly as for a tap.
- Results on the scanner:
  - **Added** (green): product title, "RMxx.xx · added", photo.
  - **Not available to sell right now** (amber): online and the tile is out of stock. This is the
    same gate that greys a tile. Offline the gate does not block (as for tiles), and the server
    checks on sync. Refusals never show a stock figure: PTs are on a blind count.
  - **Not at Central Market** (red): the scanned code, for a code that is not a listed SKU.
- Scanning the same tag again adds another pair. The shared scanner ignores a re-read of the
  same code within 1.5 s (it treats it as the same pair still in view). Wait a moment and
  scan again.
- Closing the scanner returns to the cart with the items in it. Camera blocked: "Type code
  instead" works here too.
- Pinned by `npx tsx scripts/test-cm-cash.ts` (match adds exactly one, feedback texts carry no
  digits for refusals).

### Restock count (socks arriving at CM)

Migration `20261221_cm_incoming.sql` (**not applied**; apply after `20261216`, before deploying
the code; owner reviews and applies). When a delivery arrives, the PT on shift counts it
straight into CM **BACK** stock.

- **Stock rules (hard):** incoming socks are added to CM **from nothing** (ledger
  `from NULL → CM`), exactly like the admin Add stock panel. "From an event" / "From Office" /
  "Other" is **only a label** on the record: it never moves or reduces Office (HQ) stock or any
  event's stock. Socks land in **BACK**, never Display. Ledger reason:
  `CM restock count (<label>) — <PT name>`, e.g. `CM restock count (KL Bike (event)) — Aina`.
- **Till (`/cm`):** main menu **Restock count** (open shift only; disabled while a handover is
  pending; needs internet). Step 1 source: Past event (8 most recent non-test events, newest
  first, or "Not sure"), Office, or Other (short note required). Step 2 count: Scan (each scan
  +1 pair) or Add sock (same picker/scanner as Sell), then type pairs per SKU. Only SKUs on the
  CM list; an unlisted scan shows "Not sold at Central Market — put it aside and tell the
  admin". **Blind:** the PT never sees expected or system stock. Optional "Add photo of the
  box" (compressed like the damaged-sock photo). Step 3 Check and confirm: pairs per SKU and
  total, Edit or Confirm. Confirm needs a connection (**no offline queue**); a failed save says
  so and keeps what was typed. Done screen: "Added to back stock: N pairs" plus the WhatsApp
  message with Copy and Send on WhatsApp (`wa.me/?text=`, no number).
- **The message** (`buildRestockMessage` in `lib/cm/incoming.ts`, pinned in
  `scripts/test-cm-incoming.ts`): `*Restock count*` / `Central Market` / `_D/M/YYYY_` (business
  day) / `From: KL Bike (event)` or `From: Office` or `From: Other: <note>` / one line per SKU
  `Ankle Pinkish - 12` / `Total = 18 pairs` / `Received by <PT>`. Test mode adds a first line
  `TEST — nothing is real`.
- **Data:** `cm_incoming` (header: client_id, shift, PT, business day, mode real|test, source,
  event id + name snapshot, note, photo path, total, void fields) and `cm_incoming_items`
  (one row per SKU, qty > 0). RLS on, service role only. Photos in the private
  `cm-pos-photos` bucket under `incoming/` (`test/incoming/` for test), signed URLs only.
- **Function `cm_receive_incoming`** (one transaction, idempotent on `client_id`): refuses with
  no open shift / PT not on it / mode mismatch, before go-live, while a handover is pending
  (`CM:HANDOVER_PENDING`, plus the shared handover trigger), Other without a note, empty, bad
  qty, or any SKU not on CM's list (`CM:NOT_ON_LIST`). Real mode: BACK + location total +
  ledger row per SKU. Test mode: `cm_test_stock_zones` only, nothing real.
- **Isolation exception:** the till reads `events.id, name, start_date` (non-test only) for the
  source list, and `cm_receive_incoming` reads `events.name` for the label. Nothing else of
  events is read and nothing is written there.
- **Admin:** Central Market → **Restock counts** (`/admin/central-market/restock`): list by date
  range (or `?shift_id=`), PT, shift, source, socks, total, photo, Copy message / WhatsApp, CSV
  (one line per SKU), totals by source. "Show test data" toggle as elsewhere.
- **Void** (admin only, reason required, `cm_void_incoming`): allowed only while BACK still holds
  each SKU's full quantity (else `CM:INCOMING_BACK_SHORT` naming the SKU and figures; move stock
  back or adjust first). Reverses every line out of BACK and the location total, ledger
  `CM → NULL` `CM restock count void: <reason>` with the admin as `created_by`; the record stays,
  marked voided. Test records void in the sandbox only.
- **Reset test data** also deletes test restock counts and their photos.
- **Help guide:** topic 13 "Restock count (socks arrived)" / "Kira stok masuk (sock sampai)" in
  `docs/guides/cm/steps.json` (8 steps, BM and EN); the till's `?` on the Restock screen opens it
  directly. Pictures in `docs/guides/cm/screens/13-restock-count/` are from the mocked test data
  (`scripts/guides/cm-mocks.ts`: test PTs, test events, TEST sock tiles), captured with
  `ONLY=13 npx tsx scripts/guides/cm-screens.ts`.
- **Help guide topic 14** "Opening count (first day)" / "Kiraan pembukaan (hari pertama)" (9 steps,
  BM and EN, `docs/guides/cm/screens/14-opening-count/`, `ONLY=14`); the `?` on the opening count
  screen opens it directly (`SCREEN_TOPIC.opening = 14`).
- **Verified:** `supabase/tests/cm_incoming_scenario.sql` passes on scratch Postgres 16 with
  migrations 20261208–20261221 (BACK only, Office untouched, ledger, idempotent retry, every
  refusal, test sandbox only, void refused when short then reverses, reset). Not yet run in a
  browser or on XCMS.

### Cash count by denomination and the cash message

- **End of day** and **Handover** replace the single cash box with one row per denomination:
  notes RM1, RM5, RM10, RM20, RM50, RM100, then coins 50, 20, 10 and 5 sen. Each row shows the
  line amount ("RM 50 × 12 = RM600") with a number box and big − / + buttons. A live total at
  the bottom is the cash counted that is sent (`cash_counted`), exact to the sen. Nothing is
  rounded.
- **Blind:** no expected cash is shown before submit. The submit button waits for the PT's
  first tap on the counter, so an untouched count cannot send zero by accident.
- **Saved:** the breakdown is sent with the count (`cash_breakdown`) to
  `/api/cm/shift/handover`, which calls `cm_handover_cash()` (migration
  `20261214_cm_cash_breakdown.sql`, applied on XCMS). That function refuses the breakdown when
  its total is not `cash_counted` to the sen (`CM:CASH_MISMATCH`), or when a key is not one of
  the ten, or a count is not a whole number of 0 or more (`CM:CASH_BREAKDOWN_INVALID`). If it
  passes, it runs `cm_handover` unchanged and stores the breakdown on the closed shift
  (`cm_shifts.cash_breakdown`), all in one transaction. A refusal writes nothing.
- **Result screen:** after a successful submit, the cash message is shown with **Copy** (toast
  "Cash message copied") and **Send on WhatsApp** (`wa.me/?text=`, no number). An offline end of
  day shows no message until it syncs.
- **Admin:** Central Market → Shifts → a shift → **Cash by denomination**: the table, the total,
  **Copy cash message** and a WhatsApp link. A shift closed before this migration shows "No
  denomination count was saved".
- **The message** (`buildCashMessage` in `lib/cm/cash-count.ts`), in this exact layout:
  - Line 1 `*Cash*` (bold). Line 2 `Closing Central Market` (end of day) or `Handover Central
    Market`. Line 3 is the shift's business day in Malaysia time, `_D/M/YYYY_` (italic, no
    leading zeros).
  - Notes, then coins. Each line is `RM 50 - 12 (RM600)`, or `50 sen - 3 (RM1.50)`. Whole
    ringgit shows no decimals, and sen shows two.
  - `Total = RM 795`, or `Total = RM 795.50`.
  - Plain ASCII only. Pinned in `scripts/test-cm-cash.ts`.
- **Test mode** works the same and writes to test rows only. The message has no TEST line (the
  exact format has none), so **a test message looks real. Do not paste it into a real group.**
- **Queued counts from before this release** have no breakdown. The server refuses them (400).
  Re-enter those end-of-day counts.
- Nothing here touches products, `location_stock`, `stock_transfers` or Office stock.

### Build status (read before relying on this)

- **Migrations on XCMS:** `20261208_central_market.sql`, `20261209_cm_writeoffs_exchanges.sql`
  and `20261214_cm_cash_breakdown.sql` are applied (confirmed by the owner). Migration
  **`20261215_cm_handover_qr.sql` is not applied**: it is reviewed and applied by the owner.
  Its exact changes are listed in the pull request description. Migration
  **`20261221_cm_incoming.sql` (Restock count) is not applied** either (see Restock count).
- **Verified here:** the QR handover SQL scenario (`supabase/tests/cm_handover_qr_scenario.sql`)
  passes on a scratch Postgres 16 with the four migrations loaded; `scripts/test-cm.ts`,
  `scripts/test-cm-handover.ts` and `scripts/test-cm-cash.ts` pass; `tsc` has the 17
  pre-existing errors and none in CM files; `next build` passes.
- **Not verified:** the till screens and the admin pages have not been run in a browser against
  a live database. Sign-in, sales, sync and the handover have not been run on XCMS.
- **Known gaps:** no endpoint lists today's sales across phones, so the void list shows only
  this phone's sales. `today.qr` is the day's total, not the shift's. An outgoing PT whose
  browser is closed mid-handover leaves the code pending until it expires (sales on that
  shift stay paused until then); the admin cannot cancel a pending code from the admin
  screens yet.
- **Admin PIN hand-out:** after a PIN is set or reset, the "New PIN" box offers **Send on
  WhatsApp** (`wa.me/<phone>?text=`, or the chat picker if the PT has no phone yet), **Copy
  message** and **Copy PIN only**. The message is built on the admin's device from the PIN
  just shown and is never stored, logged or sent to the server. The PT till-link message
  (`till-link-card.tsx`) never contains a PIN. Phones are edited in the staff list.

### Money

- Cash is never rounded: sums in sen, change exact. Discounts follow the event
  engine (rounded to the sen).

### Go-live steps (once)

1. Migrations `20261208`, `20261209` and `20261214` are already applied on XCMS. Before the
   QR handover deploy, review and apply `20261215_cm_handover_qr.sql` (see the pull request for
   its exact changes). It adds the handover tables and functions, the settings, and the test
   reset step. Nothing in it touches products, `location_stock`, `stock_transfers` or Office stock.
2. Settings → SKU list: confirm the list (add or remove SKUs).
3. Settings → Par: default 6, adjust per SKU if needed.
4. Settings → Default opening float.
5. Settings → Staff + PINs: add each CM PT and generate their PIN (shown once).
6. Apply `20261229_cm_opening_till.sql` **before** deploying the till opening count code (the
   till state route and `/api/cm/opening` read its columns and table). Review it in its PR first.
7. **Go-live day (29 Dec 2026): the PT on duty does the opening count on the till.** `/cm`,
   PIN login. While `baseline_at` is null a real PT's Home shows **"Opening count"** (first day on
   the XCMS till) instead of Start shift; selling, refills, write-offs, exchanges, restock counts
   and opening a shift stay blocked.
   - **Blind:** the screen shows only SKU, name and colour/length, and two empty boxes per SKU
     (Display, Back). Never the XCMS quantity, an expected figure, a difference, cost or value.
     Whole numbers ≥ 0. A SKU is counted only when both boxes are filled (0 typed on purpose).
   - Grouped by length (Ankle, Half, Crew, Kids, No Show, Raya, Special Patches), with a search
     (SKU or name), a **"Not counted yet"** filter and a progress line ("132 of 225 counted").
   - **Saved as it goes** to the server (`cm_opening_draft_lines`), about a second after typing.
     Any PT signed in on any device can carry on; each line keeps who counted it and when.
     **Online only:** offline it shows "No connection — your count is saved up to …" and queues
     nothing.
   - **Review:** totals per group (the PTs' own numbers) and the SKUs still empty. Then
     **Confirm opening count** → PIN again → confirm. The confirm builds the rows from the
     server draft (not the phone), needs every SKU on the list with both boxes filled, and runs
     **once**: a second confirm gets "Already done by <name> at <time>".
   - After it: **"The till is live"** → **Start shift** (the normal float flow).
   - Differences from the previous XCMS quantity are logged as `'opening'` adjustments (and a
     `stock_transfers` row per SKU, from or to the CM location only), not shift variance.
     Office (HQ) stock, other locations and Shopify are never touched.
8. **Admin fallback:** Settings → Go-live opening count still confirms it from the admin side
   (same SQL path, `cm_confirm_opening`). The tab shows the PT draft progress (counted / total,
   who counted how many, last save) and starts its boxes from the PTs' numbers. After the
   confirm it shows who confirmed and when, and an **admin-only** table of the opening count vs
   the previous XCMS quantity (with "Only differences" and a CSV,
   `cm-opening-vs-previous.csv`). PTs never see this. The Overview shows **"Till not live —
   opening count in progress (x/y)"** until it is confirmed.
9. Test PTs can practise any time (see Test mode → Practice opening count); their data never
   reaches real reports.
10. Later shifts start through the handover.

**Opening count on the till — data and code (`20261229_cm_opening_till.sql`):**
- `cm_settings` new columns: `baseline_by_staff` (→ `cm_staff`, the PT who confirmed on the till),
  `baseline_by_user` (→ `profiles`, the admin who confirmed in Settings), `test_baseline_at`,
  `test_baseline_by_staff`.
- `cm_opening_draft_lines` (one row per SKU: `display`, `back` (null = empty box),
  `counted_by_staff`, `counted_by_user`, `counted_at`, `updated_at`, `confirmed_at`,
  `prev_display`, `prev_back`, `prev_total`). **Kept after the confirm** and marked
  `confirmed_at`, with the XCMS figures it replaced: it is the permanent per-SKU record behind the
  admin vs-previous view and CSV. Lines for SKUs not on the list are deleted at the confirm.
  `cm_test_opening_draft_lines` is the practice copy (no prev or admin columns).
- Both tables: RLS on, **no policies**; `REVOKE ALL` from PUBLIC, anon, authenticated; service
  role only (SELECT/INSERT/UPDATE/DELETE).
- Functions (all `SET search_path = public`, `REVOKE ALL` from PUBLIC/anon/authenticated,
  `EXECUTE` to service_role only):
  - `cm_confirm_opening_apply(p_actor, p_staff, p_rows, p_listed_only)` — the **one** code path
    (exactly one of admin or PT; `FOR UPDATE` on `cm_settings`; `CM:BASELINE_DONE`,
    `CM:DUPLICATE_SKU`, `CM:COUNT_INCOMPLETE`, `CM:BAD_COUNT`, `CM:NOT_ELIGIBLE`,
    `CM:NOT_ON_LIST`). Sets `baseline_at` and `baseline_by_staff` / `baseline_by_user`.
  - `cm_confirm_opening(p_actor, p_rows)` — the admin wrapper (Settings).
  - `cm_confirm_opening_by_staff(p_staff, p_rows)` — the till: `CM:STAFF_INACTIVE` unless the PT
    is active, `CM:MODE_MISMATCH` for a test PT; then only SKUs on the list.
  - `cm_opening_save_draft(p_staff, p_lines)` — saves draft lines (real or practice by the PT's
    `is_test`); both boxes null deletes the line; who/when changes only when a value changes.
  - `cm_test_confirm_opening(p_staff, p_rows)` — the practice confirm (sandbox only, once).
  - `cm_test_reset()` — redefined to also clear test draft lines and `test_baseline_*`.
- Routes (CM PT session, `xcms_cm` cookie): `GET /api/cm/opening` (the blind list: SKU, name,
  group, what PTs typed, who and when — **no `xcms_qty` or any expected figure**),
  `PUT /api/cm/opening` `{staff_id, lines:[{product_id, display, back}]}` (save draft),
  `POST /api/cm/opening` `{staff_id, pin}` (confirm; a wrong PIN is 400 so the till keeps the
  session). `GET /api/cm/state` carries `opening {needed, practice_done, counted_skus,
  total_skus}`. Admin: `GET /api/admin/cm/opening` adds `draft` and `confirmed`, and the CSV is
  the vs-previous CSV once live.
- **Special Patches:** on 28 Dec 2026 the 27 Special Patches zone rows were inactive and not
  eligible (`cm_is_eligible`), so they are not on the count. Put them on the SKU list (and make
  them eligible) before go-live if they are to be counted.

### CM PT pay (weekly part-timer pay, `/admin/central-market/pt-pay`)

Replaces the "CM PT" tab of the "Faiz Sheets (Event Management)" Google Sheet as the
record of CM part-timer pay. **Admins only** (super_admin, ops_manager: `requireCmAdmin`).
PTs never see pay, other PTs' sales or any bank details; the `/cm` till staff list and the
PT session carry no bank columns. Migration: `20261227_cm_pt_pay.sql` — **apply it before
deploying the code** (the CM staff API selects the new bank columns).

**Pages** (Central Market → PT pay; the `?w=` week is kept across the tabs):
- **Roster** — Thu–Wed, Morning/Evening per day, one PT or nobody per shift, optional note.
  Each pick saves on change; a note saves when you leave the box. A roster change does not
  change a saved week until it is recalculated (and an approved week until it is reopened).
- **Week** — Calculate (draft) → table of lines, flags at the top (sales with no PT rostered,
  RM0 shift, missing bank details, inactive/unknown PT, sales outside shift hours), totals
  per PT and for the week. Recalculate (draft only), Approve (locks), Reopen (reason ≥5
  letters, logged), Export CSV, Write to sheet (approved only). The log at the bottom shows
  every calculate, approve, reopen and sheet write with who and when.
- **Payout list** — name, bank, **full** account number, total. The only screen (with its CSV)
  that shows full account numbers; everywhere else shows `•••• 1234`. Approved weeks use the
  bank details snapshotted at approval, so later edits to a PT don't change history.
- **History** — every week, newest first, status, totals, approved by/at, sheet written at; CSV.
- **PTs** — add/edit name, phone, bank name, bank account no. (masked in the list; leaving the
  box blank keeps the number; "Remove account no." clears it), active. Import PTs from sheet:
  reads names/phones/bank from the CM PT tab **read-only** (never column E, the IC), shows a
  preview, saves only the ticked rows after a confirm; existing PTs only get empty fields filled.

**Pay rules** (`lib/cm/pt-pay-config.ts` holds the shift times, rate and tiers;
`lib/cm/pt-pay.ts` the calculator; unit tests `scripts/test-cm-pt-pay.ts`):
- Week Thursday–Wednesday, Asia/Kuala_Lumpur. Weekday shifts 10am–4pm / 4pm–10pm (6 h);
  weekend 10am–5pm / 3pm–10pm (7 h). On weekends the 3–5pm sales are summed and split 50/50
  between the two shifts (odd sen goes to the morning).
- Base RM10/h. Commission per shift, highest tier only: ≥RM400 +20, ≥RM600 +50, ≥RM1200 +100.
- Same PT both shifts = full day: 12 h, base RM120, plus each shift's own commission; pay sits
  on the morning line, the evening line shows its sales and commission with pay blank.
- Sales with nobody rostered make no line and a flag. Rostered with RM0 sales = base pay + flag.
  Everything in sen, rounded to 2 dp.

**Sales source — chosen per day** by `CM_TILL_START` in `lib/cm/pt-pay-config.ts`
(`'2026-12-29'`, MYT; moved from 28 Dec on 28 Dec 2026, when the go-live opening count moved onto
the till). A week that spans it mixes the two (Thu 24 – Wed 30 Dec 2026: Shopify 24–28, till
29–30); the week page says so ("Sales: Shopify POS 24–28 Dec · XCMS till 29–30 Dec").
- **Days before the cutover: Shopify POS orders** (read-only, existing admin token, `read_orders`).
  Orders by `processed_at` for the MYT week, `test:false -status:cancelled`, paged 250 at a time;
  kept only if `retailLocation.name` is exactly "Central Market (Kiosk)" and not cancelled/test
  (checked again in code). Each order counts min(current total, original total − refunded), in
  shop money (after discounts, incl. tax, minus refunds and returns), in the MYT hour of
  `processedAt`. The note on the week says how many orders were counted and skipped.
  **ShopifyQL is only a fallback** when orders are refused for access and the token has
  `read_reports`. The live custom app (297919840257) has **no** `read_reports`, so ShopifyQL
  fails there by design. Any other Shopify error stops the calculation with the exact error
  (nothing saved).
  **60-day limit:** `read_orders` only sees the last 60 days of orders. A week that starts over
  59 days ago (e.g. a reopened December week recalculated in March) is **refused** with a clear
  message unless the token also has `read_all_orders` (checked via the app's access scopes),
  instead of being paid as if it had no sales. Approved weeks keep their saved sales and are
  not affected; only a recalculation is.
- **Days from the cutover: XCMS's own till**, `cm_sales` with `is_test = false` and
  `voided_at IS NULL`, on its `business_day`, by the MYT hour of `created_at`. `created_at` is
  stamped by the server when the sale reaches it, so an offline sale counts in the hour it synced.
  Shopify is still read for these days, only to flag sales rung on Shopify after the switch;
  if Shopify can't be read, a till-only week still calculates, with a flag.
- Extra flags: **"No XCMS till sales at all on this day"** (a till day that has ended, MYT
  midnight passed, with nothing; days still running or to come are not flagged, so a mid-week
  calculation stays clean) and
  **"Shopify POS sales at Central Market (Kiosk) after the till switch"** (not counted; someone
  may still be ringing sales on Shopify).
- Every hour is cached on the week with its source (`cm_pay_weeks.hourly_sales` items
  `{h, s, src}`, `totals.day_sources`, `sales_fetched_at`, `sales_source_note`), so an approved
  week never changes if Shopify or the till later does.

**Roster suggestions (till days).** From 29 Dec the roster shows **"Suggested from till"** per
shift: the PT signed in on the till (`cm_shifts` + `cm_shift_staff`, not test) for the most
minutes inside the shift's hours (at least 30). It is only a suggestion: **Use** saves that
slot like picking the PT by hand; nothing is saved or approved by itself.

**Locking.** Approved weeks are read-only in the database (triggers): no recalculation, no line
or week edits, no deletes. Approve refuses a stale page (calculated since you opened it). Reopen
needs a reason and logs it with the old approver, total, payout and all lines
(`cm_pay_week_events`, append-only), then the week is a draft again.

**Scheduled draft.** pg_cron `xcms-cm-pt-pay` every Wednesday 22:10 MYT (`10 14 * * 3` UTC) →
`/api/cron/cm-pt-pay` (single-use cron token) calculates the week just finished as a **draft**
and sends one in-app admin notification "PT pay ready to check: D/M - D/M, total RM…". It never
approves, and leaves an approved week alone. `?week=YYYY-MM-DD` re-runs a given week.

**Write to sheet** (approved weeks only). Needs `GOOGLE_SERVICE_ACCOUNT_JSON`; share the sheet
(`1drG4Ho1DHSKXHTG4kjVUJd0jkds-zOwugo2clUaa8HU`, tab "CM PT") with the service account's
`client_email` as Editor — on no access the page shows that email. It finds the week's rows by
date in column A inside the month blocks, and writes only C (name, only if empty), H hours,
I sales, J pay, K note ("20 incentive" …). The weekly summary goes in O–R: "D/M - D/M" in O on
the row above the week's first row, then per PT O name, P bank account (as text), Q bank,
R `=SUM(J…)`. O–R must be empty there (or already hold this week's summary, which is rewritten
in place), else the next empty rows are used. Everything is read back and compared before the
page says "Written to sheet at <time>"; any mismatch or error is shown exactly and nothing is
stamped. Env overrides for tests only: `CM_PT_SHEET_ID`, `GOOGLE_SHEETS_API_BASE`,
`GOOGLE_OAUTH_TOKEN_URL`, `CM_PT_TEST_NOW` (pins PT pay's clock; never set it on Vercel).

**Tests.** Unit `npx tsx scripts/test-cm-pt-pay.ts`; DB (local stack only)
`scripts/mobile/with-local-env.sh npx tsx scripts/test-cm-pt-pay-db.ts`; E2E
`node scripts/e2e/cm-pt-pay/run.mjs` (mock Shopify orders/ShopifyQL + mock Google, invented PTs
and invented till shifts/sales; results in
`scripts/e2e/cm-pt-pay/last-run.txt`). Never put real PT names, phones, ICs or account numbers
in code, fixtures or logs.

## Event layout builder

Plan each booth before the event: fixtures, where they stand, which SKUs
and types go on each, and the stock list that comes out of it.

- **Where:** Fixtures library at `/admin/fixtures` (nav "Fixtures"). Per-event
  plan at `/admin/events/<id>/layout` (linked from the Layout card on the event
  page). Tabs: Plan, 3D view, Fixtures & stock, History.
- **Access:** super_admin and ops_manager can edit. Data goes through
  `requireEventsAccess` and the service client; RLS is on with no policies.
- **Database:** migration `supabase/migrations/20261207_event_layout_builder.sql`.
  **Not applied.** Paste it into the Supabase SQL editor before the feature works.
  It creates `layout_fixtures`, `event_layouts`, `event_layout_versions`,
  `event_layout_changes`, the functions `event_layout_save` (row lock plus base
  version check, returns `layout_conflict` on a stale save) and
  `event_layout_pos_history`, and the public bucket `layout-fixture-photos`.
  The migration seeds nothing: add fixtures yourself.
- **Height migration:** `supabase/migrations/20261207_layout_fixture_height.sql`
  adds `layout_fixtures.height` (nullable). **Not applied.** Apply it before
  deploying this change: the fixture queries now select `height`, so until it is
  applied the Fixtures page, the event Layout page and the share page cannot load
  fixtures. It only touches `layout_fixtures`.
- **Mark-final migration:** `supabase/migrations/20261210_event_layout_mark_final.sql`
  adds `event_layouts.final_at` / `final_by`, replaces `event_layout_save` (same
  signature; it now decides "after final" from `final_at` under the row lock and
  refuses a final-layout save without a reason: `layout_reason_required`) and adds
  `event_layout_set_final` (mark/unmark in one transaction with a base-version
  check, plus one change-log line). **Applied** on XCMS (`mhdyurnrmpjxsjbhbxrp`)
  via the Supabase connector before the code was merged (PR #67, 2026-12-08). Do
  not apply it again. The layout queries select `final_at`, so the code depends on
  it. Existing layouts started as Draft.
- **Parts, recipes and checklist migration:** `supabase/migrations/20261211_event_layout_parts_checklist.sql`.
  **Not applied.** Apply it after the three migrations above. Until it is applied,
  the Fixtures page, the Parts page, the event Layout page and the share page cannot
  load (they select the new columns and tables). It creates `layout_parts`,
  `layout_part_adjustments`, `layout_fixture_parts`, `event_pack_stages`,
  `event_pack_entries`, `event_pack_loss_confirms`, the columns
  `layout_fixtures.style` (box | pegboard | counter, default `box`) and `top_image_url`,
  `layout_parts.kind` (equipment | consumable) and `layout_fixture_parts.optional`, and the functions
  `layout_part_adjust` and `event_pack_confirm_losses`. It seeds nothing. Once it
  is applied: **Parts → Load starter parts**, then **Fixtures → Load starter
  recipes** (sets the four racks to Pegboard rack).
  - Tested on a throwaway local database (stub tables only): owned quantity never
    goes below zero, a loss is confirmed once and never twice, and a stand or a
    duplicate part name is refused.
- **Wheel, drop ball and stock box migration:** `supabase/migrations/20261219_layout_wheel_dropball_fixtures.sql`.
  **Not applied.** Apply it after `20261207_layout_fixture_height.sql` and `20261211_event_layout_parts_checklist.sql`.
  It adds `layout_fixtures.no_stock` (default false), widens the `style` check to
  `box | pegboard | counter | wheel | dropball`, and seeds the three props (Spinning wheel,
  Stock box, Drop ball) with quantity owned 0. Rows whose name already exists are skipped, so
  running it twice is safe. It has no UPDATE or DELETE.
- **Units:** booth and fixtures in m, ft, cm or grid squares. Grid cell size
  in m, ft or cm. Cells = ceil(size ÷ cell size), so a 7 m booth on 0.5 m
  cells is 14×14. Each side is capped at 120 cells.
- **Canvas:** drag from the library to place, drag placed fixtures to move
  (snaps to cells), R or the Rotate button turns 90°, Delete removes. Overlaps
  and out-of-grid placements are refused. On a phone, tap a library item to
  place it, then drag the placed fixture; dragging from the library on a phone
  is not practical.
- **Retired from events (layout only):** AOS x Xocks (AOSWHITE, AOSBLACK) and the (RM5) AOS Patch are hidden from the layout builder's colour picker, Auto colours and backup (`isRetiredFromLayout` in `lib/layout/validate.ts`, 15 Dec 2026). They are not changed anywhere else.
- **Product types and colours:** each fixture takes types (ankle, half, crew,
  no-show, kids, muslimah, design) and SKUs. Pairs per colour default to the
  fixture's display capacity ÷ colours; you can override them. On a pegboard rack
  colours get hooks instead (see "Hooks per colour"). Patches are listed, not
  counted. Collab products are excluded.
- **Event page card:** the Layout card shows Draft/Final (with the date and who
  marked it), version, fixtures, pairs, the "changed after final" count and the
  yellow reminder.
- **Over-owned:** if a plan uses more of a fixture than you own, it is a
  warning, not a block.
- **Outputs:** Fixtures table (used vs owned, accessory totals) and stock list
  by type and colour, with CSV and print.
- **Backup stock:** display pairs plus backup. Backup per colour =
  ceil(pairs per day × event days × multiplier). Pairs per day come from past
  past events' POS history ÷ their event days. A past event is one that is
  closed, or whose end date is before today (MYT), and that has POS sales. If a colour has no history,
  use the average over that type's colours with history. The multiplier
  defaults to 1.0 and is shown with the formula.
- **Packing round-up (15 Dec 2026):** each colour's total (display + backup) is rounded up to the nearest 10 pairs (37 → 40, 40 stays 40, 0 stays 0). Display is never changed; the extra pairs are added to Backup. `roundPackTotal` / `PACK_ROUND_PAIRS` in `lib/layout/outputs.ts`; rows also carry `backup_estimate` (history only) and `round_up`.
- **Draft and Final:** a layout is Draft until an admin or ops manager presses
  **Mark as final** (card at the top of the layout page, with a confirm). There
  is no automatic switch by date. Marking needs a saved layout and no unsaved
  Plan edits, and marks the version the page shows (a newer save by someone else
  is refused with "reload"). Who and when are stored (`final_at`, `final_by`) and
  a "Marked as final (version N)" line goes in the change log.
  - While Draft, **Save layout** is a plain save: new version, change-log lines,
    no reason.
  - While Final, every save (and restore) needs a reason of at least 3 letters,
    is marked last-minute, and is listed in the **Changed after final** banner
    (layout page, History tab, event page card count, share link). The banner
    lists last-minute changes since the current final mark only; older ones stay
    in the change log, marked last-minute.
  - **Unmark final** (admin/ops) needs a reason of at least 3 letters and logs
    "Unmarked final (was final since …)" with the reason. The layout is Draft again.
  - From 1 day before the event start (MYT, Asia/Kuala_Lumpur) to the last event
    day, a Draft layout shows a yellow note: "Event starts tomorrow — mark the
    layout as final when it's agreed." (on the start day and after: "Event has
    started — …"). Nothing is locked.
  - Pure helpers in `lib/layout/status.ts` (`layoutStatus`, `finalReminder`,
    `changesSinceFinal`); API `POST /api/events/<id>/layout/final`
    (`{ final, base_version, reason }`).
- **History:** every save is a version with who, when and what changed. Old
  versions can be viewed and restored; a restore creates a new version.
- **Share link:** view-only at `/layout-view/<token>`, always shows the latest
  saved version, no login. The header shows **Draft**, or **Final** with the date
  it was marked (no name). It has the same 3D view as the admin page (see below),
  with sock photos off to start. The token is 24 random bytes. Regenerate
  invalidates the old link. The public page shows no names and no notes beyond
  the fixture and SKU names it already lists. Path is allowed in `proxy.ts`.
- **Fixture height:** optional, in the fixture's own unit (the Height field on
  `/admin/fixtures`). Empty = a default picked from the fixture's name (in
  `lib/layout/heights.ts`): grid wall panel 1.8 m, hanging rack 1.5 m, table
  0.75 m, shelf 1.2 m, bin 0.6 m, POS counter 1.0 m, banner 2.0 m, patch station
  0.9 m, anything else 1.0 m. The card and form show "(default)" when it is used.
  Name words match whole words only ("cabinet" is not a bin). Height is used
  only by the 3D view. Grid-square fixtures store height in squares of the
  event's cell size, while the defaults are always metres.

### 3D view

A third-dimension picture of the plan, on the **3D view** tab (admin) and in the
share page. It is built from the same saved content as the editor and changes
nothing.

- **What it draws:** the booth floor at its true size (booth units), a light grid
  on the floor, each placed fixture as a box on its footprint, rotation and height,
  in its library colour, with its name above it. A fixture set to **Pegboard rack**
  is drawn as a rack instead (see "Pegboard racks" below). A fixture set to **Counter
  (Table)** is drawn as the event Table (see "The event Table" below). Box fixtures
  are unchanged. Zones are drawn on the floor, and
  a zone whose label contains "Entrance" is drawn in green.
- **Front:** the Entrance side when a zone is labelled "Entrance" (the edge nearest
  to it). Otherwise the bottom edge of the plan. The front edge has an amber line
  and the caption says which edge it is.
- **Camera:** Top, Front, Corner, and **Reset view** (re-frames the current angle).
  **Zoom out (−)**, **Zoom in (+)** and **Fit** (whole booth in view, same angle) sit
  beside them. Each press zooms about 20% towards or away from the booth; holding a
  zoom button keeps zooming. The min and max distance limits still apply. With the
  picture focused (click it), **+** or **=** zooms in and **−** zooms out. Zoom
  buttons are 40 px square. Mouse: drag to turn, scroll to zoom, right-drag to move.
  Touch: one finger turns, pinch zooms, two fingers move.
- **Show sock photos:** the assigned SKUs' photos as small tiles, on the front face
  of panels, racks and shelves, or on the top of tables, bins and POS counters. Up
  to 12 per fixture. Photos load only when this is switched on. A photo that cannot
  load (for example, the image host blocks it) shows the SKU on white instead.
  **Off by default on phones** on the admin page, and off on the share page.
- **Download image:** a PNG of the current view, for sharing.
- **Unsaved changes:** the 3D view shows the **last saved version**. If the Plan
  has unsaved changes, a note says so. The Plan stays loaded when you switch tabs,
  so those edits are kept until you save or leave the page. (Before this change,
  switching tabs discarded them.)
- **Read-only:** nothing in 3D can be edited, saved or versioned. It reads the
  layout and the SKU photos only. No Office stock and no event stock is touched.
- **Loading and speed:** three.js (pinned to 0.187.0 in package.json) loads only when
  the 3D view opens, on the client (`components/layout/View3D.tsx`). The scene is
  simple boxes and flat tiles; photos are 128 px. A frame is drawn only while the
  camera moves. The pure geometry (heights, front edge, floor, cameras) is in
  `lib/layout/scene3d.ts`, and `npx tsx scripts/test-layout-scene3d.ts` checks it.
- **Needs WebGL.** If the browser has none, the 3D view shows a message and the
  2D plan still works.
- **Known limits:** the photos need the image host to allow cross-origin loading
  (Shopify and Supabase do). Otherwise the SKU placeholder shows. The 3D view was
  checked in a headless browser with mock data, not on a phone with live data.

- **Load into event stock:** "Load stock list into event stock" opens the
  existing Add stock flow on the event page, pre-filled. Nothing is added until
  you confirm. Patches are skipped. Disabled if the event is closed or the list
  is empty. Event POS, event stock and event close counts are unchanged.
- **Known limits:** the phone drag path is tap-to-place; print output and photo
  upload were not checked against live data before the migration is applied.
  The 3D view is described above.

### Auto and Manual colours (pegboard racks)

- **Mode per rack:** every pegboard rack is **Auto** or **Manual**. The inspector shows an **Auto** pill above the rack's colours, or a **Back to auto** link when Manual.
  It is stored as `colour_mode` inside the layout content (no table, no migration). **New racks start
  Auto.** A rack saved before this change is **Manual if it already has colours** and Auto if it has
  none, so nothing existing changes by surprise.
- **When Auto fills colours and hooks:** when the layout page opens (saved layout, not Final); when a
  product type is given to an Auto rack (into the unsaved draft, so it shows as unsaved changes); and
  when **Back to auto** is pressed on a Manual rack (also into the draft).
- **Ranking, best first** (`rankTypeColours` in `lib/event-history/ranking.ts`, per product type):
  1. Past events, pairs per event day. Sheet and Shopify rows use `event_history_items` (`is_pair`
     true). XCMS events use their POS lines (`pos_sale_items`, voided sales excluded). Events that
     ended in the last six months count **double**. An event counts only if it has colour data for
     the type.
  2. If at least **3** such events share the laid-out event's category, only those are used;
     otherwise all of them.
  3. Fewer than **5** colours with history: topped up from consignment sales (pairs in the last
     90 days, test stores left out) to 5.
  4. Then every other active, non-collab colour of the type, in SKU order, so the rack is never empty.
  Collabs and patches are never offered (`isLayoutColour`). Office (HQ) stock is never read.
- **Hooks:** the rack's hooks are shared by score. Every colour gets at least one hook, better sellers
  get more, and the rack's limit and any pinned board are respected. Pairs per hook are unchanged.
  On a rack with several types, the types take turns so each one is shown.
- **Labels:** the rack's **Auto** pill, when tapped, shows one short line per colour with its reason, e.g. "Sold 42 pairs over 6 past event days". Reasons are worked out on each refresh and are not stored. The per-colour Auto tags are no longer shown.
- **One rack per colour:** a colour (product) can be on only one **pegboard rack** in a layout. Tables and
  boxes are not included.
  - **Auto** goes through the racks in **plan order** (top-left first: row by row from the top, then left to
    right). A colour another rack already has is skipped, and the next best seller of that type is taken. Manual
    racks keep their colours, and Auto never takes a colour a Manual rack has (nor one held by an Auto rack that
    is not refreshed this time). Changing a rack's panels also refills it (see **Panels**).
  - **Picker** ("+ Add colour"): a colour another rack has is greyed out, labelled "on Regular rack 2", and cannot
    be picked on this rack.
  - **Duplicate** on a pegboard rack copies the rack with **no colours**, as Auto, and refills it.
  - **Old duplicates** (a colour already on two racks before this rule): the Plan and the rack panel show a
    one-line warning, "Aqua Blue is on 2 racks". The layout still loads and saves. Auto racks fix it on their next
    refresh (the first rack in plan order keeps the colour). Manual racks are left for you to change.
  - **A new duplicate cannot be saved.** The save (and Restore) is refused with "X is on Regular rack 1 and Regular
    rack 2. A colour can be on only one rack…". A save that keeps an old duplicate, or removes one, is fine.
  - Code: `lib/layout/rack-colours.ts` (holders, picker blocks, warnings, the save guard), `lib/layout/auto-colours.ts`
    (`taken` set and plan order). Tests: `npx tsx scripts/test-layout-rack-colours.ts`.
- **Manual switch:** a change to a rack's colours, hooks or board makes it **Manual**. Auto then never
  touches it until someone presses **Back to auto** on that rack. The save route enforces this too.
  Changing a rack's product type on an Auto rack refills it and does not make it Manual.
- **Final:** Auto does nothing on a Final layout (no refresh, no Back to auto, no reasons). Marking
  the layout Final freezes everything.
- **Versions:** when a refresh changes any Auto rack, it saves a normal new version with one history
  line per rack, e.g. "Auto colours: Regular rack 1 (Half) refreshed from latest sales". If nothing
  changed, no version is created. A ranking can move each day because the 90-day sales window moves,
  so a day with new sales can create a version.
- **Unsaved changes:** Auto never saves over someone's unsaved edits. Its result is merged into the
  unsaved draft instead, and **Save** keeps it.
- **API:** `POST /api/events/<id>/layout/auto` (super_admin and ops_manager). `{ mode: "save", base_version }`
  refreshes the saved layout (409 if the version is stale). `{ mode: "draft", content, rack_ids? }`
  returns the result for unsaved edits and saves nothing. The layout save also takes `auto_rack_ids`.
- **Code:** `lib/layout/colour-mode.ts` (modes, server guard), `lib/layout/auto-colours.ts` (pure planner
  and apply), `lib/layout/auto-server.ts` (loads history and sales, saves), `components/layout/RackHookEditor.tsx`
  (Auto pill, Back to auto). **Tests:** `npx tsx scripts/test-layout-auto.ts` and `npx tsx scripts/test-event-history.ts`.
- **Not checked here:** the on-screen tags and the unsaved-changes merge were not exercised in a browser
  against live data. Check them on the deployed site before relying on them at an event.

### Parts library (`/admin/parts`, admin + ops)

Parts are display equipment: stands, pegboard panels, base boards, light rails,
bulbs, hooks, foamboard, extension cords. They are kept apart from products,
location stock, Office (HQ) stock and event stock. Nothing on these pages reads or
changes those.

- **Regular and wide are separate parts** (for example "Pegboard panel – regular"
  and "Pegboard panel – wide"). The name is unique (case and spaces ignored).
- **Owned quantity changes only through "Adjust owned"**, with a reason of at
  least 3 letters. Every change is logged in the adjustment log (who, when, +/−,
  owned before → after, reason). The database refuses a change that would take
  owned below zero.
- **Load starter parts** adds the 17 starter parts with 0 owned, skipping any that
  already exist.
- **Pairs per hook** (on the same page) is saved in `public.settings`
  (`layout_hook_pairs_medium_crew_half` 6, `layout_hook_pairs_medium_ankle` 8,
  `layout_hook_pairs_short` 5). No migration needed; the code defaults apply until
  it is saved.
- Code: `lib/layout/parts.ts` (pure), `lib/layout/parts-server.ts`, the SQL function
  `layout_part_adjust`, APIs under `/api/parts`.

### Fixture recipes, styles and stand sharing

- **Recipe** (on each fixture in Fixtures): the parts for one copy of the fixture,
  part × qty, with a role. Exactly **one stand part, qty 2** (one each side), at
  most **one pegboard panel part** (hooks are counted from it), no duplicates.
  Saving a recipe is separate from the fixture's own Save.
- **Accessories** (the old free-text list) still work and still show.
- **3D style**: Box (plain), Pegboard rack, Counter (Table), **Spinning wheel** or **Drop ball**
  (the last two are display props that hold no stock, see "Display props" below). **Top board image** (optional, https)
  is used for the logo board on a 2 m rack; empty = black with the fixture name.
- **Load starter recipes** sets the recipe on the four racks, matched by name
  (Regular rack, Wide rack, Short regular rack, Short wide rack), and sets them to
  Pegboard rack. A fixture that already has a recipe is skipped, not overwritten.
  It also sets **Table** to Counter with display capacity 0 (even when the Table
  already has a recipe), and adds the Table's recipe if it has none.
- **Optional lines**: a recipe line marked *Optional* is left out of a placed fixture
  when that fixture's option is off. On the Table this is the two patch machines.
- **Stand sharing** (`lib/layout/racks.ts`): racks that touch side by side in a
  straight run, with the same rotation, the same height and the same stand part,
  share the stand between them. **N racks in a run need N + 1 stands.** A 1 m rack
  never shares with a 2 m rack. The checklist and the 3D view use the same runs.
- **Rack height** when the fixture has no stored height: a name with "short" is
  1 m; any other rack is 2 m. (The general name default of 1.5 m for "rack" in
  `heights.ts` is not used for pegboard racks.)

### Parts kinds: equipment and consumables

- **Equipment** comes back. Losses are confirmed against owned quantity.
- **Consumables** are used up at events: Ziplock bags, Patches (24 designs), Free
  socks. They stay on all three checklist stages and the parts list, but a short
  return is never a loss, and **Confirm losses** never reduces them. The database
  function skips them too, so this holds even when called directly.
- Set the kind on the Parts page (Kind). Starter parts come with the right kind.

### Hooks and capacity

- **Hooks per panel is set per rack** (Plan → rack inspector). Each pegboard rack has
  **Hooks per panel: 6 | 7** under the **Stock panels: 3 | 4** toggle. It saves the rack's own
  value, `hooks_per_board` on the placed rack. A rack with nothing saved shows the layout default.
  Code: `setRackHooksPerPanel` in `lib/layout/rack-panel.ts`.
- **Layout default** (Plan): the layout-wide "Hooks per board" select is gone. The default is
  still stored as `content.hooks_per_board` (6 unless an old layout saved 7). It applies only to racks
  with no value of their own. **New and duplicated racks start with nothing saved**, so they follow the
  layout default (6 on a new layout).
- **Hook type is per rack** (Plan → rack inspector, next to Hooks per panel): **Hook type: Medium | Short**, saved as `hook_type` on the placed rack. New and duplicated racks start at Medium. A rack with nothing saved uses the layout's stored type (`content.hook_type`, Medium on all live layouts). The layout-wide Hook type select is gone. Pairs per hook: Medium = 8 ankle, 6 crew / half / others; Short = 5 for every type. Hooks, pairs, Auto fill, Manual trim, the Parts list hook lines, outputs, stock list, backup, 3D and the share link all follow each rack. Changing the type keeps the hooks and changes the pairs. History: "Regular rack 1: hook type medium → short". Test: `npx tsx scripts/test-layout-hook-type.ts`.
- **Hooks needed** = the rack's panels (see **Stock panels** below) × its hooks per panel, counted as
  **Hook – medium** or **Hook – short** on the Parts list. Each rack is counted with its own value.
- **The real racks (17 Dec 2026, Vaernand):** Regular rack and Wide rack (2 m) have **5 pegboard panels**. Socks
  usually hang on the **top 3**; the **4th panel is optional** (Stock panels 4); the **5th is always empty**.
  Short racks (1 m) have 3 panels, all stocked (unchanged).
  Rule (`rackPanels`, `DEFAULT_STOCK_PANELS`, `MAX_STOCK_PANELS` in `lib/layout/rack-hooks.ts`): on a recipe with
  **4 or more** panels, no stored `panels` = **3** stock panels; stored `panels: 4` = 4; stored `panels: 3` stays 3.
  A recipe with fewer than 4 panels stocks all of them. This applies to every layout, old and new (a 4-panel
  recipe also defaults to 3). No migration: the default lives in code. The starter recipe
  (`lib/layout/recipes.ts`) says 5.
- **Stock panels (3 or 4)** — on any pegboard rack whose recipe has **4 or more** pegboard panels
  (`offersStockPanels`). The inspector has a **Stock panels: 3 | 4** toggle under the header; default **3**
  (missing = 3). Choosing **4 saves `panels: 4`**; choosing **3 removes the field**. An old stored `panels: 3`
  stays 3. The zod check allows 3 or 4 only, and the save strips it from any other fixture (`withoutStrayPanels`).
  - The rack always keeps all its recipe's pegboard panels physically (5 on a 2 m rack). Stock starts from
    the top, so Board 1 is the top panel; every panel below the stock panels is left empty (2 with 3 stock
    panels, 1 with 4 on a 5-panel rack).
  - Hooks on the rack = stock panels × the rack's hooks per panel: **18 by default** (3 × 6; 21 at 7), 24 when set
    to 4 (28 at 7). Pairs follow the same hook rules (8 per hook for ankle, 6 for crew, half and others; Short 5).
    The Parts list always counts the rack's full recipe of pegboard panels (**5 per 2 m rack**), whatever the toggle
    says; only the hook line follows the stock panels ("Regular rack: 3 stock panels × 6 hooks = 18 Hook – medium").
    Outputs, the stock list, backup, share link and 3D follow the stock panels.
  - **Pinned boards:** boards = the stock panels (boards 1–3 by default, 1–4 when set to 4; never a bare panel).
    A colour pinned to a board below the stock panels (Board 4 on a 3-stock-panel rack) reads as Any board, and
    the rack panel shows one line saying so. It stays on Board 4 if the rack is set to 4.
  - **Old layouts (no `panels`)** now read as 3 stock panels. On the next open: **Auto** racks are refilled to the
    smaller capacity by the page-open refresh (a normal new version with the usual Auto history lines). **Manual**
    racks are read trimmed (`rackHooks` uses `trimToFit`: one hook at a time from the colour with the most hooks,
    ties to the first colour) and the rack panel shows "Hooks trimmed to fit 3 panels" (`stockPanelFit` in
    `lib/layout/rack-panel.ts`, not stored; the saved hooks are not rewritten until someone saves). **Final**
    layouts are frozen as before (Auto does nothing). Event stock (`location_stock`) is never touched.
  - **Trimming (Manual racks):** going 4 → 3 when the colours hold more hooks than fit takes hooks off one at a
    time from the colour with the most hooks first (ties: the first colour in order), until they fit. The
    rack panel shows "Hooks trimmed to fit 3 panels" (not stored). Going 3 → 4 trims nothing.
  - **Auto racks** are refilled to the new capacity and stay Auto (a panel change is not a hand colour
    change). **Back to auto** and the page-open refresh work as before.
  - **History:** "Regular rack 1: stock panels 3 → 4" (or "4 → 3", then the hook lines for any trimmed colours).
- **Hooks per panel 6 | 7** (per rack, same rules as the stock panels):
  - **7 → 6** on a Manual rack trims hooks from the colour with the most hooks first (ties: the first
    colour in order), one at a time, until the rack fits 6 per panel. The rack panel shows
    "Hooks trimmed to fit 6 hooks per panel" (not stored). **6 → 7** trims nothing.
  - **Auto racks** are refilled to the new capacity and stay Auto.
  - Board pins stay as they are: a board is a panel, and the panel count does not change.
  - **History:** "Regular rack 1: hooks per panel 6 → 7", shown only when the rack's effective value
    changes (a rack on the layout default reads the default's value). Then the hook lines for any trimmed colours.
  - Test: `npx tsx scripts/test-layout-hooks-per-panel.ts`.
  - Code: `rackPanels` and `trimToFit` in `lib/layout/rack-hooks.ts`, `setRackPanels` in `lib/layout/rack-panel.ts`,
    the 3D geometry in `lib/layout/racks.ts` (`slots`), `withoutStrayPanels` in `lib/layout/rack-hooks.ts`.
    Tests: `npx tsx scripts/test-layout-rack-panels.ts`, `npx tsx scripts/test-layout-rack-5-panels.ts` and
    `npx tsx scripts/test-layout-stock-panels-default.ts` (default 3: 18 hooks, 5 panels on the Parts list,
    `panels: 4` = 24, old layouts Auto refill / Manual trim, Board 4 pins, short racks, history).
- **Hooks per colour** (pegboard racks, inspector "Colours"): each colour on a rack has − / + buttons for its whole hooks and × to remove it. Pairs are read-only: **pairs = hooks × pairs per hook** for the colour's type (Medium: 8 for ankle, 6 for crew, half and other types; Short: 5 for all). Saved in the layout content as `hooks` (colour id → hooks). No migration.
- **Limits:** the hooks given out never go over the rack (panels × the rack's hooks per panel), or over
  a board for colours pinned to it. The + button stops at the limit (its tooltip gives the reason, e.g. "Board 2 is full: 6 / 6 hooks"). − stops at 0. A new colour takes 1 hook if the rack has one free, otherwise 0. The inspector header reads "17 / 24 hooks · 112 pairs" (hooks used / hooks on the rack, and pairs on display), live.
- **Boards** (Board 1 = top): a colour is pinned to a board or left on Any board. The inspector has no board picker or per-board lines, so pins cannot be changed there. Existing pins still apply, keep their hooks on the board, and show in 3D. Any-board colours fill the free hooks from the top board down. Board choices never change the stock totals.
- **Automatic split** (`autoSplitHooks`): the rack's hooks are shared evenly between the chosen colours, leftover hooks to the first colours in order, whole hooks only. It is no longer a button in the inspector; Auto racks already split their hooks from sales.
- **Older layouts (pairs only):** on load, each pegboard rack is converted to hooks =
  ceil(pairs ÷ pairs per hook), capped to what fits. A typed rack shows "Converted from typed
  pairs; check hooks." until the layout is saved. Converting is not a change until saved, and
  the change log does not count it. Automatic-split racks convert without the note.
- **History:** a hook change is a change-log line, e.g. "Regular rack 1: Kids Aqua Blue
  3 → 5 hooks (30 pairs)". A board change reads "Regular rack: … on Any board → Board 2".
- **Display pairs for a pegboard rack** (Outputs, CSV, 3D view, Load stock list) = its hooks ×
  pairs per hook. Outputs shows, for example, "Regular rack: 3 panels × 6 hooks = 18 hooks,
  7 given out → 52 pairs". Backup is still added on top.
- **Old layouts (hooks per panel):** a layout saved at 7 on the layout keeps 7 on every rack with no value
  of its own. Nothing changes until someone edits a rack. A rack's saved value (6 or 7) is kept. The
  layout default is still read from `content.hooks_per_board`, so an old layout at 6 is unchanged.
- **Unchanged:** racks without a pegboard recipe, tables and boxes keep their current
  behaviour (display capacity, typed or automatic pairs). The Parts list still counts
  Hook – medium/short from panels × each rack's hooks per panel, not from the hooks given out.
- Code: `lib/layout/rack-hooks.ts` (limits, split, conversion; pure), `lib/layout/hooks.ts`
  (pairs per hook), `lib/layout/boards.ts` (3D placement), `components/layout/RackHookEditor.tsx`
  (inspector colours), `lib/layout/rack-panel.ts` (− / + steps, removing a colour, the header line, stock panels and hooks per panel; used by the inspector). Tests: `npx tsx scripts/test-layout-hooks.ts`, `npx tsx scripts/test-layout-boards.ts`, `npx tsx scripts/test-rack-panel.ts` and `npx tsx scripts/test-layout-hooks-per-panel.ts`.

### Extras and the Parts list

- **Extras** (Plan → Extras): parts not tied to a fixture, for example Foamboard 3
  or Extension cord 2. Saved in the layout content. A part can be listed once.
- **Parts list** (Checklist tab): needed per part = recipes of every placed fixture
  (stands by sharing) + hooks + extras. Shown against owned: a red "short" when
  needed > owned. Stand and hook notes are shown above the table ("3 racks in a row
  → 4 stands"). CSV and Print on the tab.
- A part missing from the library shows as a warning, not a silent zero (for
  example "Add Hook – medium to the parts library").

### Packing checklist (Checklist tab, share link)

Three stages per event, separate from layout versions:

- **Editable amounts** (Checklist tab; **super admin and ops manager**; not on the share
  link): each line has **Edit amount**. Enter how many to bring for this event (a whole
  number from 0 to the recipe amount) and a reason (at least 3 letters). The line then
  reads **Bring 3 of 4** with an **Edited** tag: tap it for who, when and why.
  **Reset to recipe** removes the amount. It is saved as a normal layout version, with a
  history line such as "Checklist: Pegboard panel – regular 4 → 3 (Booth is smaller this
  time)"; a reset reads "(reset to recipe)". Stored in the layout content as
  `pack_overrides` (keyed by part id), so there is no migration. Old layouts have none and
  behave as before.
  - An amount can only go **down**. The server checks it against the recipe amount and
    stamps who and when; an unchanged amount keeps its stamp.
  - Every use of "needed" follows the edited amount: the tick, progress (x/y), missing
    (needed − returned), losses, the Parts list (needed, short, CSV), the event page
    Layout card and the share link.
  - **0 = not bringing**: the line leaves the three packing stages and their totals, and
    stays on the Parts list as "Not bringing (recipe N)". Set it back with **Reset to recipe**.
  - Counts already recorded are kept as they are. If the amount drops below a recorded
    count, that count is shown and the line counts as done.
  - Each line is separate. Lowering a panel does not change its hooks: set the hook
    line's amount on its own if needed.
  - Blocked while the Plan has unsaved changes (a save would reload the Plan and drop
    them). Save or discard the Plan first.
  - The **share link** shows the edited amount ("Bring 3 of 4 (edited)") and cannot change
    it: its count route takes only stage, part, qty and name, and checks each count against
    the edited amount.
- **Packed at office**, **Set up at booth**: a tick (= needed; untick = 0) or a
  partial count per line.
- **Packed back**: the count that came back per line. Missing = needed − returned.
- Every count is an **append-only log row**: who, when, the new count and the one
  before, and whether it came from XCMS or the share link. Nothing is overwritten.
- **Progress** per stage (for example 18/24) on the Checklist tab and on the event
  page Layout card. A stage counts a line done in the first two stages when the
  count reaches needed, and in the third once a returned count is entered.
- **A stage remembers the layout version it started on.** If the layout is saved
  later, the stage shows **"Layout changed since packing started"** with the lines
  added, removed or changed. A save with no change to the parts list shows
  "Layout saved since, parts list the same".
- **Confirm losses** (**super admin only**; ops see the lines but not the button):
  for each **equipment** line, the outstanding loss (needed − returned − already
  confirmed) reduces that part's owned quantity, with a reason, in one transaction.
  Consumables are skipped (see "Parts kinds"). Nothing
  reduces owned quantity automatically. Running it twice does not double-count.
  If a part has fewer owned than the loss, nothing is changed and the message says
  so: fix the owned count, then confirm again.
- **Share link (setup team)**: the same view-only link. They type their name once
  (kept on that device) and every tick is stamped with that name and the time.
  They cannot confirm losses or change parts, recipes or the layout. Limit: 600
  share-link counts per event in 10 minutes. **Regenerating the link stops the old
  ticks** (the token is the key). The public view shows counts and progress only:
  no owned quantities, no losses, no names of who typed.
- Code: `lib/layout/pack.ts` (pure), `lib/layout/pack-server.ts`, `components/layout/LayoutChecklist.tsx`,
  `components/layout/ShareChecklist.tsx`, APIs under `/api/events/<id>/pack` and
  `/api/layout-view/<token>/pack`.

- **Packing photos** (migration `supabase/migrations/20261220_event_pack_photos.sql` — **NOT APPLIED**; the operator applies it after an OK). Two stages, **Pack-out** and **Pack-back**, up to 10 each. Admin Checklist tab: **Add photos** (multiple files), thumbnails, tap to view, **Delete** (confirm; every delete logged in `event_pack_photo_log` with who, when and an optional reason). Setup team share link: add and view only, never delete. The browser shrinks each photo to about 1600 px wide JPEG first (`lib/client/compress-photo.ts`); the server checks the real file type from its bytes and refuses anything over 5 MB. Files live in the private bucket `event-pack-photos`; photos are shown through signed URLs that expire after 10 minutes. The progress line reads "Photos: 3 out · 0 back". Code: `lib/layout/pack-photos.ts`, `lib/layout/pack-photos-server.ts`, `components/layout/PackPhotos.tsx`. Test: `npx tsx scripts/test-pack-photos.ts`.

### The event Table (counter)

A mobile counter, not a display. It holds no sock stock.

- **Stock rule:** a Counter fixture adds no pairs and no colours to the stock list.
  Its display capacity is 0 (set by Load starter recipes) and Outputs ignore it
  even if a capacity or colour is stored. Its parts still go on the parts list.
- **Recipe** (Load starter recipes, or edit it on the fixture): Patch machine × 2
  (optional), Patches display board × 1, Card terminal × 1, QR display × 1, Company
  phone × 1, Fake leg (sock display) × 1, Patches (24 designs) × 24, Ziplock bags × 1,
  Free socks × 1. Every quantity is editable.
- **Bring patch machines** (in the layout inspector, on a selected Table): on by
  default. Off drops the two patch machines from the parts list and all three
  checklist stages. Saved in the layout content and logged in history as
  "Table: bring patch machines on/off".
- **Patches** (same inspector, Table only, 15 Dec 2026): a checkbox that sets the
  fixture's `patches` flag, the same flag racks used to carry. On: the plan shows
  "· patches" on the Table, the stock list notes patches with no count, and the 3D
  view draws a small patch board on the front-right of the top (on a tray). Off: none.
  Logged in history as "Table 1: patches on" / "Table 1: patches off" (numbered like the
  other fixture lines). No migration: it is a field in the layout content.
- **3D**: a 4 × 2 × 3 ft black cabinet on castors (five across the front, two on
  each short end); a front sticker of diagonal black and white stripes with yellow
  strips top and bottom and the logo in the centre (the fixture's top image when
  set, else the XOCKS logo file); fold-out wing shelves on both short ends a little
  below the top; an open back with two bays and a middle shelf in the left bay; white
  clips on both sides; a cable hole in the top board 100 mm in from both edges at the
  back-left corner; the Patches display board on the back half of the top, leaning
  back on a tray; a QR display post and sign beside it; two patch machine blocks on the
  front half of the top when the toggle is on; a small patch board on the front-right of
  the top when **Patches** is on. The QR sign is a **placeholder pattern**,
  not a real code.
- Code: `lib/layout/counter-view.ts` (pure geometry), drawn in
  `components/layout/View3DScene.tsx`. Tested in `scripts/test-layout-parts.ts`.

### Pegboard racks (3D)

- Built from the fixture size and its recipe: a black base board across the full
  width and depth; a bottom small panel; two stands at the sides (drawn only where a
  stand is shared once); pegboard panels stacked between the stands (black, with a
  light hole pattern); hooks in rows (panels × the rack's hooks per panel: 6 or 7 per panel); on 2 m racks a
  top logo board (the top board image, or black with the fixture name) and a light
  rail with the recipe's bulbs as small warm-white lights; on 1 m racks a second
  small panel on top and no light rail.
- **5 panels (2 m racks):** every recipe panel is drawn (5), spaced to fit the same 2 m height (same logo
  board and light rail). Hooks and socks are on the **top 3** stock panels by default; the **bottom 2** are drawn
  bare (the **bottom 1** when the rack is set to Stock panels 4).
- **Stock panels** (toggle, default 3): all the recipe's pegboard panels are drawn, and the panels below
  the stock panels are left bare (no hooks, no socks). Hooks and socks fill from the top board down (Board 1 =
  top). The top logo board and light rail stay. The hooks are drawn on the stock panels only (18 at 6 per panel,
  21 at 7; 24 / 28 when set to 4).
- A rack with no recipe draws with the defaults: 4 panels, a top board and a light
  rail with 4 bulbs (1 m racks: 3 panels, 2 small panels, no bulbs).
- **Show sock photos** puts one small card per hook on the rack, cycling through
  its colours. The top board image loads whether or not sock photos are on.
- Holes are drawn on a 5 cm grid (not the real 25 mm pitch), to keep the phone
  drawing light. The camera, PNG download and the share link are unchanged.
- Pure geometry: `lib/layout/racks.ts` and `lib/layout/pegboard-view.ts`, tested by
  `npx tsx scripts/test-layout-parts.ts` and `npx tsx scripts/test-layout-pegboard-view.ts`.

### Display props (spinning wheel, drop ball, stock box)

Three display props. They hold no sock stock.

- **Seeded** by `20261219_layout_wheel_dropball_fixtures.sql` (see the Database list above):
  **Spinning wheel** (style `wheel`, 60 × 60 cm, 180 cm high), **Stock box** (style `box`,
  70 × 75 cm, 50 cm high, colour #B08A5A, plain cardboard), **Drop ball** (style `dropball`,
  80 × 28 cm, 150 cm high). Quantity owned and display capacity start at 0. Size and quantity
  owned are editable on `/admin/fixtures`; the style picker there offers Spinning wheel and Drop ball.
- **Stock rule (one place):** `holdsNoStock()` in `lib/layout/types.ts`. A prop is a counter,
  a wheel or a drop ball by style, or any fixture with `no_stock = true` (that is how the Stock
  box is a prop while its style stays `box`). Nothing else reads the style for this.
- **Left out of:** the stock list, Auto colours (they have no pegboard panels), and backup maths.
  Pairs and colours are never added, even if a prop were given a product. **Counted in** the
  fixtures used vs owned table and the over-owned warning (a prop is used like any fixture).
- **Plan:** shows the footprint with the name. Tapping one opens a panel with only the name and
  size, and Rotate / Duplicate / Delete. No Type, colours, hooks or patch-machine toggle.
- **3D view:** drawn in three.js like the pegboard racks, with no photos or external images.
  The pure geometry is `lib/layout/special-view.ts`, and `npx tsx scripts/test-layout-props.ts`
  checks it without WebGL.
  - **Spinning wheel:** black tripod (three thin legs to three corners of the footprint, and a
    centre pole). A wheel 80 cm across, facing the front, centre at 140 cm: twelve segments that
    cycle dark red, blue and yellow clockwise from the top, a white rim, a white cap with a dark
    plus sign, and a small red pointer at the top. The labels are a canvas texture, in this order
    clockwise from the top: TRY AGAIN, 8% DISCOUNT, 10% DISCOUNT, FREE GIFT, 5% DISCOUNT,
    1 FREE SOCKS, then the same twelve-label cycle again.
  - **Drop ball:** a board 80 × 150 cm on a thin A-frame behind it, so the 28 cm depth is the
    stand. Green frame, cream face, red header "Drop Balls Here!", 52 orange pegs in staggered
    rows (one instanced mesh), 8 numbered slots (red bars between them) above a green base with
    white XOCKS, and "XOCKS BORN FOR SOCKS" up the left frame. The face is a canvas texture.
  - **Stock box:** the plain box, in its own colour (#B08A5A).
  - Each prop is drawn at its **true footprint** (the stored width and depth, centred in its plan
    box). The plan box is rounded up to whole grid cells, as for every fixture, so on a 0.5 m
    cell an 80 cm board sits in a 1 m box. The height is the stored height, else 180 cm (wheel) or
    150 cm (drop ball).
- **Share link and Front / Top / Corner cameras:** same as the other fixtures. The share page uses
  the same 3D component, so the props show there too, with no stock figures.
- **Known limits:** the wheel's labels are radial (they read outward from the centre, so the
  bottom segments read sideways). The 3D view was checked in a headless browser with mock data,
  not on a phone with live data.

#### Stacked Stock boxes (stack)

One placed Stock box can stand for a stack of 1–6 boxes on top of each other. Stored as
`stack` on the placed fixture in the layout content (no table, no migration).

- **Who can stack:** only a box fixture with `no_stock = true` (the Stock box; a missing style
  counts as a box). Any other fixture, including the wheel, the drop ball and the Table, has
  no `stack`: `withoutStrayStacks()` (`lib/layout/stacks.ts`) strips it on save, and `stackOf()`
  reads it as 1 anyway.
- **Stored value:** `stack` is a whole number 1–6 (`lib/layout/validate.ts`, zod). A value of 1
  is saved as missing, so an unstacked box saves exactly as before. Missing = 1 everywhere.
- **Inspector (Plan tab):** tap a Stock box. Under Rotate / Duplicate / Delete is **Stacked**
  with − N + buttons (40 px, phone-friendly), default 1, min 1, max 6. The footprint stays the
  same, and the change is saved with the layout like any other edit.
- **Plan:** the label reads "Stock box ×3" when stacked; the footprint is one box.
- **Used vs owned and the over-owned warning:** a stack of N counts as N Stock boxes used
  (`buildOutputs`). The accessories of the Stock box are counted N times as well. "Stock box:
  5 used, only 4 owned" is the same warning as before, with the stacked count.
- **Checklist:** the Stock box's recipe × N (if it ever gets a recipe). A stack of 3 with a
  recipe of 2 crates needs 6 crates.
- **3D view:** N boxes of the Stock box's height on top of each other, same footprint and
  rotation, with a dark edge on each box so the boxes read as separate. The name sits above the
  top box. The camera frames the whole stack. The shared rule is `stackLevels()` in
  `lib/layout/stacks.ts`, used by `components/layout/View3DScene.tsx`.
- **History:** "Stock box 1: stacked 1 → 3" (the copy number is the order placed, as for every
  fixture line). Unstacking reads "stacked 3 → 1".
- **Stock and backup:** unchanged. A Stock box is a prop and holds no stock, stacked or not.
- **Old layouts** (no `stack` anywhere) behave exactly as before. Covered by
  `npx tsx scripts/test-layout-stacks.ts` (saves and loads, limits 1–6, stripping, used count and
  the warning, parts × stack, 3D heights, history line, old layouts).
- **Not checked in a browser:** the stepper and the 3D stack were not run on a phone with live
  data. Check them on the deployed site before relying on them at an event.

### Sidebar (admin)

The admin sidebar is grouped as: Overview · Consignment · Events · Central Market ·
Others · HR · Analytics · System. Each section header opens and closes (the
section with the current page always stays open). The open/closed state is kept in
this browser (`localStorage` key `xcms_nav_sections_open`); clearing site data
resets it to all open. Every page keeps its address and role rules. **Parts** sits
under Events.

## Payment receipts (store upload)

Stores pay Xocks their transfer amount (`xocks_revenue`) for each monthly invoice and
upload the proof of payment here. An admin confirms or rejects it in Payments.

**Store side** (`components/store/PaymentReceiptCard.tsx`, shown on the Commissions
page and the store profile's Past Invoices card; English only, not in the tour's
language switch)
- Unpaid invoices with an amount to transfer get an **Upload receipt** button in the
  invoice's header row, left of the **Invoice** button (outline style). It becomes
  **Upload again** after a rejection.
- The picker offers camera, photos or files. Accepted: JPG, PNG, WEBP, HEIC or PDF.
  Photos over 4 MB are resized in the browser (up to 2400 px, JPEG). A PDF over 4 MB
  is refused with a message; the store must send a smaller file.
- Upload goes to `POST /api/payments/receipts` (`period_id` + `file`). Re-uploading
  replaces the receipt for that invoice; the row id stays the same.
- Card states: **Receipt sent · Xocks will check it shortly** (with the file name);
  **Receipt rejected** with the admin's note; **Payment receipt verified by Xocks**
  once paid. A green note always tells the store to tap Upload receipt, or to send it
  to the WhatsApp group.
- Helper: `lib/receipts/prepare-file.ts` (type check, 4 MB check, image resize).
  The server enforces the same limits.

**Admin side**: Payments → the **Receipt** column shows **View** (the file) and the
Drive status under it: **Open in Drive**, **Drive: pending**, **Drive: failed — retry**,
or **Not in Drive — queue**.

**Admin upload on the store's behalf** (e.g. the store sent the slip on WhatsApp):
admins and ops managers get **Upload receipt** on every unpaid row in Payments (also in
the Receipt column when there is none, and **Replace receipt** after a rejection;
replacing a receipt still waiting for review asks first). Same file rules as the store
(`lib/receipts/prepare-file.ts`), plus optional bank reference, transfer date and notes
(saved in `store_notes`). It uses the same `POST /api/payments/receipts`: the store is
taken from the commission period (never the request), `uploaded_by` = the admin's user
id, status `submitted`, same storage naming. No "receipt submitted"
notification is sent for admin uploads; instead the Verify Payment modal opens straight
away to Confirm or Reject (unchanged). The table and modal show **Uploaded by <name>
(admin)** whenever the uploader is not the store's own user.

**Google Drive copy: only once the payment is approved.** Uploading (store or admin)
never copies to Drive and creates no `drive_uploads` row. **Confirm Payment** queues the
copy and uploads it right after the response (`after()`), with the scheduled worker as
backup. **Reject** never copies. If a rejected receipt already has a Drive copy (made
under the old copy-on-upload rule), the file is moved to the Drive **trash** (not deleted)
and its `drive_uploads` row is marked `removed` (Drive file id noted in `last_error`), so
it is never retried. This runs right after the reject and at the start of every worker
run (`removeRejectedReceiptCopies` in `lib/drive/purge.ts`). The Payments page shows
**Drive: copied when approved** until then. The queue (`lib/drive/queue.ts`), the worker
(`renderPaymentReceipt` returns nothing for an unconfirmed receipt), retry/queue
(`/api/drive/requeue`) and **Rename Drive files** all skip receipts that are not
confirmed; receipts are not part of the backfill. Test and inactive stores are not copied.
Needs migration `20261203_drive_uploads_removed_status.sql` (adds status `removed`).
One-off cleanup (Dec 2026): the two rejected receipts already in Drive, Montanic Adventure
Store Suria Sabah and Montanic Adventure Store SS2 PJ (both Nov 2026), are trashed by this
rule on the first worker run after deploy.

**Status and history:** the receipt row (`payment_receipts`) keeps `status`
(`submitted` / `confirmed` / `rejected`), `admin_notes` and `reviewed_by`. Confirming
marks the invoice paid. Nothing is deleted by a re-upload: the file in storage (bucket
`payment-receipts`) is kept under a new path, and the Drive copy (made on confirm) is replaced.

**Migration:** `supabase/migrations/20261116_drive_payment_receipts.sql` must be applied
before receipt copies can be queued. Until then the upload still works and the copy is
logged as `[drive-queue]` and not queued.

## Google Drive copies (delivery orders, invoices and payment receipts)

Every delivery order (DO), monthly commission invoice and store payment receipt is copied
to the XCMS Shared Drive, so the files can be found and opened without XCMS.

**What is saved**
- **Delivery orders: once received.** A DO gets a Drive copy when its status is
  `acknowledged` (received), whether or not the store has signed it. If a signed copy
  exists, that signed PDF is uploaded exactly as the store signed it; otherwise the
  normal DO PDF is uploaded. When the store signs a DO that is already in Drive, it is
  re-queued and the same Drive file is replaced with the signed copy. Drafts, confirmed,
  dispatched and delivered DOs are not uploaded.
- **Monthly invoices (`XCSM-###`).** The same PDF the store sees: the stored copy if
  one exists, otherwise generated from the data now.
- **Payment receipts: once the payment is confirmed.** The file the store (or an
  admin) uploaded, unchanged, with its own type (JPG, PNG, WEBP, HEIC or PDF). Submitted
  and rejected receipts are not copied; a rejected one already in Drive is trashed. The record is the receipt (`payment_receipts.id`), so
  each invoice has one Drive file that a re-upload replaces. See "Payment receipts".
- **Not saved:** daily sales reports, any store flagged as a test account, and any
  store that is not `active` (for example inactive or closed).
- There is no "packed" status in XCMS. A DO is queued when it is received
  (acknowledged) and again when it is signed.

**Folder layout** (inside the XCMS folder, `GOOGLE_DRIVE_FOLDER_ID`):

```
XCMS/<store_code> <store_name>/Delivery Orders/<store_name> – <Month YYYY> (<DO number>).pdf
                                  e.g. Niqez Store Enterprise – November 2026 (DO-2026-0062).pdf
XCMS/<store_code> <store_name>/Invoices/<store_name> – <Month YYYY>.pdf
                                  e.g. HYPRGROUND HOLDING SDN BHD – October 2026.pdf
XCMS/<store_code> <store_name>/Payment Receipts/<store_name> – <Month YYYY>.<ext>
                                  e.g. HYPRGROUND HOLDING SDN BHD – October 2026.jpg
```

**One naming style for every file**, with an en dash (–):
- **Invoice:** Month YYYY is the month the invoice covers (the October invoice is made on
  1 November but is named October 2026).
- **Delivery order:** Month YYYY is the month the DO was created, in Malaysia time (a DO
  created 31 Oct 2026 at 8.30 pm is November 2026). The DO number is in brackets, so
  several DOs for one store in one month have different names.
- **Payment receipt:** the invoice's month, with the file's own extension.
- Characters Windows and Drive do not allow (`/ \ : * ? " < > |`) are removed from every
  file name. Folder names are unchanged.
- Existing Drive files were renamed to these names with the one-off step below. Files
  uploaded after that get the new name directly.

**How it works**
- Saving a DO or invoice writes a `pending` row to `drive_uploads`. If that write
  fails, the record is still saved and the error is logged (`[drive-queue]`). Use the
  backfill, or the "queue" link on the record.
- **Uploaded right away.** When the row is queued by a store receiving (acknowledging)
  or signing a DO, a restock being received (`/api/restock/[requestId]/receive`), an
  admin edit that leaves a DO acknowledged, a new store's initial DO (created
  acknowledged), by an invoice being generated (Commissions → generate) or created
  on view (`/api/commissions/ensure`), or by an admin retry / queue
  (`/api/drive/requeue`), or an admin confirming a payment receipt
  (`/api/payments/receipts/[receiptId]/review`), that row is uploaded just after the response is sent
  (Next.js `after()`, `lib/drive/now.ts`). The user never waits for Google. It uses
  the same upload code as the worker, including "only mark done if not re-queued".
  Any error there is only logged (`[drive-now]`): the row stays `pending` with no
  attempt counted, and the scheduled worker retries it.
- **Monthly invoices:** after the 1st-of-month invoice cron queues its invoices, it
  runs the worker in the same invocation with what is left of the 40-second budget.
  Invoices it does not reach stay pending for the scheduled worker.
- Other places that queue (restock approve/dispatch, the AI chat, the backfill)
  still wait for the scheduled worker.
- **Clean-up runs first in every worker run.** Any `delivery_order` copy whose DO is
  no longer `acknowledged` (or no longer exists) is moved to the Drive trash and its
  queue row deleted. Any `payment_receipt` copy whose receipt is `rejected` is moved to
  the Drive trash and its row marked `removed` (kept as the record). A failed trash
  keeps the row for the next run.
- **Backup schedule:** `drive-uploads.yml` calls `POST /api/cron/drive-uploads`
  (scheduled every 15 minutes, but GitHub often runs it only every few hours). It
  picks up anything still pending: failed immediate uploads, retries, and rows
  queued elsewhere. Keep it. The worker takes the oldest-queued rows first and stops
  starting new ones after 40 seconds, so it finishes inside Vercel's 60-second limit.
- A re-queued DO **replaces the same Drive file**; it never makes a second copy. The
  file id is kept in `drive_uploads.drive_file_id`.
- **Retries:** a failure adds 1 to `attempts` and stores `last_error`. The row is
  retried on the next run. After 5 failures it is marked `failed` and waits for an
  admin to press retry.

**Where to see it**
- DO details modal, the store page's delivery orders, and the store page's and the
  Commissions page's invoice rows show one of: **Open in Drive**, **Drive: pending**,
  **Drive: failed — retry**, or **Not in Drive — queue**.
- Admin Payments page: the same status under each confirmed receipt's **View** link;
  **Drive: copied when approved** for receipts not confirmed yet.
- Settings → General → **Google Drive copies** shows the pending / done / failed
  counts and the last five failures with their messages.

**Retry a failed copy**
1. Settings → General → Google Drive copies: read the failure message.
2. Open the DO or invoice and press **retry** (or **queue** if it was never queued).
   It uploads within a few seconds (refresh to see **Open in Drive**). If it still
   shows pending, the immediate upload failed; check Vercel logs for `[drive-now]`.
   The scheduled worker will retry it.
3. To queue everything again, a super admin or ops manager presses **Queue Drive backfill**.

**Rename existing files (one-off).** Files uploaded before the naming change keep their old
names until this is run. Settings → General → Google Drive copies → **Rename Drive files to
new names** (super admin or ops manager):
1. Confirm. The button works through every done Drive copy in batches, renaming each file
   in place by its stored Drive file id. Only the name is changed: nothing is re-uploaded
   and file contents are not read. It can be pressed again if the connection drops.
2. The result shows how many were checked, **renamed**, **missing in Drive** (the file was
   deleted in Drive, so there is nothing to rename) and **failed**, with the first failures
   and their messages. A failed file keeps its old name; press the button again after fixing
   the cause (usually the Drive permissions, see the table under "Common failures").
- API: `POST /api/drive/rename-files` with `{ after }` from the previous response, until
  `finished` is true. Code: `lib/drive/rename.ts`.

**Backfill.** Settings → Google Drive copies → **Queue Drive backfill** (super admin
or ops manager) queues every **acknowledged** DO and every invoice created on or after
**1 Nov 2026 (MYT)** for **active, non-test** stores that is not already done. Nothing before November is touched. It is safe to press twice.

**Setup (already done, do not change)**
- Vercel env: `GOOGLE_SERVICE_ACCOUNT_JSON` (full key JSON) and `GOOGLE_DRIVE_FOLDER_ID`
  (the XCMS folder inside the Shared Drive). Never print or paste either value.
- The service account is a Content manager on the Shared Drive. It has no My Drive
  storage, so every Drive call sends `supportsAllDrives=true`.
- Code: `lib/google/drive.ts` (service-account sign-in and upload),
  `lib/drive/layout.ts` (names, pinned by `npx tsx scripts/test-drive-layout.ts`),
  `lib/drive/queue.ts`, `lib/drive/render.ts` (`renderPaymentReceipt` for receipts),
  `lib/drive/worker.ts`, `lib/drive/now.ts` (immediate upload after the response),
  `lib/drive/rename.ts` (one-off rename of existing files).
- Migration: `supabase/migrations/20261106_drive_uploads.sql` (the `drive_uploads`
  table, admin-only read). It must be applied before the worker or the status
  columns work. Payment receipts also need `20261116_drive_payment_receipts.sql`
  (widens the `kind` check).
- Receipts are not part of the backfill. Use the **queue** link on a confirmed receipt in
  Payments to copy an older one (unconfirmed receipts are skipped).

**Common failures**

| Message in Settings | Usual cause |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON is not set` / `…not valid JSON` | Vercel env var missing or pasted wrongly |
| `Google sign-in failed (invalid_grant)` | Key revoked or rotated; replace the Vercel value |
| `Drive folder search failed (HTTP 404)` | `GOOGLE_DRIVE_FOLDER_ID` is wrong, or the service account cannot see the folder |
| `Drive file upload failed (HTTP 403)` | Service account is not a Content manager on the Shared Drive |
| `Signed delivery order could not be read from storage` / `Stored invoice…` | The file in the `do-documents` or `commission-pdfs` bucket is missing; check Supabase Storage |

**Not handled (on purpose, for now)**
- If a store is flagged as a test account, or becomes inactive, after its records were queued, the worker
  still uploads them. Clear them with the Drive status or remove them in Drive.
- The HR receipts copy (`lib/hr/drive.ts`) is a separate OAuth connection and is not
  affected by this.

## First delivery order: store signature

A new store's first DO (`do_type` `initial`) is created already **Shop Received**
(acknowledged) with its stock added, in `app/api/stores/route.ts`. That stock step
is unchanged and the store does **not** receive the DO again. The store signs it
instead, which confirms the stock arrived.

- **Who must sign:** only initial DOs created **from 11 Nov 2026 (MYT)** on, that
  are acknowledged and have no `pdf_url`. Older stores' initial DOs are never
  flagged. The cutoff is `INITIAL_DO_SIGNATURE_FROM` and the rule is
  `needsStoreSignature`, both in `lib/delivery-orders/initial-signature.ts`
  (pinned by `npx tsx scripts/test-initial-do-signature.ts`).
- **Store app** (Delivery Orders): the DO sits under **Waiting for your
  signature** at the top, with Sign & Save. The store dashboard shows a yellow
  "Please sign your first delivery order" card that links there, until it is signed.
  After signing, the DO moves to Previously Received as normal.
- **Admin:** a **Not signed** badge on the DO in the Delivery Orders list and
  details, and in the store page's DO list.
- **Welcome message** (Add Store and Reset password & resend login) asks the owner
  to sign their first DO under Delivery Orders after logging in. Same text in both
  (`lib/stores/welcome-message.ts`, pinned by `npx tsx scripts/test-store-login.ts`).
- Signing uses the existing `POST /api/delivery-orders/[doId]/sign` route, unchanged.
  It re-queues the Drive copy, so the Drive file that was an unsigned DO PDF is
  replaced with the signed one (see Google Drive copies).
- Only the signature is new. Stock, DO numbers and the Drive upload on creation
  behave as before.

## Phone layout rules (admin)

The whole admin works on a phone (checked at 390×844 and 360×800). Desktop
(≥1024px) must look exactly as before, so phone rules use `max-lg:` / `max-sm:`.

- **Shell:** the admin root carries `xcms-touch`. Below 1024px, `app/globals.css`
  makes inputs/selects/textareas 16px (stops iOS zoom), and buttons, links,
  summaries and checkbox labels at least 40px tall. These rules are unlayered on
  purpose so they beat Tailwind utilities. Inline links that must be tappable get
  `tap`; anything that must keep its exact size (canvas, drag handles) gets `touch-exempt`.
- **No page-wide sideways scroll.** Wide tables scroll inside their own box:
  wrap them in `ResponsiveTable` (usually `stickyFirstColumn`, or `cards` with
  `MobileCard` for key-fields-first cards with the rest under "More").
- **Dialogs:** use `Modal` (bottom sheet on phones, fits the screen, scrolls
  inside). Panels that keep their own backdrop get
  `max-lg:max-h-[calc(100dvh-2rem)] max-lg:overflow-y-auto`.
- **Forms:** one column on phones, labels above. Long forms put the main
  Save/Submit row in `StickyActionBar`.
- **Filters:** long filter bars go in `FiltersToggle` (a "Filters" button on
  phones, unchanged on desktop). Do not hide action buttons inside it.
- **Page padding:** `<main>` is `p-3 sm:p-4 lg:p-6`. A page that bleeds to the
  edge with negative margins must match it (`-m-3 sm:-m-4 lg:-m-6`).
- Helpers live in `components/shared/mobile.tsx` and are layout only.
- **Check:** `scripts/mobile/phone-audit.mjs` (see `scripts/mobile/README.md`)
  visits every admin page at both sizes against a **local** Supabase with test
  data and reports overflow, small tap targets, small inputs and console errors.
  Never point it at the live project.

## Code map (the non-obvious parts)

- `lib/gang/` — tickets (`draw_month`, MAX+1), first-timer codes, phone
  normaliser (all phone matching flows through `normalizePhone`).
- `lib/shopify/` — GraphQL client (`gang-perk.ts` exports `shopifyGraphQL`),
  order lookup, discount creation, inventory sync.
- `lib/invoice-number.ts` — XCSM numbering.
- `lib/pdf/generate-statement.ts` — the commission invoice PDF (pdf-lib) and
  the daily sales report PDF (`daily` mode). See "Commission invoice layout".
- `lib/pdf/generate-statement-legacy.ts` — the invoice layout for periods up to
  October 2026 (verbatim copy of the pre-redesign generator; do not edit).
- `lib/pdf/bank-details.ts` — invoice bank settings keys and fallback values.
- `lib/pdf/generate-slip.ts` — 4 x 6 in packing slip for restock and initial DOs
  ("Print slip" in the DO details modal → `/api/delivery-orders/[id]/pdf?slip&inline`,
  admins only, generated every time, nothing stored). One column → two
  columns → extra labels; picking order Ankle → Half → Crew → No Show (V) → Kids (K),
  each by number, then everything else A–Z; pinned by `npx tsx scripts/test-packing-slip.ts`.
- `lib/products/cut.ts` — the five sock cuts (A Ankle, H Half, C Crew, V No Show, K Kids):
  cut of a product (SKU code first, then category) and the "own section" split used by
  Create / Edit DO, the DO details view and Add Store (No Show and Kids get their own
  labelled sections after the Ankle / Half / Crew lines, which keep their order).
- `lib/pos/` — Event POS: catalogue, discount and bonus rules (pure), session,
  loaders, write-off rules (`writeoffs.ts`); SQL in `20261127_event_pos.sql` and `20261209_event_pos_writeoffs.sql` (see "Event POS and Event Targets").
- `lib/cm/kiosks.ts` — the kiosk list (`KIOSKS`: code, name, short, till and admin segments), `DEFAULT_KIOSK` (`cm`), `tillPath`, `adminBase`, `withKiosk`, `isTillPath`. Client-safe. `lib/cm/kiosk-db.ts` — the request's kiosk (`?kiosk=`, then header `x-cm-kiosk`, default `cm`) and its `cm_kiosks` row. `lib/cm/client-kiosk.ts` + `components/cm/pos/kiosk.tsx` — the till page's kiosk on the phone (header, cookie and IndexedDB names). Routes: `app/[till]` (till of every kiosk but CM) and `app/(admin)/admin/[kiosk]` (admin pages re-exporting the CM pages). SQL: `20261231_cm_kiosks.sql`. E2E: `scripts/e2e/cm-kiosks/run.mjs`. See "Kiosks".
- Gift set (per kiosk, Sunway on): `priceSale` (adds the automatic patch line, `GIFT_PATCH_NAME`), `giftSetTotals` and `GiftSetConfig` in `lib/cm/pricing.ts`; `giftSetConfigOf` in `lib/cm/kiosk-db.ts`; `GiftSetSheet` in `components/cm/pos/Sell.tsx`; admin `GiftSetTab` in `components/admin/central-market/settings-tabs.tsx`; report formatting in `lib/cm/sale-items.ts`; cash message count `giftSetsFor` in `lib/cm/handover-db.ts`. SQL: `20261231_cm_kiosks_gift_set.sql`. See "Gift set (Sunway)".
- `lib/cm/` — kiosk module (Central Market, Sunway Pyramid; see "Kiosks"): money (sen), errors, PIN session (multi-PT device list), admin guard, catalogue + zones, pricing (server-side), variance classification, CSV, WhatsApp text, eligibility, write-off/exchange rules (`writeoffs.ts`). Pinned by `npx tsx scripts/test-cm.ts`; SQL in `20261208_central_market.sql` and `20261209_cm_writeoffs_exchanges.sql`.
- `lib/photos/` — PT photos: `compress.ts` (browser, JPEG ≤1280 px) and `server.ts` (decode + type sniff + size cap, upload, remove, signed URLs). Used by CM and event write-offs; buckets `cm-pos-photos` and `pos-event-photos` are private.
- `lib/inventory/transfer-stock.ts` — shared transfer write path; checks CM BACK stock before a CM → elsewhere move.
- `lib/events/target-calc.ts` — Event Target Calculator maths (single source
  of truth; pinned by `scripts/test-event-target-calc.ts`, run with
  `npx tsx`).
- `lib/delivery-orders/initial-signature.ts` — which initial DOs the store must sign
  (cutoff date + rule; used by the store app and the admin badges).
- `app/api/cron/` — endpoints driven by GitHub Actions, gated by
  `Authorization: Bearer CRON_SECRET` or `?key=CRON_SECRET`.
- Roles (`profiles.role`): `super_admin` (Wayne) > `ops_manager` (staff) >
  `store_owner`. Admin API routes check these server-side.

## Working on it with Claude Code

Clone the repo, drop `.env.local` in the root, and open Claude Code there —
`CLAUDE.md` / `AGENTS.md` / this handbook carry the context. Standard loop:
edit → `npx next build` + `npx tsc --noEmit` → commit (small, descriptive)
→ push to `main` → Vercel deploys → verify on the live site. For schema
changes, write the migration file AND paste it into the Supabase SQL editor
— nothing applies it automatically.

## Event size and the backup estimate

Every event has a size: **Small / Medium / Big** (`events.event_size`, default
Medium). It is set on the event page and saved straight away. Each change is
logged in `event_size_changes` (who, when, from, to, and whether the layout was
Final) and shows on the layout history as "Event size changed Medium → Big
(backup recalculated)". On a Final layout it also appears under "Changed after
final", with no reason needed.

- **Backup only.** Size changes backup stock and nothing else. Display and rack
  stock do not change. Office (HQ) and location stock are never read or written.
- **How backup is estimated** (`lib/layout/event-size.ts`, tested by
  `npx tsx scripts/test-event-size.ts`): if at least
  `event_size_min_history_events` (2) past events have the **same size**, each
  colour's rate is its pairs per day at those events only. Otherwise every past
  event is turned into a Medium equivalent (pairs per day ÷ its size multiplier),
  the results are averaged, and the average is multiplied by this event's
  multiplier. Backup = rate × event days × layout backup multiplier, rounded up.
- **Multipliers** are settings rows, editable on the admin Settings page:
  `event_size_mult_small` (0.4), `event_size_mult_medium` (1.0),
  `event_size_mult_big` (2.8), `event_size_min_history_events` (2).
- **Outputs** show the method used ("Based on 3 past Big events" or "Estimated
  from 1 Medium event × Big multiplier (2.8)") and the size next to the stock list.
  The stock CSV carries the same two lines.
- Migration `supabase/migrations/20261212_event_size_backup.sql` adds the column,
  the log, the settings rows and the two service-role functions. Apply it before
  the layout pages are deployed: they read `events.event_size`.

## Event day summaries and close report (admin)

- **End-of-day summary** (event page, "End-of-day summary"): pick a day (default today, Malaysia time). Two texts, each with **Copy** and **Open WhatsApp** (a `wa.me` link carrying the text, no number; nothing is sent by the app). **Crew summary** is safe for the group: team sales that day, team total so far against the team goal (amount and %), each part-timer's sales with the tier reached, top 3, and tomorrow's per-person tiers. **Management summary** (for Wayne only) adds fixed cost, sales needed to cover costs, profit so far, bonuses so far, the MVP leader so far, stock sold by type, write-offs that day and the similar past events range. From 9 pm MYT on an active event day, a banner reminds you to send it. Figures come from `GET /api/events/[eventId]/day-summary?day=`; text is built by `lib/events/day-summary.ts`. Test: `npx tsx scripts/test-day-summary.ts`.
- **Crew brief** (Targets section): the simple shape. Bonus tiers RM20 / RM50 / RM100 in general, a line that says targets are in the till under "Me", and a note that bonuses count once the team sells the team goal (fixed cost + profit unlock). No per-day targets, cash or customer lines, no MVP. Copy and Open WhatsApp.
- **Close report** (`/admin/events/[eventId]/report`, linked from the event page once the event is closed or has ended): headline (sales, pairs, fixed cost, profit, team goal and the day it was hit, similar past events range), by day, part-timers (days, total, average, best day, bonus per day, MVP reward, total payable), stock (pairs by type, top 10 colours, unsold and backup returned, write-offs), packing (missing on pack-back, confirmed losses) and photos. **Print** (print CSS) and **Download CSV**. It reads live data and stores nothing. Test event reports stay on their own page. Pure rules and CSV: `lib/events/close-report.ts`; test: `npx tsx scripts/test-close-report.ts`.
- **Event page order**: Layout card sits directly under the header and Test controls, above POS sales.

## Event history (past events)

- Table `event_history` holds past events: 42 sheet rows (`source = 'sheet'`, seeded from `supabase/seed/event_history_sheet.csv`) plus XCMS snapshots (`source = 'xcms'`, planned). `event_history_items` holds Shopify SKU lines per event, `event_history_log` holds edits with a reason. Migration: `supabase/migrations/20261218_event_history.sql`. **Applied** (XCMS migration list, 14 Dec 2026).
- Money: profit = sales − (rental + part-timer pay + full-timer fixed + delivery). Sock cost is never included. `pt_days` = `pt_cost / 120`, rounded.
- Pairs = the six sock types (ankle, half, crew, no_show, designed, kids). Patches, free patches, tote bags and boxes are never pairs.
- Shopify mappings (31 rows) are seeded on the sheet rows. Shopify figures are read-only; this system never writes to Shopify.
- Pure rules live in `lib/event-history/` (rules, similar events, crew check, snapshot builder, SKU matching, colour ranking). Tests: `npx tsx scripts/test-event-history.ts`.
- Part-timers never see history, costs, profit or suggestions. Admin/ops only.
- **XCMS snapshot.** Runs when an event is closed (`app/api/events/[eventId]/close`) and in the daily `sync-shopify-inventory` route as an extra step. It writes the row by `event_id` only (never name or dates). It skips test events (`events.is_test`, see "Test events" below). Each run refreshes events ended in the last 7 days, plus any ended event with no history row yet. Pesta Kita Baik Baik (27–29 Nov 2026) gets its row on the first daily run after deploy. The sheet row "PestaKita" (26–28 Jun 2026) is a different event and is never touched.
- **Shopify import (read-only).** Its own daily cron, `/api/cron/event-history-import`, runs at 04:30 MYT (20:30 UTC, `vercel.json`) and imports as many un-synced mapped rows as fit in about 50 s (up to 200 rows per run, `IMPORT_BUDGET_MS`). It uses the same CRON_SECRET check. The inventory sync still runs a small fallback step (up to 3 rows, within 12 s). A failed or unfinished read is recorded on the row (`shopify_import_attempts`, `shopify_import_error`). After 3 failed tries the row is skipped so it cannot block the queue; the per-row Re-sync button resets it. The import never overwrites a seeded `shopify_sales`; it only fills it when it is empty. Admins can re-sync one row from `/admin/events/history/[id]`.
- **Daily extras are skipped** if the inventory sync has already used most of its 60 s limit. They run the next day.
- **Pages (admin/ops only):** `/admin/events/history` (totals, medians, pair mix, sort, year and category filters, sheet vs Shopify with a RM1 flag) and `/admin/events/history/[id]` (edit with a reason, logged to `event_history_log`; top colours; unmatched SKUs; change log).
- **Edits:** sheet rows take figure edits; snapshot rows take category and notes only. Changing a category also changes the event.
- **Event page:** category select, and the "Similar past events" card (expected range, cover and unlock counts, crew check, tier counts, closest events).
- **Auto colours on layouts** use this history: see "Auto and Manual colours" under Event layout builder. The ranking rules are in `lib/event-history/ranking.ts`.
