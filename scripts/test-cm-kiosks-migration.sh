#!/usr/bin/env bash
# Kiosk migration test (20261231_cm_kiosks.sql) on a SCRATCH copy of the database: LOCAL stack only
# (127.0.0.1:54322), never the live project.
#   1. Build a database from schema + every migration BEFORE the kiosk one.
#   2. Load live-shaped Central Market data (supabase/tests/cm_kiosks_live_shape_seed.sql).
#   3. Snapshot every CM figure, apply the kiosk migration, snapshot again: they must be identical.
#   4. Check what the migration adds (Sunway kiosk, zones at 0, grants, RLS, signatures).
# Prints "CM KIOSK MIGRATION TEST PASSED" on success.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"; cd "$root"
export PGPASSWORD=postgres
DB=xcms_kiosk_mig
Q() { psql -h 127.0.0.1 -p 54322 -U postgres -d "$DB" -v ON_ERROR_STOP=1 -qAt "$@"; }

scripts/db/scratch-base.sh "$DB" 20261231_cm_kiosks.sql
Q -f supabase/tests/cm_kiosks_live_shape_seed.sql >/dev/null
Q -f supabase/tests/cm_kiosks_snapshot.sql >/dev/null
Q -c "select kiosk_snap.take('before')"
echo "Before:"; Q -c "select item || ' = ' || n from kiosk_snap.shots where label='before' and item like 'figure:%' order by item"

Q -f supabase/migrations/20261231_cm_kiosks.sql >/dev/null
Q -c "select kiosk_snap.take('after')"

diffs=$(Q -c "select coalesce(b.item, a.item) || ': before ' || coalesce(b.n::text,'-') || '/' || coalesce(b.digest,'-')
  || ' after ' || coalesce(a.n::text,'-') || '/' || coalesce(a.digest,'-')
  from (select * from kiosk_snap.shots where label='before') b
  full join (select * from kiosk_snap.shots where label='after') a using (item)
  where b.n is distinct from a.n or b.digest is distinct from a.digest")
if [ -n "$diffs" ]; then echo "FAIL: Central Market changed:"; echo "$diffs"; exit 1; fi
echo "ok: CM identical before/after on $(Q -c "select count(*) from kiosk_snap.shots where label='after' and item like 'table:%'") tables + figures"

fail() { echo "FAIL: $1"; exit 1; }
check() { local got; got=$(Q -c "$1"); [ "$got" = "$2" ] || fail "$3 (got '$got', want '$2')"; echo "ok: $3"; }

check "select code || '|' || name || '|' || location_id || '|' || default_float || '|' || default_par || '|' || baseline_at || '|' || till_start from cm_kiosks where code='cm'" \
  "cm|Central Market|204fd1da-b517-4651-81ba-58785b373053|200.00|6|2026-12-29 00:54:00+00|2026-12-29" "cm kiosk = cm_settings"
check "select (k.baseline_by_staff = s.baseline_by_staff)::text from cm_kiosks k, cm_settings s where k.code='cm'" "true" "cm baseline_by_staff copied"
check "select name || '|' || default_float || '|' || default_par || '|' || coalesce(baseline_at::text,'null') || '|' || till_start from cm_kiosks where code='sunway'" \
  "Sunway Pyramid|200.00|6|null|2027-01-01" "sunway kiosk seeded"
check "select l.name || '|' || l.type || '|' || l.is_active from cm_kiosks k join stock_locations l on l.id=k.location_id where k.code='sunway'" \
  "Sunway Pyramid (Pushcart)|retail|true" "sunway stock location"
check "select count(*) || '|' || sum(display_qty) || '|' || sum(back_qty) || '|' || min(par_display) || '|' || max(par_display) || '|' || bool_and(z.active) from cm_stock_zones z join cm_kiosks k on k.id=z.kiosk_id where k.code='sunway'" \
  "199|0|0|6|6|true" "sunway zones = CM active list at 0, default par"
check "select count(*) from cm_stock_zones z join cm_kiosks k on k.id=z.kiosk_id where k.code='sunway' and z.product_id not in (select product_id from cm_stock_zones z2 join cm_kiosks k2 on k2.id=z2.kiosk_id where k2.code='cm' and z2.active)" \
  "0" "sunway list is exactly CM's active list"
check "select count(*) || '|' || sum(display_qty + back_qty) from cm_test_stock_zones z join cm_kiosks k on k.id=z.kiosk_id where k.code='sunway'" "199|0" "sunway sandbox zones"
check "select count(*) from location_stock l join cm_kiosks k on k.location_id=l.location_id where k.code='sunway'" "0" "no stock at sunway location"
check "select string_agg(table_name, ',' order by table_name) from information_schema.columns where table_schema='public' and column_name='kiosk_id' and is_nullable='NO' and column_default is null" \
  "cm_adjustments,cm_exchanges,cm_flags,cm_handover_tokens,cm_incoming,cm_opening_draft_lines,cm_parked_items,cm_pay_lines,cm_pt_roster,cm_refills,cm_sales,cm_shifts,cm_stock_zones,cm_test_opening_draft_lines,cm_test_stock_zones,cm_writeoffs" \
  "kiosk_id NOT NULL, no default, on every per-kiosk table"
check "select relrowsecurity::text || '|' || (select count(*) from pg_policies where tablename='cm_kiosks') from pg_class where relname='cm_kiosks'" "true|0" "cm_kiosks RLS on, no policies"
check "select has_table_privilege('anon','cm_kiosks','select')::text || has_table_privilege('authenticated','cm_kiosks','select')::text || has_table_privilege('service_role','cm_kiosks','select')::text" \
  "falsefalsetrue" "cm_kiosks service_role only"
check "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'cm\_%' or p.proname='crm_record_cm_sale') and p.prokind='f' and p.prorettype <> 'trigger'::regtype and p.proname <> 'cm_is_eligible' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))" \
  "0" "no cm_ function executable by anon/authenticated"
check "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'cm\_%' or p.proname='crm_record_cm_sale') and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') and p.proname <> 'cm_is_eligible'" \
  "0" "every cm_ function sets search_path"
check "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('cm_record_sale','cm_open_shift','cm_void_sale','cm_refill','crm_record_cm_sale') and pg_get_function_identity_arguments(p.oid) not like 'p_kiosk uuid%'" \
  "0" "old signatures gone (kiosk first)"
check "select count(*) from cm_pay_lines l join cm_pay_weeks w on w.id=l.pay_week_id where w.status='approved'" "1" "approved pay week kept"

# Live-shaped figures after the migration, read back through the new kiosk-aware paths.
check "select count(*) from cm_shifts s join cm_kiosks k on k.id=s.kiosk_id where k.code='cm' and s.status='open' and not s.is_test" "1" "one open CM shift"
echo "After:"; Q -c "select item || ' = ' || n from kiosk_snap.shots where label='after' and item like 'figure:%' order by item"
psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null
echo "CM KIOSK MIGRATION TEST PASSED"
