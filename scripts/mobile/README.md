# Phone layout checks (local test data only)

These scripts check the admin pages at phone sizes (390 × 844 iPhone, 360 × 800 Android).
They run against a **local** Supabase with invented test data. Never point them at the live project.

## One-time setup (cloud session or your machine, needs Docker)

```bash
npm i --prefix /tmp/sb supabase            # Supabase CLI
cd /tmp/sb && npx supabase init --yes
# realtime, studio and edge runtime are not needed; turn them off in supabase/config.jsonc if image pulls fail
npx supabase start -x imgproxy,vector,logflare,supavisor,mailpit,realtime,studio,edge-runtime
```

Load the schema, the local-only drift patch, the test data and the test admin (from the repo root):

```bash
export PGPASSWORD=postgres
for f in supabase/schema.sql supabase/push_subscriptions.sql $(ls supabase/migrations/*.sql | sort); do psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -q -f "$f"; done
# two migrations sort before the tables they alter: run them once more
psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -q -f supabase/migrations/20260721_gang_perk.sql
psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -q -f supabase/migrations/20261031_onboarding_close.sql
psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -q -f scripts/mobile/local-schema-drift.sql
psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -q -f scripts/mobile/seed-local.sql
```

```bash
LOCAL_SUPABASE_URL=http://127.0.0.1:54321 LOCAL_SERVICE_KEY=<local service_role key from `supabase status`> node scripts/mobile/create-test-admin.mjs
```

`local-schema-drift.sql` adds two columns the live database has but no migration creates
(`products.image_url`, `commission_periods.invoice_no`). It is for the local copy only.

## Build and run against the local database

`with-local-env.sh` drops every live secret from the shell and passes local values only, so the
app cannot reach the live Supabase, Shopify, Resend or WhatsApp.

```bash
export LOCAL_ANON_KEY=<local anon key> LOCAL_SERVICE_KEY=<local service_role key>
scripts/mobile/with-local-env.sh npx next build
scripts/mobile/with-local-env.sh npx next start -p 3000
```

## Audit

```bash
node scripts/mobile/phone-audit.mjs events events.json   # PR 1 pages + /layout-view + /pos
node scripts/mobile/phone-audit.mjs other other.json     # everything else
```

For each page at both sizes it records page overflow (document or `<main>` wider than the screen),
tap targets under 40 px, inputs under 16 px, console errors and failed requests. Requests to any
host other than localhost are blocked. Known local-only noise: the realtime websocket (the local
stack runs without realtime) is not counted.

`screens.mjs <dir> <width> <scale> <path...>` saves screenshots.
