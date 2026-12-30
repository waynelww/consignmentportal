#!/usr/bin/env bash
# Builds a scratch Postgres database on the LOCAL test stack (127.0.0.1:54322) from
# supabase/schema.sql + every migration, the same way local-stack.sh does, but stopping BEFORE
# a given migration. Used as a template by the kiosk migration test and the SQL scenario tests.
# Never points at the live project.
#   scripts/db/scratch-base.sh <db name> [first migration to leave out, e.g. 20261231_cm_kiosks.sql]
set -euo pipefail
db="$1"; stop="${2:-}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
export PGPASSWORD=postgres
P="psql -h 127.0.0.1 -p 54322 -U postgres -q"
$P -d postgres -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null
$P -d postgres -c "CREATE DATABASE $db" >/dev/null
cd "$root"
$P -d "$db" -f scripts/e2e/order-tracker/local-bootstrap.sql >/dev/null 2>&1 || true
for f in supabase/schema.sql supabase/push_subscriptions.sql $(ls supabase/migrations/*.sql | sort); do
  case "$f" in supabase/migrations/*)
    if [ -n "$stop" ] && { [ "$(basename "$f")" \> "$stop" ] || [ "$(basename "$f")" = "$stop" ]; }; then continue; fi;;
  esac
  if [ "$(basename "$f")" = "20261208_central_market.sql" ]; then
    # On live the Central Market location exists before this migration (it seeds cm_settings from
    # it), so the scratch copy gets it too. Invented name; the id is the one the migrations use.
    $P -d "$db" -c "INSERT INTO public.stock_locations (id, name, type) VALUES ('204fd1da-b517-4651-81ba-58785b373053', 'Central Market (Kiosk)', 'retail') ON CONFLICT (id) DO NOTHING" >/dev/null
  fi
  $P -d "$db" -f "$f" >/dev/null 2>&1 || true
done
$P -d "$db" -f supabase/migrations/20260721_gang_perk.sql >/dev/null 2>&1 || true
$P -d "$db" -f supabase/migrations/20261031_onboarding_close.sql >/dev/null 2>&1 || true
$P -d "$db" -f scripts/mobile/local-schema-drift.sql >/dev/null 2>&1 || true
