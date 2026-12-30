-- Central Market: Restock count (cm_receive_incoming / cm_void_incoming), end to end.
--
-- Run on a scratch database after every migration up to 20261231_cm_kiosks.sql, once per kiosk
-- (one transaction, rolled back, leaves nothing behind):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v kiosk=cm     -f supabase/tests/cm_incoming_scenario.sql
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v kiosk=sunway -f supabase/tests/cm_incoming_scenario.sql
-- (scripts/test-cm-sql-scenarios.sh does both.) With no -v kiosk it runs on Central Market.
-- Each block raises on failure. The last line prints PASSED.
--
-- Covers: lands in BACK only (Display untouched), location total and ledger (NULL -> CM),
-- Office never touched, idempotent on client_id, refusals (not on list, handover pending,
-- no open shift, not on shift, Other without note, empty), the event label, test mode writes
-- the sandbox only, the admin void (refused when BACK is short, then reverses and logs),
-- and Reset test data removes test restock counts.

\set ON_ERROR_STOP on
\if :{?kiosk}
\else
  \set kiosk cm
\endif
BEGIN;

-- The kiosk under test (every till function takes it first).
CREATE TEMP TABLE kio AS SELECT id, location_id FROM public.cm_kiosks WHERE code = :'kiosk';
CREATE OR REPLACE FUNCTION pg_temp.k() RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM kio $$;
CREATE OR REPLACE FUNCTION pg_temp.kloc() RETURNS UUID LANGUAGE sql AS $$ SELECT location_id FROM kio $$;
-- The ledger names CM "CM" (unchanged) and any other kiosk by its name.
CREATE OR REPLACE FUNCTION pg_temp.lbl() RETURNS TEXT LANGUAGE sql AS $$
  SELECT CASE WHEN code = 'cm' THEN 'CM' ELSE name END FROM public.cm_kiosks WHERE id = pg_temp.k() $$;
CREATE OR REPLACE FUNCTION pg_temp.office() RETURNS UUID LANGUAGE sql AS $$
  SELECT id FROM public.stock_locations WHERE type = 'office' ORDER BY name LIMIT 1 $$;
DO $$ BEGIN IF (SELECT count(*) FROM kio) <> 1 THEN RAISE EXCEPTION 'unknown kiosk'; END IF; END $$;

CREATE TEMP TABLE ids (k TEXT PRIMARY KEY, v UUID NOT NULL);
CREATE OR REPLACE FUNCTION pg_temp.id(p_k TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = p_k $$;
CREATE OR REPLACE FUNCTION pg_temp.pid(p_sku TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM public.products WHERE sku = p_sku $$;
CREATE OR REPLACE FUNCTION pg_temp.items(p JSONB) RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('product_id', pg_temp.pid(k), 'qty', (p->>k)::int)) FROM jsonb_object_keys(p) k $$;
CREATE OR REPLACE FUNCTION pg_temp.zone(p_sku TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT display_qty || '/' || back_qty FROM public.cm_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = pg_temp.pid(p_sku) $$;
CREATE OR REPLACE FUNCTION pg_temp.tzone(p_sku TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT display_qty || '/' || back_qty FROM public.cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = pg_temp.pid(p_sku) $$;
CREATE OR REPLACE FUNCTION pg_temp.loc(p_sku TEXT) RETURNS INT LANGUAGE sql AS $$
  SELECT quantity FROM public.location_stock WHERE location_id = pg_temp.kloc() AND product_id = pg_temp.pid(p_sku) $$;
-- Raises unless p_sql fails with an error containing p_code.
CREATE OR REPLACE FUNCTION pg_temp.expect_error(p_sql TEXT, p_code TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF position(p_code IN SQLERRM) = 0 THEN RAISE EXCEPTION 'FAILED: expected %, got %', p_code, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'FAILED: expected %, but it succeeded: %', p_code, p_sql;
END $$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
INSERT INTO public.products (sku, name, category) VALUES
  ('R1', 'Ankle - Pinkish', 'ankle'),
  ('R2', 'Half - Classic Black', 'half'),
  ('OFF', 'Crew - Not Listed', 'crew'),
  ('COL', 'Luwis Collab - Ankle - Red', 'ankle');
INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
SELECT pg_temp.k(), id, 4, 2, 6, sku IN ('R1', 'R2') FROM public.products;
-- Fixture rows only: keep the location-sync trigger from treating them as deliveries.
SELECT set_config('xcms.cm_internal', 'on', true);
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT pg_temp.kloc(), id, 6 FROM public.products;
-- Office (HQ) holds stock too: it must never change.
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT pg_temp.office(), id, 100 FROM public.products;
UPDATE public.cm_kiosks SET baseline_at = now() WHERE id = pg_temp.k();
SELECT public.cm_test_reset();  -- sandbox = copy of the real zones

INSERT INTO public.events (name, start_date) VALUES ('KL Bike', current_date - 3);
INSERT INTO ids SELECT 'ev', id FROM public.events WHERE name = 'KL Bike';
INSERT INTO ids SELECT 'admin', gen_random_uuid(); INSERT INTO auth.users (id, email) SELECT v, 'incoming-admin@example.test' FROM ids WHERE k = 'admin'; INSERT INTO public.profiles (id, full_name, role) SELECT v, 'Admin', 'super_admin' FROM ids WHERE k = 'admin';
INSERT INTO ids SELECT 'A', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Aina', false FROM ids WHERE k = 'A';
INSERT INTO ids SELECT 'B', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Ben', false FROM ids WHERE k = 'B';
INSERT INTO ids SELECT 'T', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test Tia', true FROM ids WHERE k = 'T';

SELECT public.cm_open_shift(pg_temp.k(), gen_random_uuid(), pg_temp.id('A'), 200);
INSERT INTO ids SELECT 'shift', id FROM public.cm_shifts WHERE kiosk_id = pg_temp.k() AND status = 'open' AND NOT is_test;

-- ── 1. Real restock: BACK only, total + ledger, Office untouched ────────────
INSERT INTO ids VALUES ('c1', gen_random_uuid());
SELECT public.cm_receive_incoming(pg_temp.k(), pg_temp.id('c1'), pg_temp.id('shift'), pg_temp.id('A'), 'event', pg_temp.id('ev'), NULL, NULL,
  pg_temp.items('{"R1": 12, "R2": 6}'));
DO $$ BEGIN
  IF pg_temp.zone('R1') <> '4/14' OR pg_temp.zone('R2') <> '4/8' THEN RAISE EXCEPTION 'FAILED: BACK not raised (or Display touched): % %', pg_temp.zone('R1'), pg_temp.zone('R2'); END IF;
  IF pg_temp.loc('R1') <> 18 OR pg_temp.loc('R2') <> 12 THEN RAISE EXCEPTION 'FAILED: location total'; END IF;
  IF EXISTS (SELECT 1 FROM public.location_stock WHERE location_id = pg_temp.office() AND quantity <> 100) THEN
    RAISE EXCEPTION 'FAILED: Office stock changed';
  END IF;
  IF (SELECT count(*) FROM public.stock_transfers WHERE from_location_id IS NULL AND to_location_id = pg_temp.kloc()
      AND reason = pg_temp.lbl() || ' restock count (KL Bike (event)) — Aina') <> 2 THEN RAISE EXCEPTION 'FAILED: ledger rows'; END IF;
  IF EXISTS (SELECT 1 FROM public.stock_transfers WHERE from_location_id = pg_temp.office() OR to_location_id = pg_temp.office()) THEN
    RAISE EXCEPTION 'FAILED: a ledger row touches Office';
  END IF;
  IF (SELECT total_pairs || mode || source || event_name FROM public.cm_incoming WHERE client_id = pg_temp.id('c1')) <> '18realeventKL Bike' THEN
    RAISE EXCEPTION 'FAILED: header';
  END IF;
  IF (SELECT count(*) FROM public.cm_incoming_items i JOIN public.cm_incoming c ON c.id = i.incoming_id WHERE c.client_id = pg_temp.id('c1')) <> 2 THEN
    RAISE EXCEPTION 'FAILED: items';
  END IF;
END $$;

-- ── 2. Idempotent on client_id ──────────────────────────────────────────────
DO $$ DECLARE r JSONB; BEGIN
  r := public.cm_receive_incoming(pg_temp.k(), pg_temp.id('c1'), pg_temp.id('shift'), pg_temp.id('A'), 'event', pg_temp.id('ev'), NULL, NULL,
    pg_temp.items('{"R1": 12, "R2": 6}'));
  IF NOT (r->>'duplicate')::boolean OR (r->>'total_pairs')::int <> 18 THEN RAISE EXCEPTION 'FAILED: duplicate answer %', r; END IF;
  IF pg_temp.zone('R1') <> '4/14' OR (SELECT count(*) FROM public.cm_incoming) <> 1 THEN RAISE EXCEPTION 'FAILED: a retry added twice'; END IF;
END $$;

-- Repeated SKUs are merged; Office label; "Not sure" event.
SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), pg_temp.id('shift'), pg_temp.id('A'), 'office', NULL, NULL, NULL,
  '[]'::jsonb || pg_temp.items('{"R1": 1}') || pg_temp.items('{"R1": 2}'));
SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), pg_temp.id('shift'), pg_temp.id('A'), 'event', NULL, NULL, NULL, pg_temp.items('{"R2": 1}'));
SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), pg_temp.id('shift'), pg_temp.id('A'), 'other', NULL, '  supplier courier ', NULL, pg_temp.items('{"R2": 1}'));
DO $$ BEGIN
  IF pg_temp.zone('R1') <> '4/17' OR pg_temp.zone('R2') <> '4/10' THEN RAISE EXCEPTION 'FAILED: merge/labels stock %', pg_temp.zone('R1'); END IF;
  IF (SELECT count(*) FROM public.cm_incoming_items i JOIN public.cm_incoming c ON c.id = i.incoming_id WHERE c.source = 'office') <> 1 THEN RAISE EXCEPTION 'FAILED: not merged'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stock_transfers WHERE reason = pg_temp.lbl() || ' restock count (Office) — Aina' AND quantity = 3) THEN RAISE EXCEPTION 'FAILED: Office label'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stock_transfers WHERE reason = pg_temp.lbl() || ' restock count (Past event, not sure which) — Aina') THEN RAISE EXCEPTION 'FAILED: not sure label'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stock_transfers WHERE reason = pg_temp.lbl() || ' restock count (Other: supplier courier) — Aina') THEN RAISE EXCEPTION 'FAILED: other label'; END IF;
END $$;

-- ── 3. Refusals (nothing written) ───────────────────────────────────────────
CREATE TEMP TABLE before AS SELECT (SELECT count(*) FROM public.cm_incoming) AS n, pg_temp.zone('R1') AS z;
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('A'), pg_temp.items('{"R1": 1, "OFF": 1}')), 'CM:NOT_ON_LIST:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('A'), pg_temp.items('{"COL": 1}')), 'CM:NOT_ON_LIST:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'other', NULL, '  ', NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('A'), pg_temp.items('{"R1": 1}')), 'CM:NOTE_REQUIRED:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, '[]')$q$,
  pg_temp.id('shift'), pg_temp.id('A')), 'CM:INCOMING_EMPTY:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('A'), jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('R1'), 'qty', 0))), 'CM:BAD_QTY:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', %L, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('A'), pg_temp.id('ev'), pg_temp.items('{"R1": 1}')), 'CM:BAD_SOURCE:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  gen_random_uuid(), pg_temp.id('A'), pg_temp.items('{"R1": 1}')), 'CM:NO_OPEN_SHIFT:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('B'), pg_temp.items('{"R1": 1}')), 'CM:NOT_ON_SHIFT:');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('T'), pg_temp.items('{"R1": 1}')), 'CM:');  -- test PT on the real shift: refused (not on it / mode)

-- Handover pending on the shift: refused.
INSERT INTO ids SELECT 'h', (public.cm_handover_start(pg_temp.k(), 'hash-inc', 'ABCD23', pg_temp.id('shift'), pg_temp.id('A'),
  jsonb_build_object('display', (SELECT jsonb_agg(jsonb_build_object('product_id', product_id, 'counted', display_qty)) FROM public.cm_stock_zones WHERE kiosk_id = pg_temp.k() AND active),
    'cash_counted', 200, 'cash_breakdown', '{"100":2,"50":0,"20":0,"10":0,"5":0,"1":0,"0.5":0,"0.2":0,"0.1":0,"0.05":0}'::jsonb,
    'card_terminal_total', 0, 'keep_helper', false), 10)->>'handover_id')::uuid;
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('shift'), pg_temp.id('A'), pg_temp.items('{"R1": 1}')), 'CM:HANDOVER_PENDING:');
SELECT public.cm_handover_cancel(pg_temp.k(), pg_temp.id('h'), pg_temp.id('A'));
DO $$ BEGIN
  IF (SELECT count(*) FROM public.cm_incoming) <> (SELECT n FROM before) OR pg_temp.zone('R1') <> (SELECT z FROM before) THEN
    RAISE EXCEPTION 'FAILED: a refusal wrote something';
  END IF;
END $$;

-- ── 4. Test mode: sandbox only ──────────────────────────────────────────────
CREATE TEMP TABLE real_snap AS
  SELECT (SELECT string_agg(product_id || ':' || display_qty || ':' || back_qty, ',' ORDER BY product_id) FROM public.cm_stock_zones WHERE kiosk_id = pg_temp.k()) AS zones,
         (SELECT string_agg(location_id::text || product_id::text || ':' || quantity, ',' ORDER BY location_id, product_id) FROM public.location_stock) AS loc,
         (SELECT count(*) FROM public.stock_transfers) AS ledger;
SELECT public.cm_open_shift(pg_temp.k(), gen_random_uuid(), pg_temp.id('T'), 100);
INSERT INTO ids SELECT 'tshift', id FROM public.cm_shifts WHERE kiosk_id = pg_temp.k() AND status = 'open' AND is_test;
CREATE TEMP TABLE t_before AS SELECT pg_temp.tzone('R1') AS z;
SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), pg_temp.id('tshift'), pg_temp.id('T'), 'office', NULL, NULL, 'test/incoming/x',
  pg_temp.items('{"R1": 5}'));
DO $$ BEGIN
  IF pg_temp.tzone('R1') <> '4/' || (split_part((SELECT z FROM t_before), '/', 2)::int + 5) THEN RAISE EXCEPTION 'FAILED: sandbox BACK %', pg_temp.tzone('R1'); END IF;
  IF (SELECT zones FROM real_snap) <> (SELECT string_agg(product_id || ':' || display_qty || ':' || back_qty, ',' ORDER BY product_id) FROM public.cm_stock_zones WHERE kiosk_id = pg_temp.k())
     OR (SELECT loc FROM real_snap) <> (SELECT string_agg(location_id::text || product_id::text || ':' || quantity, ',' ORDER BY location_id, product_id) FROM public.location_stock)
     OR (SELECT ledger FROM real_snap) <> (SELECT count(*) FROM public.stock_transfers) THEN
    RAISE EXCEPTION 'FAILED: test mode touched real stock';
  END IF;
  IF (SELECT mode FROM public.cm_incoming WHERE shift_id = pg_temp.id('tshift')) <> 'test' THEN RAISE EXCEPTION 'FAILED: test stamp'; END IF;
END $$;
-- A real PT on the test shift: refused.
SELECT pg_temp.expect_error(format($q$SELECT public.cm_receive_incoming(pg_temp.k(), gen_random_uuid(), %L, %L, 'office', NULL, NULL, NULL, %L)$q$,
  pg_temp.id('tshift'), pg_temp.id('A'), pg_temp.items('{"R1": 1}')), 'CM:');

-- ── 5. Admin void ───────────────────────────────────────────────────────────
INSERT INTO ids SELECT 'inc1', id FROM public.cm_incoming WHERE client_id = pg_temp.id('c1');
-- Take R2's BACK below this record's 6 (an admin adjust to back 5), so the void must refuse.
UPDATE public.cm_stock_zones SET back_qty = 5 WHERE kiosk_id = pg_temp.k() AND product_id = pg_temp.pid('R2');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_void_incoming(pg_temp.k(), %L, %L, 'typo')$q$, pg_temp.id('admin'), pg_temp.id('inc1')), 'CM:INCOMING_BACK_SHORT:R2:5:6');
DO $$ BEGIN
  IF pg_temp.zone('R1') <> '4/17' THEN RAISE EXCEPTION 'FAILED: a refused void moved R1'; END IF;
  IF (SELECT voided_at FROM public.cm_incoming WHERE id = pg_temp.id('inc1')) IS NOT NULL THEN RAISE EXCEPTION 'FAILED: refused void marked'; END IF;
END $$;
UPDATE public.cm_stock_zones SET back_qty = 10 WHERE kiosk_id = pg_temp.k() AND product_id = pg_temp.pid('R2');
SELECT pg_temp.expect_error(format($q$SELECT public.cm_void_incoming(pg_temp.k(), %L, %L, '  ')$q$, pg_temp.id('admin'), pg_temp.id('inc1')), 'CM:REASON_REQUIRED:');
CREATE TEMP TABLE v_before AS SELECT pg_temp.loc('R1') AS r1, pg_temp.loc('R2') AS r2;
SELECT public.cm_void_incoming(pg_temp.k(), pg_temp.id('admin'), pg_temp.id('inc1'), 'Counted the wrong box');
DO $$ BEGIN
  IF pg_temp.zone('R1') <> '4/5' OR pg_temp.zone('R2') <> '4/4' THEN RAISE EXCEPTION 'FAILED: void BACK % %', pg_temp.zone('R1'), pg_temp.zone('R2'); END IF;
  IF pg_temp.loc('R1') <> (SELECT r1 FROM v_before) - 12 OR pg_temp.loc('R2') <> (SELECT r2 FROM v_before) - 6 THEN RAISE EXCEPTION 'FAILED: void location total'; END IF;
  IF (SELECT count(*) FROM public.stock_transfers WHERE from_location_id = pg_temp.kloc() AND to_location_id IS NULL
      AND reason = pg_temp.lbl() || ' restock count void: Counted the wrong box' AND created_by = pg_temp.id('admin')) <> 2 THEN RAISE EXCEPTION 'FAILED: void ledger'; END IF;
  IF (SELECT void_reason FROM public.cm_incoming WHERE id = pg_temp.id('inc1')) <> 'Counted the wrong box' THEN RAISE EXCEPTION 'FAILED: void stamp'; END IF;
  IF EXISTS (SELECT 1 FROM public.location_stock WHERE location_id = pg_temp.office() AND quantity <> 100) THEN RAISE EXCEPTION 'FAILED: Office changed by void'; END IF;
END $$;
SELECT pg_temp.expect_error(format($q$SELECT public.cm_void_incoming(pg_temp.k(), %L, %L, 'again')$q$, pg_temp.id('admin'), pg_temp.id('inc1')), 'CM:RECORD_VOIDED:');

-- Voiding the test record touches the sandbox only.
SELECT public.cm_void_incoming(pg_temp.k(), pg_temp.id('admin'), (SELECT id FROM public.cm_incoming WHERE mode = 'test'), 'practice');
DO $$ BEGIN
  IF pg_temp.tzone('R1') <> (SELECT z FROM t_before) THEN RAISE EXCEPTION 'FAILED: test void sandbox'; END IF;
END $$;

-- ── 6. Reset test data removes test restock counts only ─────────────────────
SELECT public.cm_test_reset();
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_incoming WHERE mode = 'test') THEN RAISE EXCEPTION 'FAILED: reset kept test restock'; END IF;
  IF (SELECT count(*) FROM public.cm_incoming WHERE mode = 'real') <> 4 THEN RAISE EXCEPTION 'FAILED: reset touched real restock'; END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'CM INCOMING SCENARIO PASSED'; END $$;
ROLLBACK;
