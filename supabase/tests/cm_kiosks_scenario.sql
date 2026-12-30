-- Kiosks (Central Market + Sunway Pyramid): the till functions on BOTH kiosks, and isolation.
--
-- Run on a scratch database after every migration up to 20261231_cm_kiosks.sql, with
-- supabase/tests/scenario_prelude.sql and supabase/tests/cm_kiosks_snapshot.sql loaded
-- (scripts/test-cm-sql-scenarios.sh does this). One transaction, rolled back.
-- Each block raises on failure. The last line prints PASSED. Every name is invented.
--
-- Covers:
--   * Sunway before go-live: NOT_LIVE; admin paste opening (off-list SKU added, others 0) in a
--     savepoint; PT blind opening (draft, incomplete refused, confirm); BASELINE_DONE afterwards.
--   * One open shift per kiosk; first_of_day per kiosk; a PT on a shift at one kiosk cannot open,
--     join by handover, or be handed to at the other (OPEN_AT_OTHER_KIOSK).
--   * KIOSK_MISMATCH: a CM shift on a Sunway sale (and back), a write-off, a parked resolve.
--   * Sunway sale, void, refill, write-off + void, exchange + void, restock count + void, admin
--     adjust, parked item resolve, end of day: CM's rows, zones and stock are byte-identical before
--     and after. Then the CM side: Sunway identical before and after.
--   * External stock at the Sunway location lands in SUNWAY Back; Office never changes.
--   * Reset test data rebuilds each kiosk's sandbox from its own zones.
--   * Pay lines: the same PT, same day and shift, at both kiosks = two lines.

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE ids (k TEXT PRIMARY KEY, v UUID NOT NULL);
CREATE OR REPLACE FUNCTION pg_temp.id(p_k TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = p_k $$;
CREATE OR REPLACE FUNCTION pg_temp.pid(p_sku TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM public.products WHERE sku = p_sku $$;
CREATE OR REPLACE FUNCTION pg_temp.kid(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM public.cm_kiosks WHERE code = p_code $$;
CREATE OR REPLACE FUNCTION pg_temp.kloc(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT location_id FROM public.cm_kiosks WHERE code = p_code $$;
CREATE OR REPLACE FUNCTION pg_temp.zone(p_code TEXT, p_sku TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT display_qty || '/' || back_qty FROM public.cm_stock_zones WHERE kiosk_id = pg_temp.kid(p_code) AND product_id = pg_temp.pid(p_sku) $$;
CREATE OR REPLACE FUNCTION pg_temp.loc(p_code TEXT, p_sku TEXT) RETURNS INT LANGUAGE sql AS $$
  SELECT COALESCE((SELECT quantity FROM public.location_stock WHERE location_id = pg_temp.kloc(p_code) AND product_id = pg_temp.pid(p_sku)), 0) $$;
CREATE OR REPLACE FUNCTION pg_temp.eq(p_got TEXT, p_want TEXT, p_what TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAILED: % = %, want %', p_what, p_got, p_want; END IF; END $$;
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
CREATE OR REPLACE FUNCTION pg_temp.office() RETURNS UUID LANGUAGE sql AS $$
  SELECT id FROM public.stock_locations WHERE type = 'office' ORDER BY name LIMIT 1 $$;
-- One stock line of a sale.
CREATE OR REPLACE FUNCTION pg_temp.line(p_sku TEXT, p_qty INT) RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_build_object('product_id', id, 'sku', sku, 'name', name, 'kind', 'stock', 'qty', p_qty,
                            'stock_qty', p_qty, 'unit_price', 12, 'is_pair', true)
  FROM public.products WHERE sku = p_sku $$;
-- A full count of a kiosk's on-list SKUs: display/back as they stand.
CREATE OR REPLACE FUNCTION pg_temp.count_of(p_code TEXT, p_zone TEXT) RETURNS JSONB LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', z.product_id,
           'counted', CASE WHEN p_zone = 'display' THEN z.display_qty ELSE z.back_qty END)), '[]'::jsonb)
  FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
  WHERE z.kiosk_id = pg_temp.kid(p_code) AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) $$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
SELECT set_config('xcms.cm_internal', 'on', true);
INSERT INTO public.products (sku, name, category) VALUES
  ('K1', 'Plain Series - Ankle - Black', 'ankle'),
  ('K2', 'Plain Series - Ankle - White', 'ankle'),
  ('K3', 'Plain Series - Crew - Grey', 'crew'),
  ('K4', 'Plain Series - Crew - Navy', 'crew'),
  ('K5', 'Plain Series - Half - Red', 'half');           -- eligible, on neither list
INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
SELECT pg_temp.kid('cm'), id, 5, 3, 6, true FROM public.products WHERE sku IN ('K1', 'K2', 'K3', 'K4');
-- Sunway's list as the migration leaves it: a copy of CM's list at 0/0.
INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
SELECT pg_temp.kid('sunway'), id, 0, 0, 6, true FROM public.products WHERE sku IN ('K1', 'K2', 'K3', 'K4');
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT pg_temp.kloc('cm'), id, 8 FROM public.products WHERE sku IN ('K1', 'K2', 'K3', 'K4');
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT pg_temp.office(), id, 100 FROM public.products;
UPDATE public.cm_kiosks SET baseline_at = now() WHERE code = 'cm';
SELECT public.cm_test_reset();
SELECT set_config('xcms.cm_internal', 'off', true);

INSERT INTO ids SELECT 'admin', gen_random_uuid();
INSERT INTO auth.users (id, email) SELECT v, 'kiosk-scenario-admin@example.test' FROM ids WHERE k = 'admin';
INSERT INTO public.profiles (id, full_name, role) SELECT v, 'Test Admin', 'super_admin' FROM ids WHERE k = 'admin';
INSERT INTO ids SELECT 'A', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test PT Ann', false FROM ids WHERE k = 'A';
INSERT INTO ids SELECT 'B', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test PT Ben', false FROM ids WHERE k = 'B';
INSERT INTO ids SELECT 'C', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test PT Cy', false FROM ids WHERE k = 'C';
INSERT INTO ids SELECT 'D', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test PT Di', false FROM ids WHERE k = 'D';
INSERT INTO ids SELECT 'T', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test Tess', true FROM ids WHERE k = 'T';

CREATE TEMP TABLE office_before AS
SELECT product_id, quantity FROM public.location_stock WHERE location_id = pg_temp.office();

-- ── 1. Sunway before go-live ────────────────────────────────────────────────
DO $$ BEGIN
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, gen_random_uuid(), %L, 200)', pg_temp.kid('sunway'), pg_temp.id('B')), 'CM:NOT_LIVE');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, gen_random_uuid(), %L, 200)', gen_random_uuid(), pg_temp.id('B')), 'CM:KIOSK_UNKNOWN');
  RAISE NOTICE 'ok 1: Sunway refuses a real shift before its opening count; an unknown kiosk is refused';
END $$;

-- ── 2. Admin paste opening (rolled back), then the PT blind opening ─────────
SELECT kiosk_snap.take('cm_before_opening', 'cm', 'kiosk');
SAVEPOINT admin_paste;
DO $$
DECLARE r JSONB;
BEGIN
  -- Pasted: K1 3 on Display, K5 (off-list, eligible) 4 in Back. Everything else on the list = 0.
  r := public.cm_confirm_opening(pg_temp.kid('sunway'), pg_temp.id('admin'), jsonb_build_array(
    jsonb_build_object('product_id', pg_temp.pid('K1'), 'display', 3, 'back', 0),
    jsonb_build_object('product_id', pg_temp.pid('K2'), 'display', 0, 'back', 0),
    jsonb_build_object('product_id', pg_temp.pid('K3'), 'display', 0, 'back', 0),
    jsonb_build_object('product_id', pg_temp.pid('K4'), 'display', 0, 'back', 0),
    jsonb_build_object('product_id', pg_temp.pid('K5'), 'display', 0, 'back', 4)));
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K1'), '3/0', 'sunway K1 after paste');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K5'), '0/4', 'sunway K5 (added) after paste');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K1')::text, '3', 'sunway location K1');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K5')::text, '4', 'sunway location K5');
  PERFORM pg_temp.eq((SELECT (baseline_at IS NOT NULL AND baseline_by_user IS NOT NULL)::text FROM public.cm_kiosks WHERE code = 'sunway'), 'true', 'sunway baseline by admin');
  PERFORM pg_temp.eq(pg_temp.zone('cm', 'K5'), NULL, 'CM gets no K5 row');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_confirm_opening(%L, %L, %L)', pg_temp.kid('sunway'), pg_temp.id('admin'), '[]'), 'CM:BASELINE_DONE');
  RAISE NOTICE 'ok 2a: admin paste opening at Sunway: listed SKUs set, an off-list SKU added, CM untouched';
END $$;
ROLLBACK TO SAVEPOINT admin_paste;

DO $$
DECLARE r JSONB;
BEGIN
  PERFORM public.cm_opening_save_draft(pg_temp.kid('sunway'), pg_temp.id('B'), jsonb_build_array(
    jsonb_build_object('product_id', pg_temp.pid('K1'), 'display', 4, 'back', 2)));
  PERFORM pg_temp.eq((SELECT count(*)::text FROM public.cm_opening_draft_lines WHERE kiosk_id = pg_temp.kid('sunway')), '1', 'sunway draft lines');
  PERFORM pg_temp.eq((SELECT count(*)::text FROM public.cm_opening_draft_lines WHERE kiosk_id = pg_temp.kid('cm')), '0', 'cm draft lines');
  -- K5 is not on Sunway's list: the PT path refuses it.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_opening_save_draft(%L, %L, %L)', pg_temp.kid('sunway'), pg_temp.id('B'),
    jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K5'), 'display', 1, 'back', 0))), 'CM:NOT_ON_LIST');
  -- CM is live: its draft is closed.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_opening_save_draft(%L, %L, %L)', pg_temp.kid('cm'), pg_temp.id('B'), '[]'), 'CM:BASELINE_DONE');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_confirm_opening_by_staff(%L, %L, %L)', pg_temp.kid('sunway'), pg_temp.id('B'),
    jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K1'), 'display', 4, 'back', 2))), 'CM:COUNT_INCOMPLETE');
  r := public.cm_confirm_opening_by_staff(pg_temp.kid('sunway'), pg_temp.id('B'), jsonb_build_array(
    jsonb_build_object('product_id', pg_temp.pid('K1'), 'display', 4, 'back', 2),
    jsonb_build_object('product_id', pg_temp.pid('K2'), 'display', 4, 'back', 2),
    jsonb_build_object('product_id', pg_temp.pid('K3'), 'display', 4, 'back', 2),
    jsonb_build_object('product_id', pg_temp.pid('K4'), 'display', 0, 'back', 0)));
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K1'), '4/2', 'sunway K1 after PT opening');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K1')::text, '6', 'sunway location K1 after PT opening');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K4')::text, '0', 'sunway location K4 after PT opening');
  PERFORM pg_temp.eq((SELECT baseline_by_staff::text FROM public.cm_kiosks WHERE code = 'sunway'), pg_temp.id('B')::text, 'sunway baseline by PT');
  PERFORM pg_temp.eq((SELECT count(*)::text FROM public.cm_opening_draft_lines WHERE kiosk_id = pg_temp.kid('sunway') AND confirmed_at IS NULL), '0', 'sunway draft confirmed');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_confirm_opening_by_staff(%L, %L, %L)', pg_temp.kid('sunway'), pg_temp.id('B'), '[]'), 'CM:BASELINE_DONE');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_opening_save_draft(%L, %L, %L)', pg_temp.kid('sunway'), pg_temp.id('B'), '[]'), 'CM:BASELINE_DONE');
  RAISE NOTICE 'ok 2b: PT blind opening at Sunway (draft, incomplete refused, confirm, then closed)';
END $$;
SELECT kiosk_snap.take('cm_after_opening', 'cm', 'kiosk');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM kiosk_snap.shots a FULL JOIN kiosk_snap.shots b ON b.item = a.item AND b.label = 'cm_after_opening'
             WHERE a.label = 'cm_before_opening' AND (a.digest IS DISTINCT FROM b.digest OR a.n IS DISTINCT FROM b.n)) THEN
    RAISE EXCEPTION 'FAILED: the Sunway opening changed CM';
  END IF;
  RAISE NOTICE 'ok 2c: CM identical before and after the Sunway opening';
END $$;

-- ── 3. Shifts per kiosk; one PT at one kiosk ───────────────────────────────
DO $$
DECLARE r JSONB;
BEGIN
  r := public.cm_open_shift(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('A'), 200);
  INSERT INTO ids VALUES ('cm_shift', (r->>'shift_id')::uuid);
  PERFORM pg_temp.eq(r->>'first_of_day', 'true', 'CM first of day');
  -- Ann is on CM: Sunway refuses her, by name of the other kiosk.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, gen_random_uuid(), %L, 200)', pg_temp.kid('sunway'), pg_temp.id('A')), 'CM:OPEN_AT_OTHER_KIOSK:Central Market');
  r := public.cm_open_shift(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('B'), 200);
  INSERT INTO ids VALUES ('sw_shift', (r->>'shift_id')::uuid);
  PERFORM pg_temp.eq(r->>'first_of_day', 'true', 'Sunway first of day (per kiosk)');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, gen_random_uuid(), %L, 200)', pg_temp.kid('sunway'), pg_temp.id('C')), 'CM:SHIFT_OPEN');
  -- Ben is on Sunway and CM has a shift too: he is told about his own shift first.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, gen_random_uuid(), %L, 200)', pg_temp.kid('cm'), pg_temp.id('B')), 'CM:OPEN_AT_OTHER_KIOSK:Sunway Pyramid');
  -- The same client_id replayed at the other kiosk is refused, not returned.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, (SELECT client_id FROM public.cm_shifts WHERE id = %L), %L, 200)',
    pg_temp.kid('sunway'), pg_temp.id('cm_shift'), pg_temp.id('A')), 'CM:KIOSK_MISMATCH');
  -- A handover at Sunway to Ann (on CM) is refused.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_handover(%L, gen_random_uuid(), %L, %L, %L, %L, %L, 0, 0, %L, %L, false)',
    pg_temp.kid('sunway'), pg_temp.id('sw_shift'), pg_temp.id('B'), pg_temp.id('A'), pg_temp.count_of('sunway', 'display'), '[]', '{}', '[]'),
    'CM:OPEN_AT_OTHER_KIOSK');
  RAISE NOTICE 'ok 3: one open shift per kiosk, first of day per kiosk, a PT cannot be at both kiosks';
END $$;

-- ── 4. Kiosk mismatch ──────────────────────────────────────────────────────
DO $$ BEGIN
  PERFORM pg_temp.expect_error(format('SELECT public.cm_record_sale(%L, gen_random_uuid(), %L, %L, %L, 12, NULL, 0, 12, 12, 0, %L, false)',
    pg_temp.kid('sunway'), pg_temp.id('cm_shift'), pg_temp.id('A'), 'cash', jsonb_build_array(pg_temp.line('K1', 1))), 'CM:KIOSK_MISMATCH');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_record_sale(%L, gen_random_uuid(), %L, %L, %L, 12, NULL, 0, 12, 12, 0, %L, false)',
    pg_temp.kid('cm'), pg_temp.id('sw_shift'), pg_temp.id('B'), 'cash', jsonb_build_array(pg_temp.line('K1', 1))), 'CM:KIOSK_MISMATCH');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_refill(%L, gen_random_uuid(), %L, %L, %L)',
    pg_temp.kid('sunway'), pg_temp.id('cm_shift'), pg_temp.id('A'), jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K1'), 'qty', 1))), 'CM:KIOSK_MISMATCH');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_record_writeoff(%L, gen_random_uuid(), %L, %L, %L, 1, %L, %L, NULL, %L, false)',
    pg_temp.kid('sunway'), pg_temp.id('cm_shift'), pg_temp.id('A'), pg_temp.pid('K1'), 'display', 'damaged', 'x.jpg'), 'CM:KIOSK_MISMATCH');
  RAISE NOTICE 'ok 4: a CM shift id is refused at Sunway and the other way round';
END $$;

-- ── 5. A full Sunway day leaves CM byte-identical ──────────────────────────
SELECT kiosk_snap.take('cm_before_sunway_day', 'cm', 'kiosk');
DO $$
DECLARE r JSONB; v_id UUID; v_park UUID;
BEGIN
  -- Sale of 2 x K1 from Display (4 -> 2), location 6 -> 4.
  r := public.cm_record_sale(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'), 'cash', 24, NULL, 0, 24, 50, 26,
                             jsonb_build_array(pg_temp.line('K1', 2)), false);
  INSERT INTO ids VALUES ('sw_sale', (r->>'sale_id')::uuid);
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K1'), '2/2', 'sunway K1 after sale');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K1')::text, '4', 'sunway location K1 after sale');
  -- A second sale, voided: stock back on Display.
  r := public.cm_record_sale(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'), 'qr', 12, NULL, 0, 12, NULL, NULL,
                             jsonb_build_array(pg_temp.line('K2', 1)), false);
  PERFORM public.cm_void_sale(pg_temp.kid('sunway'), gen_random_uuid(), (r->>'sale_id')::uuid, pg_temp.id('sw_shift'), pg_temp.id('B'), 'wrong item');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K2'), '4/2', 'sunway K2 after sale + void');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_void_sale(%L, gen_random_uuid(), %L, %L, %L, %L)',
    pg_temp.kid('cm'), pg_temp.id('sw_sale'), pg_temp.id('cm_shift'), pg_temp.id('A'), 'x'), 'CM:');
  -- Refill 2 x K1 Back -> Display.
  PERFORM public.cm_refill(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'),
                           jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K1'), 'qty', 2)));
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K1'), '4/0', 'sunway K1 after refill');
  -- Write-off 1 x K3 (photo), then the admin voids it.
  r := public.cm_record_writeoff(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'), pg_temp.pid('K3'), 1,
                                 'display', 'damaged', NULL, 'cm/writeoffs/test.jpg', false);
  v_id := COALESCE((r->>'writeoff_id')::uuid, (r->>'id')::uuid);
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K3'), '3/2', 'sunway K3 after write-off');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_void_writeoff(%L, %L, %L, %L)', pg_temp.kid('cm'), pg_temp.id('admin'), v_id, 'x'), 'CM:KIOSK_MISMATCH');
  PERFORM public.cm_void_writeoff(pg_temp.kid('sunway'), pg_temp.id('admin'), v_id, 'counted wrong');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K3'), '4/2', 'sunway K3 after write-off void');
  -- Exchange: K2 returned, K3 given from Display; then voided.
  r := public.cm_record_exchange(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'), 'Test Customer', NULL, NULL,
                                 'cm/exchanges/test.jpg',
                                 jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K2'), 'qty', 1)),
                                 jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K3'), 'qty', 1, 'zone', 'display')), false);
  v_id := COALESCE((r->>'exchange_id')::uuid, (r->>'id')::uuid);
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K3'), '3/2', 'sunway K3 after exchange');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_void_exchange(%L, %L, %L, %L)', pg_temp.kid('cm'), pg_temp.id('admin'), v_id, 'x'), 'CM:KIOSK_MISMATCH');
  PERFORM public.cm_void_exchange(pg_temp.kid('sunway'), pg_temp.id('admin'), v_id, 'test');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K3'), '4/2', 'sunway K3 after exchange void');
  -- Restock count: 5 x K4 from Office into Back; then voided.
  r := public.cm_receive_incoming(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'), 'office', NULL, NULL,
                                  'cm/incoming/test.jpg', jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K4'), 'qty', 5)));
  v_id := COALESCE((r->>'incoming_id')::uuid, (r->>'id')::uuid);
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K4'), '0/5', 'sunway K4 after restock count');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K4')::text, '5', 'sunway location K4 after restock count');
  PERFORM pg_temp.expect_error(format('SELECT public.cm_void_incoming(%L, %L, %L, %L)', pg_temp.kid('cm'), pg_temp.id('admin'), v_id, 'x'), 'CM:KIOSK_MISMATCH');
  PERFORM public.cm_void_incoming(pg_temp.kid('sunway'), pg_temp.id('admin'), v_id, 'test');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K4'), '0/0', 'sunway K4 after restock void');
  -- Admin adjust +1 K4 Back.
  PERFORM public.cm_admin_adjust(pg_temp.kid('sunway'), pg_temp.id('admin'), pg_temp.pid('K4'), 'back', 1, 'found one');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K4'), '0/1', 'sunway K4 after adjust');
  PERFORM pg_temp.eq(pg_temp.loc('sunway', 'K4')::text, '1', 'sunway location K4 after adjust');
  -- Parked: Cy (not on the Sunway shift) made a write-off offline; the admin applies it to the open Sunway shift.
  r := public.cm_park_item(pg_temp.kid('sunway'), gen_random_uuid(), 'writeoff',
         jsonb_build_object('product_id', pg_temp.pid('K2'), 'qty', 1, 'zone', 'display', 'reason', 'damaged', 'photo_path', 'cm/writeoffs/p.jpg', 'offline', true),
         'K2 x1', pg_temp.id('C'), pg_temp.id('sw_shift'), 'NOT_ON_SHIFT', 'Not on this shift', 'test phone', now());
  v_park := COALESCE((r->>'parked_id')::uuid, (r->>'id')::uuid);
  PERFORM pg_temp.expect_error(format('SELECT public.cm_resolve_parked(%L, %L, %L, %L, NULL)', pg_temp.kid('cm'), pg_temp.id('admin'), v_park, 'apply'), 'CM:KIOSK_MISMATCH');
  PERFORM public.cm_resolve_parked(pg_temp.kid('sunway'), pg_temp.id('admin'), v_park, 'apply', 'ok');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K2'), '3/2', 'sunway K2 after parked write-off applied');
  -- External stock into the Sunway location (a transfer): lands in Sunway BACK.
  UPDATE public.location_stock SET quantity = quantity + 3 WHERE location_id = pg_temp.kloc('sunway') AND product_id = pg_temp.pid('K2');
  PERFORM pg_temp.eq(pg_temp.zone('sunway', 'K2'), '3/5', 'sunway K2 after external +3');
  RAISE NOTICE 'ok 5a: Sunway sale, void, refill, write-off+void, exchange+void, restock+void, adjust, parked, external stock';
END $$;

-- End of day at Sunway: Ben closes with full Display + Back counts.
DO $$
DECLARE r JSONB;
BEGIN
  r := public.cm_handover(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('sw_shift'), pg_temp.id('B'), NULL,
                          pg_temp.count_of('sunway', 'display'), pg_temp.count_of('sunway', 'back'), 24, 0, '{}', '[]', false);
  PERFORM pg_temp.eq((SELECT status FROM public.cm_shifts WHERE id = pg_temp.id('sw_shift')), 'closed', 'sunway shift closed');
  PERFORM pg_temp.eq((SELECT status FROM public.cm_shifts WHERE id = pg_temp.id('cm_shift')), 'open', 'CM shift still open');
  RAISE NOTICE 'ok 5b: end of day at Sunway closes only the Sunway shift';
END $$;

SELECT kiosk_snap.take('cm_after_sunway_day', 'cm', 'kiosk');
DO $$
DECLARE v_bad TEXT;
BEGIN
  SELECT string_agg(COALESCE(a.item, b.item), ', ') INTO v_bad
  FROM (SELECT * FROM kiosk_snap.shots WHERE label = 'cm_before_sunway_day') a
  FULL JOIN (SELECT * FROM kiosk_snap.shots WHERE label = 'cm_after_sunway_day') b ON b.item = a.item
  WHERE a.digest IS DISTINCT FROM b.digest OR a.n IS DISTINCT FROM b.n;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FAILED: a Sunway day changed CM: %', v_bad; END IF;
  RAISE NOTICE 'ok 5c: CM byte-identical before and after a full Sunway day';
END $$;

-- ── 6. A CM day leaves Sunway byte-identical ───────────────────────────────
SELECT kiosk_snap.take('sw_before_cm_day', 'sunway', 'kiosk');
DO $$
DECLARE r JSONB; v_id UUID;
BEGIN
  r := public.cm_record_sale(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('cm_shift'), pg_temp.id('A'), 'card', 12, NULL, 0, 12, NULL, NULL,
                             jsonb_build_array(pg_temp.line('K1', 1)), false);
  PERFORM public.cm_void_sale(pg_temp.kid('cm'), gen_random_uuid(), (r->>'sale_id')::uuid, pg_temp.id('cm_shift'), pg_temp.id('A'), 'test');
  r := public.cm_record_sale(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('cm_shift'), pg_temp.id('A'), 'cash', 12, NULL, 0, 12, 20, 8,
                             jsonb_build_array(pg_temp.line('K2', 1)), false);
  PERFORM pg_temp.eq(pg_temp.zone('cm', 'K2'), '4/3', 'cm K2 after sale');
  PERFORM public.cm_refill(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('cm_shift'), pg_temp.id('A'),
                           jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K2'), 'qty', 1)));
  r := public.cm_record_writeoff(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('cm_shift'), pg_temp.id('A'), pg_temp.pid('K3'), 1,
                                 'back', 'failed_patch', NULL, 'cm/writeoffs/t.jpg', false);
  r := public.cm_receive_incoming(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('cm_shift'), pg_temp.id('A'), 'office', NULL, NULL,
                                  'cm/incoming/t.jpg', jsonb_build_array(jsonb_build_object('product_id', pg_temp.pid('K4'), 'qty', 2)));
  PERFORM public.cm_admin_adjust(pg_temp.kid('cm'), pg_temp.id('admin'), pg_temp.pid('K1'), 'back', -1, 'lost');
  -- Now Sunway is free again and Ann is still on CM: Sunway still refuses her.
  PERFORM pg_temp.expect_error(format('SELECT public.cm_open_shift(%L, gen_random_uuid(), %L, 200)', pg_temp.kid('sunway'), pg_temp.id('A')), 'CM:OPEN_AT_OTHER_KIOSK');
  -- Ann leaves CM's shift (hand over to Di); then she can open Sunway.
  r := public.cm_handover(pg_temp.kid('cm'), gen_random_uuid(), pg_temp.id('cm_shift'), pg_temp.id('A'), pg_temp.id('D'),
                          pg_temp.count_of('cm', 'display'), '[]', 0, 0, '{}', '[]', false);
  INSERT INTO ids VALUES ('cm_shift2', (r->>'new_shift_id')::uuid);
  RAISE NOTICE 'ok 6a: CM sale, void, refill, write-off, restock, adjust, handover';
END $$;
SELECT kiosk_snap.take('sw_after_cm_day', 'sunway', 'kiosk');
DO $$
DECLARE v_bad TEXT;
BEGIN
  SELECT string_agg(COALESCE(a.item, b.item), ', ') INTO v_bad
  FROM (SELECT * FROM kiosk_snap.shots WHERE label = 'sw_before_cm_day') a
  FULL JOIN (SELECT * FROM kiosk_snap.shots WHERE label = 'sw_after_cm_day') b ON b.item = a.item
  WHERE a.digest IS DISTINCT FROM b.digest OR a.n IS DISTINCT FROM b.n;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FAILED: a CM day changed Sunway: %', v_bad; END IF;
  RAISE NOTICE 'ok 6b: Sunway byte-identical before and after a CM day';
END $$;

DO $$
DECLARE r JSONB;
BEGIN
  r := public.cm_open_shift(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('A'), 200);
  PERFORM pg_temp.eq(r->>'first_of_day', 'false', 'Sunway second shift of the day');
  RAISE NOTICE 'ok 6c: after handing over at CM, the PT can open Sunway';
END $$;

-- ── 7. Office never changed ────────────────────────────────────────────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM office_before o FULL JOIN (SELECT product_id, quantity FROM public.location_stock
             WHERE location_id = pg_temp.office()) n ON n.product_id = o.product_id
             WHERE o.quantity IS DISTINCT FROM n.quantity) THEN
    RAISE EXCEPTION 'FAILED: Office stock changed';
  END IF;
  RAISE NOTICE 'ok 7: Office (HQ) stock untouched';
END $$;

-- ── 8. Reset test data: each sandbox from its own kiosk ────────────────────
DO $$ BEGIN
  PERFORM public.cm_test_reset();
  IF EXISTS (SELECT 1 FROM public.cm_stock_zones z FULL JOIN public.cm_test_stock_zones t
             ON t.kiosk_id = z.kiosk_id AND t.product_id = z.product_id
             WHERE z.display_qty IS DISTINCT FROM t.display_qty OR z.back_qty IS DISTINCT FROM t.back_qty
                OR z.active IS DISTINCT FROM t.active) THEN
    RAISE EXCEPTION 'FAILED: a sandbox is not a copy of its own kiosk';
  END IF;
  PERFORM pg_temp.eq((SELECT display_qty || '/' || back_qty FROM public.cm_test_stock_zones
                      WHERE kiosk_id = pg_temp.kid('sunway') AND product_id = pg_temp.pid('K2')), pg_temp.zone('sunway', 'K2'), 'sunway sandbox K2');
  PERFORM pg_temp.eq((SELECT display_qty || '/' || back_qty FROM public.cm_test_stock_zones
                      WHERE kiosk_id = pg_temp.kid('cm') AND product_id = pg_temp.pid('K2')), pg_temp.zone('cm', 'K2'), 'cm sandbox K2');
  -- A test shift at Sunway works on the Sunway sandbox only.
  PERFORM public.cm_open_shift(pg_temp.kid('sunway'), gen_random_uuid(), pg_temp.id('T'), 0);
  RAISE NOTICE 'ok 8: Reset test data rebuilds each kiosk''s sandbox from its own zones';
END $$;

-- ── 9. Pay lines: one PT, same day and shift, at both kiosks ───────────────
DO $$
DECLARE v_week UUID; v_day DATE := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
BEGIN
  v_week := (public.cm_pay_save_week(
    (v_day - ((extract(isodow FROM v_day)::int + 3) % 7)),
    jsonb_build_array(
      jsonb_build_object('kiosk_id', pg_temp.kid('cm'), 'business_day', v_day, 'shift', 'morning', 'staff_id', pg_temp.id('A'), 'staff_name', 'Test PT Ann',
                         'hours', 3, 'sales', 450, 'base_pay', 30, 'commission', 20, 'commission_tier', 20, 'pay', 50),
      jsonb_build_object('kiosk_id', pg_temp.kid('sunway'), 'business_day', v_day, 'shift', 'morning', 'staff_id', pg_temp.id('A'), 'staff_name', 'Test PT Ann',
                         'hours', 3, 'sales', 650, 'base_pay', 30, 'commission', 50, 'commission_tier', 50, 'pay', 80),
      -- An old line with no kiosk = CM.
      jsonb_build_object('business_day', v_day, 'shift', 'evening', 'staff_id', pg_temp.id('D'), 'staff_name', 'Test PT Di',
                         'hours', 6, 'sales', 0, 'base_pay', 60, 'commission', 0, 'commission_tier', 0, 'pay', 60)),
    '{}'::jsonb, '{}'::jsonb, 'test', now(), pg_temp.id('admin'), 'calculated')).id;
  PERFORM pg_temp.eq((SELECT count(*)::text FROM public.cm_pay_lines WHERE pay_week_id = v_week), '3', 'pay lines');
  PERFORM pg_temp.eq((SELECT string_agg(k.code || ':' || l.commission_tier, ',' ORDER BY k.sort, l.shift) FROM public.cm_pay_lines l
                      JOIN public.cm_kiosks k ON k.id = l.kiosk_id WHERE l.pay_week_id = v_week),
                     'cm:0,cm:20,sunway:50', 'pay lines by kiosk');
  RAISE NOTICE 'ok 9: a PT''s week holds a CM and a Sunway line for the same slot; no kiosk = CM';
END $$;

DO $$ BEGIN RAISE NOTICE 'CM KIOSKS SCENARIO PASSED'; END $$;
ROLLBACK;
