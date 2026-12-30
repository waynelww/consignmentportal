-- TEST MODE scenario. Every test-mode step must leave the real stock and real reports
-- exactly as they were. Pre-go-live test work, mode guards, a test shift running next to
-- a real shift, a test end-of-day, and the reset.
--
-- Run on a scratch database after every migration up to 20261231_cm_kiosks.sql, once per kiosk
-- (one transaction, rolled back):
--   psql "$DATABASE_URL" -v kiosk=cm -f supabase/tests/cm_test_mode_scenario.sql
--   psql "$DATABASE_URL" -v kiosk=sunway -f supabase/tests/cm_test_mode_scenario.sql
-- (scripts/test-cm-sql-scenarios.sh does both.) With no -v kiosk it runs on Central Market.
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
CREATE OR REPLACE FUNCTION pg_temp.office() RETURNS UUID LANGUAGE sql AS $$
  SELECT id FROM public.stock_locations WHERE type = 'office' ORDER BY name LIMIT 1 $$;
DO $$ BEGIN IF (SELECT count(*) FROM kio) <> 1 THEN RAISE EXCEPTION 'unknown kiosk'; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.ok(cond boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT cond THEN RAISE EXCEPTION 'ASSERT FAILED: %', label; END IF;
  RAISE NOTICE 'ok: %', label;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.expect_err(sql text, needle text, label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE msg text;
BEGIN
  BEGIN
    EXECUTE sql;
    RAISE EXCEPTION 'ASSERT FAILED (no error): %', label;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
    IF msg NOT LIKE '%' || needle || '%' THEN RAISE EXCEPTION 'ASSERT FAILED (wrong error "%"): %', msg, label; END IF;
    RAISE NOTICE 'ok (expected error): %', label;
  END;
END $$;
-- Everything a real report or the real stock depends on. Test rows are excluded.
CREATE OR REPLACE FUNCTION pg_temp.snap(cm uuid) RETURNS text LANGUAGE sql AS $$
  SELECT
    COALESCE((SELECT string_agg(product_id || ':' || quantity, ',' ORDER BY product_id) FROM location_stock WHERE location_id = cm), '')
    || '|' || COALESCE((SELECT string_agg(product_id || ':' || display_qty || '/' || back_qty || '/' || active, ',' ORDER BY product_id) FROM cm_stock_zones WHERE kiosk_id = pg_temp.k()), '')
    || '|' || (SELECT count(*) FROM stock_transfers)
    || '|' || (SELECT count(*) FROM cm_shifts WHERE NOT is_test) || '/' || (SELECT COALESCE(sum(cash_counted), 0) FROM cm_shifts WHERE NOT is_test)
    || '|' || (SELECT count(*) FROM cm_sales WHERE NOT is_test) || '/' || (SELECT COALESCE(sum(total), 0) FROM cm_sales WHERE NOT is_test)
    || '|' || (SELECT count(*) FROM cm_refills WHERE NOT is_test)
    || '|' || (SELECT count(*) FROM cm_shift_counts WHERE NOT is_test)
    || '|' || (SELECT count(*) FROM cm_flags WHERE NOT is_test)
    || '|' || (SELECT count(*) FROM cm_adjustments);
$$;

DO $t$
DECLARE
  cm uuid := pg_temp.kloc();
  adm uuid := gen_random_uuid();
  a uuid; b uuid;
  t1 uuid; t2 uuid; r1 uuid;
  res jsonb;
  sh_t1 uuid; sh_t2 uuid; sh_t3 uuid; sh_r uuid;
  sale_t uuid; sale_r uuid;
  s0 text; s1 text; s_post_gl text; n int;
  da int; ba int; ta int; tb int; dz int; bz int;
BEGIN
  INSERT INTO auth.users (id, email) VALUES (adm, 'test-mode-admin@example.test');
  INSERT INTO profiles (id, full_name, role) VALUES (adm, 'Test Admin', 'super_admin');
  INSERT INTO products (sku,name,category,selling_price,is_active) VALUES ('A18','Plain Series - Grey (Ankle)','ankle',12,true) RETURNING id INTO a;
  INSERT INTO products (sku,name,category,selling_price,is_active) VALUES ('A19','Plain Series - Red (Ankle)','ankle',12,true) RETURNING id INTO b;
  INSERT INTO location_stock VALUES (cm, a, 10, now()), (cm, b, 5, now());
  PERFORM pg_temp.ok((SELECT back_qty || '/' || display_qty FROM cm_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = '10/0', 'real zone seeded in BACK');
  PERFORM pg_temp.ok((SELECT back_qty || '/' || display_qty FROM cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = '10/0', 'sandbox starts as a copy of the real zones');

  INSERT INTO cm_staff (name, is_test) VALUES ('Test Aina', true) RETURNING id INTO t1;
  INSERT INTO cm_staff (name, is_test) VALUES ('Test Ben', true) RETURNING id INTO t2;
  INSERT INTO cm_staff (name, is_test) VALUES ('Real Chong', false) RETURNING id INTO r1;
  s0 := pg_temp.snap(cm);

  -- 1. Before go-live: a test PT can open and work a shift; a real PT still cannot.
  PERFORM pg_temp.expect_err(format($q$SELECT cm_open_shift(pg_temp.k(), gen_random_uuid(), %L, 100)$q$, r1), 'CM:NOT_LIVE', 'real shift still refused before go-live');
  res := cm_open_shift(pg_temp.k(), gen_random_uuid(), t1, 100); sh_t1 := (res->>'shift_id')::uuid;
  PERFORM pg_temp.ok((res->>'is_test')::boolean AND (res->>'duplicate')::boolean = false, 'test shift opens before go-live');

  res := cm_refill(pg_temp.k(), gen_random_uuid(), sh_t1, t1, jsonb_build_array(jsonb_build_object('product_id', a, 'qty', 4)));
  PERFORM pg_temp.ok((SELECT display_qty || '/' || back_qty FROM cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = '4/6', 'test refill moves the sandbox only');
  PERFORM pg_temp.ok((SELECT display_qty || '/' || back_qty FROM cm_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = '0/10', 'real zones untouched by test refill');

  res := cm_record_sale(pg_temp.k(), gen_random_uuid(), sh_t1, t1, 'cash', 24, NULL, 0, 24, 30, 6,
    jsonb_build_array(jsonb_build_object('product_id', a, 'sku', 'A18', 'name', 'Grey', 'kind', 'stock', 'qty', 2, 'stock_qty', 2, 'unit_price', 12, 'is_pair', true)), false);
  sale_t := (res->>'sale_id')::uuid;
  PERFORM pg_temp.ok((SELECT display_qty FROM cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = 2, 'test sale comes off the sandbox DISPLAY');
  PERFORM pg_temp.ok((SELECT is_test FROM cm_sales WHERE id = sale_t) AND (SELECT sale_no FROM cm_sales WHERE id = sale_t) = 1, 'test sale numbered in the test sequence');

  -- A real PT stamped onto a test shift is refused by mode.
  INSERT INTO cm_shift_staff (shift_id, staff_id, role) VALUES (sh_t1, r1, 'helper');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_record_sale(pg_temp.k(), gen_random_uuid(), %L, %L, 'cash', 12, NULL, 0, 12, 12, 0, %L::jsonb, false)$q$, sh_t1, r1,
    jsonb_build_array(jsonb_build_object('product_id', a, 'sku', 'A18', 'name', 'Grey', 'kind', 'stock', 'qty', 1, 'stock_qty', 1, 'unit_price', 12, 'is_pair', true))::text),
    'CM:MODE_MISMATCH', 'a real PT cannot sell on a test shift');
  DELETE FROM cm_shift_staff WHERE shift_id = sh_t1 AND staff_id = r1;

  res := cm_void_sale(pg_temp.k(), gen_random_uuid(), sale_t, sh_t1, t1, 'test void');
  PERFORM pg_temp.ok((SELECT display_qty FROM cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = 4, 'test void returns stock to the sandbox DISPLAY');
  PERFORM pg_temp.ok(pg_temp.snap(cm) = s0, 'test refill, sale and void leave every real figure and location_stock unchanged');

  -- 2. Test handover: a real PT cannot be the incoming PT; a second test PT can.
  PERFORM pg_temp.expect_err(format($q$SELECT cm_handover(pg_temp.k(), gen_random_uuid(), %L, %L, %L, %L::jsonb, NULL, 100, 0, '{}'::uuid[], '[]'::jsonb, false)$q$,
    sh_t1, t1, r1, jsonb_build_array(jsonb_build_object('product_id', a, 'counted', 3), jsonb_build_object('product_id', b, 'counted', 0))::text),
    'CM:MODE_MISMATCH', 'handover to a real PT refused from a test shift');
  res := cm_handover(pg_temp.k(), gen_random_uuid(), sh_t1, t1, t2,
    jsonb_build_array(jsonb_build_object('product_id', a, 'counted', 3), jsonb_build_object('product_id', b, 'counted', 0)),
    NULL, 100, 0, '{}'::uuid[], '[]'::jsonb, false);
  sh_t2 := (res->>'new_shift_id')::uuid;
  PERFORM pg_temp.ok((SELECT is_test AND status = 'open' FROM cm_shifts WHERE id = sh_t2), 'test handover opens a test shift for the second test PT');
  PERFORM pg_temp.ok((SELECT count(*) FROM cm_shift_counts WHERE shift_id = sh_t1 AND is_test AND zone = 'display') = 2, 'test counts stored as test counts');
  PERFORM pg_temp.ok((SELECT variance FROM cm_shift_counts WHERE shift_id = sh_t1 AND product_id = a AND zone = 'display') = -1, 'test variance is counted - expected (-1)');
  PERFORM pg_temp.ok(pg_temp.snap(cm) = s0, 'test handover leaves every real figure unchanged');

  -- 3. Test end of day (no incoming PT), back counted too.
  res := cm_handover(pg_temp.k(), gen_random_uuid(), sh_t2, t2, NULL,
    jsonb_build_array(jsonb_build_object('product_id', a, 'counted', 3), jsonb_build_object('product_id', b, 'counted', 0)),
    jsonb_build_array(jsonb_build_object('product_id', a, 'counted', 6), jsonb_build_object('product_id', b, 'counted', 0)),
    90, 0, '{}'::uuid[], '[]'::jsonb, false);
  PERFORM pg_temp.ok((res->>'closed_day')::boolean, 'test end of day closes the day');
  PERFORM pg_temp.ok(pg_temp.snap(cm) = s0, 'test end of day leaves every real figure unchanged');

  -- 4. Go-live (real, once), then a real shift and a test shift open at the same time.
  PERFORM cm_confirm_opening(pg_temp.k(), adm, jsonb_build_array(
    jsonb_build_object('product_id', a, 'display', 0, 'back', 10),
    jsonb_build_object('product_id', b, 'display', 0, 'back', 5)));
  res := cm_open_shift(pg_temp.k(), gen_random_uuid(), r1, 100); sh_r := (res->>'shift_id')::uuid;
  PERFORM pg_temp.ok(NOT (res->>'is_test')::boolean, 'real shift opens after go-live');
  res := cm_open_shift(pg_temp.k(), gen_random_uuid(), t1, 50); sh_t3 := (res->>'shift_id')::uuid;
  PERFORM pg_temp.ok((SELECT count(*) FROM cm_shifts WHERE status = 'open' AND NOT is_test) = 1
                 AND (SELECT count(*) FROM cm_shifts WHERE status = 'open' AND is_test) = 1,
                 'a test shift and the real shift are open together');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_open_shift(pg_temp.k(), gen_random_uuid(), %L, 50)$q$, t2), 'CM:SHIFT_OPEN', 'only one open test shift');

  -- A real sale on the real shift is not blocked by the open test shift.
  res := cm_refill(pg_temp.k(), gen_random_uuid(), sh_r, r1, jsonb_build_array(jsonb_build_object('product_id', a, 'qty', 4)));
  res := cm_record_sale(pg_temp.k(), gen_random_uuid(), sh_r, r1, 'cash', 12, NULL, 0, 12, 20, 8,
    jsonb_build_array(jsonb_build_object('product_id', a, 'sku', 'A18', 'name', 'Grey', 'kind', 'stock', 'qty', 1, 'stock_qty', 1, 'unit_price', 12, 'is_pair', true)), false);
  sale_r := (res->>'sale_id')::uuid;
  PERFORM pg_temp.ok((SELECT display_qty FROM cm_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = a) = 3, 'real sale and refill work with a test shift open');
  PERFORM pg_temp.ok((SELECT quantity FROM location_stock WHERE location_id = cm AND product_id = a) = 9, 'real sale moves the real location stock (10 + 0 - 1 = 9 after refill, no transfer change)');

  -- 5. Full test activity on top of the real state: nothing real may move.
  s1 := pg_temp.snap(cm);
  res := cm_refill(pg_temp.k(), gen_random_uuid(), sh_t3, t1, jsonb_build_array(jsonb_build_object('product_id', a, 'qty', 2)));
  res := cm_record_sale(pg_temp.k(), gen_random_uuid(), sh_t3, t1, 'qr', 36, NULL, 0, 36, NULL, NULL,
    jsonb_build_array(jsonb_build_object('product_id', a, 'sku', 'A18', 'name', 'Grey', 'kind', 'stock', 'qty', 3, 'stock_qty', 3, 'unit_price', 12, 'is_pair', true)), false);
  sale_t := (res->>'sale_id')::uuid;
  res := cm_void_sale(pg_temp.k(), gen_random_uuid(), sale_t, sh_t3, t1, 'test void 2');
  PERFORM pg_temp.ok(pg_temp.snap(cm) = s1, 'test refill, sale and void leave the real figures unchanged');

  SELECT display_qty, back_qty INTO dz, bz FROM cm_test_stock_zones WHERE product_id = a;
  SELECT display_qty, back_qty INTO da, ba FROM cm_stock_zones WHERE product_id = a;
  PERFORM pg_temp.ok(dz <> da OR bz <> ba, 'sandbox and real zones differ after test activity');
  res := cm_handover(pg_temp.k(), gen_random_uuid(), sh_t3, t1, NULL,
    jsonb_build_array(jsonb_build_object('product_id', a, 'counted', dz), jsonb_build_object('product_id', b, 'counted', (SELECT display_qty FROM cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = b))),
    jsonb_build_array(jsonb_build_object('product_id', a, 'counted', bz), jsonb_build_object('product_id', b, 'counted', (SELECT back_qty FROM cm_test_stock_zones WHERE kiosk_id = pg_temp.k() AND product_id = b))),
    40, 0, '{}'::uuid[], '[]'::jsonb, false);
  PERFORM pg_temp.ok(pg_temp.snap(cm) = s1, 'test end of day leaves the real figures unchanged');
  PERFORM pg_temp.ok((SELECT status FROM cm_shifts WHERE id = sh_r) = 'open', 'the real shift is still open');

  -- 6. Reset: clears test activity and re-copies the real zones. Real rows are untouched.
  res := cm_test_reset();
  PERFORM pg_temp.ok((SELECT count(*) FROM cm_shifts WHERE is_test) = 0, 'reset removes test shifts');
  PERFORM pg_temp.ok((SELECT count(*) FROM cm_sales WHERE is_test) = 0 AND (SELECT count(*) FROM cm_refills WHERE is_test) = 0
                 AND (SELECT count(*) FROM cm_shift_counts WHERE is_test) = 0 AND (SELECT count(*) FROM cm_flags WHERE is_test) = 0,
                 'reset removes test sales, refills, counts and flags');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM cm_stock_zones r FULL JOIN cm_test_stock_zones t USING (kiosk_id, product_id)
                                 WHERE r.display_qty IS DISTINCT FROM t.display_qty OR r.back_qty IS DISTINCT FROM t.back_qty OR r.active IS DISTINCT FROM t.active),
                 'reset re-copies the real zones into the sandbox');
  PERFORM pg_temp.ok((SELECT count(*) FROM cm_shifts WHERE status = 'open' AND NOT is_test) = 1, 'reset does not touch the real open shift');
  PERFORM pg_temp.ok(pg_temp.snap(cm) = s1, 'reset leaves every real figure and location_stock unchanged');

  -- 7. Real reports count only real rows.
  n := (SELECT count(*) FROM cm_sales WHERE NOT is_test);
  PERFORM pg_temp.ok(n = 1, 'real sales report counts only the one real sale (' || n || ')');
  PERFORM pg_temp.ok((SELECT count(*) FROM cm_sales WHERE is_test) = 0, 'no test sales left after reset');

  RAISE NOTICE 'ALL CM TEST-MODE CHECKS PASSED';
END $t$;
ROLLBACK;
