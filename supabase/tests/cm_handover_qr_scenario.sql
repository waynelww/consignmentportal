-- Central Market: QR + spot-check handover, end to end on the SQL functions.
--
-- Run on a fresh database after every migration up to 20261231_cm_kiosks.sql (the test runs in one
-- transaction and rolls back, so it leaves nothing behind), once per kiosk:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v kiosk=cm     -f supabase/tests/cm_handover_qr_scenario.sql
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v kiosk=sunway -f supabase/tests/cm_handover_qr_scenario.sql
-- (scripts/test-cm-sql-scenarios.sh does both). With no -v kiosk it runs on Central Market.
-- Each block raises on failure. The last line prints PASSED.
--
-- Covers: the match path, a mismatch with two recount rounds, a cash-only recount,
-- single use, expiry, the sales block while pending, cancel, the mode guard, and that
-- test handovers never write real stock, real shifts or real zones.

\set ON_ERROR_STOP on
\if :{?kiosk}
\else
  \set kiosk cm
\endif
BEGIN;

-- The kiosk under test (every till function takes it first).
CREATE TEMP TABLE kio AS SELECT id, location_id FROM public.cm_kiosks WHERE code = :'kiosk';
CREATE OR REPLACE FUNCTION pg_temp.k() RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM kio $$;
DO $$ BEGIN IF (SELECT count(*) FROM kio) <> 1 THEN RAISE EXCEPTION 'unknown kiosk'; END IF; END $$;

CREATE TEMP TABLE ids (k TEXT PRIMARY KEY, v UUID NOT NULL);
CREATE OR REPLACE FUNCTION pg_temp.id(p_k TEXT) RETURNS UUID LANGUAGE sql AS $$
  SELECT v FROM ids WHERE k = p_k $$;

-- Every active product counted at 4, except the SKUs given in p_over (sku -> count).
CREATE OR REPLACE FUNCTION pg_temp.counts(p_over JSONB DEFAULT '{}') RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'counted', COALESCE((p_over->>p.sku)::int, 4)) ORDER BY p.sku)
  FROM public.products p WHERE p.is_active $$;

-- Only the given SKUs, each at the given count (for recount rounds).
CREATE OR REPLACE FUNCTION pg_temp.lines(p_over JSONB) RETURNS JSONB LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', p.id, 'counted', (p_over->>p.sku)::int) ORDER BY p.sku), '[]'::jsonb)
  FROM public.products p WHERE p_over ? p.sku $$;

CREATE OR REPLACE FUNCTION pg_temp.skus(p_list TEXT[]) RETURNS UUID[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(p.id ORDER BY p.sku), '{}') FROM public.products p WHERE p.sku = ANY (p_list) $$;

CREATE OR REPLACE FUNCTION pg_temp.payload(p_counts JSONB, p_cash NUMERIC, p_breakdown JSONB, p_card NUMERIC)
RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_build_object('display', p_counts, 'cash_counted', p_cash, 'cash_breakdown', p_breakdown,
    'card_terminal_total', p_card, 'keep_helper', false) $$;

CREATE OR REPLACE FUNCTION pg_temp.open_shift_id(p_test BOOLEAN) RETURNS UUID LANGUAGE sql AS $$
  SELECT id FROM public.cm_shifts WHERE kiosk_id = pg_temp.k() AND status = 'open' AND is_test = p_test $$;

-- The full ten-key breakdown the till always sends (missing keys count as 0).
CREATE OR REPLACE FUNCTION pg_temp.bd(p_map JSONB) RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_object_agg(k, COALESCE((p_map->>k)::int, 0)) FROM unnest(ARRAY['100','50','20','10','5','1','0.5','0.2','0.1','0.05']) k $$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
INSERT INTO public.products (sku, name, category) VALUES
  ('A1', 'Plain Series - Ankle - Black', 'ankle'),
  ('A2', 'Plain Series - Ankle - White', 'ankle'),
  ('A3', 'Plain Series - Ankle - Grey', 'ankle'),
  ('A4', 'Plain Series - Ankle - Navy', 'ankle'),
  ('A5', 'Plain Series - Ankle - Red', 'ankle'),
  ('A6', 'Plain Series - Ankle - Pink', 'ankle');

INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
SELECT pg_temp.k(), id, 4, 2, 6, true FROM public.products;
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT (SELECT location_id FROM kio), id, 6 FROM public.products;
UPDATE public.cm_kiosks SET baseline_at = now() WHERE id = pg_temp.k();

INSERT INTO ids SELECT 'A', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'PT Ann', false FROM ids WHERE k = 'A';
INSERT INTO ids SELECT 'B', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'PT Ben', false FROM ids WHERE k = 'B';
INSERT INTO ids SELECT 'C', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'PT Cy', false FROM ids WHERE k = 'C';
INSERT INTO ids SELECT 'TA', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test Ann', true FROM ids WHERE k = 'TA';
INSERT INTO ids SELECT 'TB', gen_random_uuid(); INSERT INTO public.cm_staff (id, name, is_test) SELECT v, 'Test Ben', true FROM ids WHERE k = 'TB';

-- The first real shift of the day, opened by A with a 200 float.
SELECT public.cm_open_shift(pg_temp.k(), gen_random_uuid(), pg_temp.id('A'), 200);
INSERT INTO ids SELECT 'shift1', pg_temp.open_shift_id(false);

-- ── 1. Match path (real) ───────────────────────────────────────────────────
-- A hands over. Nothing closes yet; the shift is still open.
INSERT INTO ids SELECT 'h1', (public.cm_handover_start(pg_temp.k(), 'hash-h1', 'ABCD23', pg_temp.id('shift1'), pg_temp.id('A'),
  pg_temp.payload(pg_temp.counts(), 100, pg_temp.bd('{"100":1}'), 50), 10)->>'handover_id')::uuid;
DO $$ BEGIN
  IF (SELECT status FROM public.cm_shifts WHERE id = pg_temp.id('shift1')) <> 'open' THEN
    RAISE EXCEPTION 'FAILED: a pending handover must not close the shift';
  END IF;
  RAISE NOTICE 'ok 1a: pending handover leaves the shift open';
END $$;

-- While pending: no sale, refill, write-off or exchange on that shift.
DO $$ BEGIN
  BEGIN
    INSERT INTO public.cm_sales (kiosk_id, client_id, sale_no, shift_id, staff_id, business_day, payment_method, subtotal, total)
    VALUES (pg_temp.k(), gen_random_uuid(), 1, pg_temp.id('shift1'), pg_temp.id('A'), CURRENT_DATE, 'cash', 1, 1);
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:HANDOVER_PENDING%' THEN RAISE EXCEPTION 'FAILED: sale while pending: %', SQLERRM; END IF;
  END;
  BEGIN
    INSERT INTO public.cm_refills (kiosk_id, client_id, shift_id, staff_id, product_id, qty)
    VALUES (pg_temp.k(), gen_random_uuid(), pg_temp.id('shift1'), pg_temp.id('A'), (SELECT id FROM public.products WHERE sku = 'A1'), 1);
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:HANDOVER_PENDING%' THEN RAISE EXCEPTION 'FAILED: refill while pending: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 1b: sales and refills are refused while a handover is pending';
END $$;

-- The outgoing PT cannot be the incoming PT.
DO $$ BEGIN
  BEGIN
    PERFORM public.cm_handover_join(pg_temp.k(), pg_temp.id('h1'), pg_temp.id('A'), pg_temp.skus(ARRAY['A1','A2','A3','A4','A5']));
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:SAME_PT%' THEN RAISE EXCEPTION 'FAILED: same PT join: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 1c: the outgoing PT cannot join their own handover';
END $$;

-- B joins; the picks are five SKUs (the server's choice, passed in here).
SELECT public.cm_handover_join(pg_temp.k(), pg_temp.id('h1'), pg_temp.id('B'), pg_temp.skus(ARRAY['A1','A2','A3','A4','A5']));
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h1'), 1, 'incoming', pg_temp.id('B'),
  pg_temp.lines('{"A1":4,"A2":4,"A3":4,"A4":4,"A5":4}'), '{"total_sen":10000}');
SELECT public.cm_handover_complete(pg_temp.k(), pg_temp.id('h1'), 1, pg_temp.id('B'));

DO $$ BEGIN
  IF (SELECT status FROM public.cm_shifts WHERE id = pg_temp.id('shift1')) <> 'closed' THEN RAISE EXCEPTION 'FAILED: match did not close shift 1'; END IF;
  IF (SELECT cash_counted FROM public.cm_shifts WHERE id = pg_temp.id('shift1')) <> 100 THEN RAISE EXCEPTION 'FAILED: cash on closed shift'; END IF;
  IF (SELECT used_at IS NOT NULL FROM public.cm_handover_tokens WHERE id = pg_temp.id('h1')) IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: token not used'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_shift_staff s WHERE s.shift_id = (SELECT new_shift_id FROM public.cm_handover_tokens WHERE id = pg_temp.id('h1'))
                  AND s.staff_id = pg_temp.id('B') AND s.role = 'owner') THEN RAISE EXCEPTION 'FAILED: incoming PT does not own the new shift'; END IF;
  IF (SELECT opening_float FROM public.cm_shifts WHERE id = (SELECT new_shift_id FROM public.cm_handover_tokens WHERE id = pg_temp.id('h1'))) <> 100 THEN
    RAISE EXCEPTION 'FAILED: new shift float is the counted cash';
  END IF;
  IF EXISTS (SELECT 1 FROM public.stock_transfers) THEN RAISE EXCEPTION 'FAILED: a clean match must move no stock'; END IF;
  RAISE NOTICE 'ok 1d: a match closes the shift, opens B''s shift with the counted float, moves no stock';
END $$;
INSERT INTO ids SELECT 'shift2', (SELECT new_shift_id FROM public.cm_handover_tokens WHERE id = pg_temp.id('h1'));

-- Single use: the same token cannot complete again, nor be joined by anyone.
DO $$ BEGIN
  BEGIN
    PERFORM public.cm_handover_join(pg_temp.k(), pg_temp.id('h1'), pg_temp.id('C'), pg_temp.skus(ARRAY['A1']));
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:HANDOVER_USED%' THEN RAISE EXCEPTION 'FAILED: used token joined: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 1e: a used token cannot be joined again';
END $$;

-- ── 2. Mismatch, then two recount rounds, then agreement (real) ────────────
-- B hands over. The outgoing count says A2 = 3; the drawer is right.
INSERT INTO ids SELECT 'h2', (public.cm_handover_start(pg_temp.k(), 'hash-h2', 'BCDE23', pg_temp.id('shift2'), pg_temp.id('B'),
  pg_temp.payload(pg_temp.counts('{"A2":3}'), 100, pg_temp.bd('{"100":1}'), 50), 10)->>'handover_id')::uuid;
DO $$ BEGIN
  -- Starting again cancels the open one.
  PERFORM public.cm_handover_start(pg_temp.k(), 'hash-h2b', 'BCDE24', pg_temp.id('shift2'), pg_temp.id('B'),
    pg_temp.payload(pg_temp.counts('{"A2":3}'), 100, pg_temp.bd('{"100":1}'), 50), 10);
  IF (SELECT cancelled_at IS NULL FROM public.cm_handover_tokens WHERE id = pg_temp.id('h2')) THEN
    RAISE EXCEPTION 'FAILED: a new Hand over must cancel the open token';
  END IF;
  RAISE NOTICE 'ok 2a: a new Hand over cancels the open token';
END $$;
-- Keep the open one (the second start above is the live token; replace the id).
UPDATE ids SET v = (SELECT id FROM public.cm_handover_tokens WHERE short_code = 'BCDE24') WHERE k = 'h2';

SELECT public.cm_handover_join(pg_temp.k(), pg_temp.id('h2'), pg_temp.id('C'), pg_temp.skus(ARRAY['A1','A2','A3','A4','A5']));
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h2'), 1, 'incoming', pg_temp.id('C'),
  pg_temp.lines('{"A1":4,"A2":4,"A3":4,"A4":4,"A5":4}'), '{"total_sen":10000}');

-- The round is not complete for a match (A2 differs): completing is refused.
DO $$ BEGIN
  BEGIN
    PERFORM public.cm_handover_complete(pg_temp.k(), pg_temp.id('h2'), 1, pg_temp.id('C'));
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:RECOUNT_MISMATCH%' THEN RAISE EXCEPTION 'FAILED: a count that differs must not complete: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 2b: a spot count that differs cannot complete';
END $$;

-- Mismatch on A2: round 2 recounts A2 only.
SELECT public.cm_handover_mismatch(pg_temp.k(), pg_temp.id('h2'), 1, pg_temp.skus(ARRAY['A2']), false);

-- Round 2: incoming says 4, outgoing (recounting) says 5: no agreement.
DO $$ BEGIN
  PERFORM public.cm_handover_submit(pg_temp.k(), pg_temp.id('h2'), 2, 'incoming', pg_temp.id('C'), pg_temp.lines('{"A2":4}'), NULL);
  PERFORM public.cm_handover_submit(pg_temp.k(), pg_temp.id('h2'), 2, 'outgoing', pg_temp.id('B'), pg_temp.lines('{"A2":5}'), NULL);
  BEGIN
    PERFORM public.cm_handover_complete(pg_temp.k(), pg_temp.id('h2'), 2, pg_temp.id('C'));
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:RECOUNT_MISMATCH%' THEN RAISE EXCEPTION 'FAILED: recount that disagrees must not complete: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 2c: recount counts that disagree cannot complete';
END $$;

-- Both PTs count again: the same line, now agreed at 4.
SELECT public.cm_handover_mismatch(pg_temp.k(), pg_temp.id('h2'), 2, pg_temp.skus(ARRAY['A2']), false);
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h2'), 3, 'incoming', pg_temp.id('C'), pg_temp.lines('{"A2":4}'), NULL);
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h2'), 3, 'outgoing', pg_temp.id('B'), pg_temp.lines('{"A2":4}'), NULL);
SELECT public.cm_handover_complete(pg_temp.k(), pg_temp.id('h2'), 3, pg_temp.id('C'));

DO $$ BEGIN
  IF (SELECT display_qty FROM public.cm_stock_zones WHERE product_id = (SELECT id FROM public.products WHERE sku = 'A2')) <> 4 THEN
    RAISE EXCEPTION 'FAILED: the agreed recount (4) must set the zone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_start_checks c JOIN public.products p ON p.id = c.product_id
                 WHERE c.shift_id = pg_temp.id('shift2') AND p.sku = 'A2' AND c.previous_count = 3
                   AND c.recount_by_a = 4 AND c.recount_by_b = 4) THEN
    RAISE EXCEPTION 'FAILED: the first count (3) and the agreed recount (4) must both be kept';
  END IF;
  IF (SELECT round_no FROM public.cm_handover_tokens WHERE id = pg_temp.id('h2')) <> 3 THEN RAISE EXCEPTION 'FAILED: round count'; END IF;
  RAISE NOTICE 'ok 2d: mismatch -> recount twice -> agreement completes; first and agreed counts are both kept';
END $$;
INSERT INTO ids SELECT 'shift3', (SELECT new_shift_id FROM public.cm_handover_tokens WHERE id = pg_temp.id('h2'));

-- ── 3. Cash-only recount (real) ────────────────────────────────────────────
INSERT INTO ids SELECT 'h3', (public.cm_handover_start(pg_temp.k(), 'hash-h3', 'CDEF23', pg_temp.id('shift3'), pg_temp.id('C'),
  pg_temp.payload(pg_temp.counts(), 100, pg_temp.bd('{"100":1}'), 50), 10)->>'handover_id')::uuid;
SELECT public.cm_handover_join(pg_temp.k(), pg_temp.id('h3'), pg_temp.id('A'), pg_temp.skus(ARRAY['A1','A2','A3','A4','A5']));
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h3'), 1, 'incoming', pg_temp.id('A'),
  pg_temp.lines('{"A1":4,"A2":4,"A3":4,"A4":4,"A5":4}'), '{"total_sen":9000}');
SELECT public.cm_handover_mismatch(pg_temp.k(), pg_temp.id('h3'), 1, '{}', true);
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h3'), 2, 'incoming', pg_temp.id('A'), '[]', '{"total_sen":10000,"breakdown":{"100":1}}');
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('h3'), 2, 'outgoing', pg_temp.id('C'), '[]', '{"total_sen":10000,"breakdown":{"100":1,"50":0,"20":0,"10":0,"5":0,"1":0,"0.5":0,"0.2":0,"0.1":0,"0.05":0}}');
SELECT public.cm_handover_complete(pg_temp.k(), pg_temp.id('h3'), 2, pg_temp.id('A'));
DO $$ BEGIN
  IF (SELECT cash_counted FROM public.cm_shifts WHERE id = pg_temp.id('shift3')) <> 100 THEN RAISE EXCEPTION 'FAILED: cash recount'; END IF;
  RAISE NOTICE 'ok 3a: a cash-only mismatch recounts cash and completes';
END $$;
INSERT INTO ids SELECT 'shift4', (SELECT new_shift_id FROM public.cm_handover_tokens WHERE id = pg_temp.id('h3'));

-- ── 4. Expiry (real) and the sales block ends with it ──────────────────────
INSERT INTO ids SELECT 'h4', (public.cm_handover_start(pg_temp.k(), 'hash-h4', 'DEFG23', pg_temp.id('shift4'), pg_temp.id('A'),
  pg_temp.payload(pg_temp.counts(), 100, pg_temp.bd('{"100":1}'), 50), 10)->>'handover_id')::uuid;
UPDATE public.cm_handover_tokens SET expires_at = now() - interval '1 second' WHERE id = pg_temp.id('h4');
DO $$ BEGIN
  BEGIN
    PERFORM public.cm_handover_join(pg_temp.k(), pg_temp.id('h4'), pg_temp.id('B'), pg_temp.skus(ARRAY['A1']));
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:HANDOVER_EXPIRED%' THEN RAISE EXCEPTION 'FAILED: expired token joined: %', SQLERRM; END IF;
  END;
  -- Expired: the shift takes sales again.
  INSERT INTO public.cm_sales (kiosk_id, client_id, sale_no, shift_id, staff_id, business_day, payment_method, subtotal, total)
  VALUES (pg_temp.k(), gen_random_uuid(), 1, pg_temp.id('shift4'), pg_temp.id('A'), CURRENT_DATE, 'cash', 1, 1);
  RAISE NOTICE 'ok 4a: an expired token cannot be joined, and the shift is unblocked';
END $$;

-- ── 5. Cancel releases the block (real) ────────────────────────────────────
INSERT INTO ids SELECT 'h5', (public.cm_handover_start(pg_temp.k(), 'hash-h5', 'EFGH23', pg_temp.id('shift4'), pg_temp.id('A'),
  pg_temp.payload(pg_temp.counts(), 100, pg_temp.bd('{"100":1}'), 50), 10)->>'handover_id')::uuid;
DO $$ BEGIN
  BEGIN
    INSERT INTO public.cm_writeoffs (kiosk_id, client_id, shift_id, staff_id, business_day, product_id, sku, name, qty, reason, zone)
    SELECT pg_temp.k(), gen_random_uuid(), pg_temp.id('shift4'), pg_temp.id('A'), CURRENT_DATE, id, sku, name, 1, 'damaged', 'display'
    FROM public.products WHERE sku = 'A1';
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:HANDOVER_PENDING%' THEN RAISE EXCEPTION 'FAILED: write-off while pending: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 5a: write-offs are refused while a handover is pending';
END $$;
SELECT public.cm_handover_cancel(pg_temp.k(), pg_temp.id('h5'), pg_temp.id('A'));
DO $$ BEGIN
  INSERT INTO public.cm_sales (kiosk_id, client_id, sale_no, shift_id, staff_id, business_day, payment_method, subtotal, total)
  VALUES (pg_temp.k(), gen_random_uuid(), 2, pg_temp.id('shift4'), pg_temp.id('A'), CURRENT_DATE, 'cash', 1, 1);
  RAISE NOTICE 'ok 5b: a cancelled handover releases the block';
END $$;

-- ── 6. Test mode: test handovers never touch real rows ─────────────────────
DO $$ BEGIN
  CREATE TEMP TABLE snap_before AS
  SELECT (SELECT COUNT(*) FROM public.stock_transfers) AS transfers,
         (SELECT COALESCE(SUM(quantity), 0) FROM public.location_stock) AS loc_total,
         (SELECT COALESCE(SUM(display_qty + back_qty), 0) FROM public.cm_stock_zones) AS real_zones,
         (SELECT COUNT(*) FROM public.cm_shifts WHERE is_test = false) AS real_shifts,
         (SELECT COUNT(*) FROM public.cm_sales WHERE is_test = false) AS real_sales;
END $$;
SELECT public.cm_test_reset();
SELECT public.cm_open_shift(pg_temp.k(), gen_random_uuid(), pg_temp.id('TA'), 200);
INSERT INTO ids SELECT 'tshift1', pg_temp.open_shift_id(true);

INSERT INTO ids SELECT 'th1', (public.cm_handover_start(pg_temp.k(), 'hash-th1', 'FGHJ23', pg_temp.id('tshift1'), pg_temp.id('TA'),
  pg_temp.payload(pg_temp.counts('{"A3":2}'), 100, pg_temp.bd('{"100":1}'), 50), 10)->>'handover_id')::uuid;
-- A real PT cannot join a test handover.
DO $$ BEGIN
  BEGIN
    PERFORM public.cm_handover_join(pg_temp.k(), pg_temp.id('th1'), pg_temp.id('C'), pg_temp.skus(ARRAY['A3']));
    RAISE EXCEPTION 'no error raised';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%CM:MODE_MISMATCH%' THEN RAISE EXCEPTION 'FAILED: real PT joined a test handover: %', SQLERRM; END IF;
  END;
  RAISE NOTICE 'ok 6a: a real PT cannot join a test handover';
END $$;

SELECT public.cm_handover_join(pg_temp.k(), pg_temp.id('th1'), pg_temp.id('TB'), pg_temp.skus(ARRAY['A1','A2','A3','A4','A5']));
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('th1'), 1, 'incoming', pg_temp.id('TB'),
  pg_temp.lines('{"A1":4,"A2":4,"A3":4,"A4":4,"A5":4}'), '{"total_sen":10000}');
SELECT public.cm_handover_mismatch(pg_temp.k(), pg_temp.id('th1'), 1, pg_temp.skus(ARRAY['A3']), false);
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('th1'), 2, 'incoming', pg_temp.id('TB'), pg_temp.lines('{"A3":3}'), NULL);
SELECT public.cm_handover_submit(pg_temp.k(), pg_temp.id('th1'), 2, 'outgoing', pg_temp.id('TA'), pg_temp.lines('{"A3":3}'), NULL);
SELECT public.cm_handover_complete(pg_temp.k(), pg_temp.id('th1'), 2, pg_temp.id('TB'));

DO $$ DECLARE s RECORD; BEGIN
  SELECT (SELECT COUNT(*) FROM public.stock_transfers) AS transfers,
         (SELECT COALESCE(SUM(quantity), 0) FROM public.location_stock) AS loc_total,
         (SELECT COALESCE(SUM(display_qty + back_qty), 0) FROM public.cm_stock_zones) AS real_zones,
         (SELECT COUNT(*) FROM public.cm_shifts WHERE is_test = false) AS real_shifts,
         (SELECT COUNT(*) FROM public.cm_sales WHERE is_test = false) AS real_sales
  INTO s;
  IF s.transfers <> (SELECT transfers FROM snap_before) OR s.loc_total <> (SELECT loc_total FROM snap_before)
     OR s.real_zones <> (SELECT real_zones FROM snap_before) OR s.real_shifts <> (SELECT real_shifts FROM snap_before)
     OR s.real_sales <> (SELECT real_sales FROM snap_before) THEN
    RAISE EXCEPTION 'FAILED: a test handover wrote real tables';
  END IF;
  IF (SELECT display_qty FROM public.cm_test_stock_zones WHERE product_id = (SELECT id FROM public.products WHERE sku = 'A3')) <> 3 THEN
    RAISE EXCEPTION 'FAILED: the test sandbox must take the agreed count';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cm_shift_counts WHERE shift_id = pg_temp.id('tshift1') AND NOT is_test) THEN
    RAISE EXCEPTION 'FAILED: test shift counts must be flagged test';
  END IF;
  RAISE NOTICE 'ok 6b: a test handover (mismatch and recount included) writes only test rows';
END $$;

-- Test reset clears test handovers and leaves real ones.
DO $$ DECLARE v_real_before INT; BEGIN
  SELECT COUNT(*) INTO v_real_before FROM public.cm_handover_tokens WHERE NOT is_test;
  PERFORM public.cm_test_reset();
  IF EXISTS (SELECT 1 FROM public.cm_handover_tokens WHERE is_test) THEN RAISE EXCEPTION 'FAILED: reset left test handovers'; END IF;
  IF (SELECT COUNT(*) FROM public.cm_handover_tokens WHERE NOT is_test) <> v_real_before THEN RAISE EXCEPTION 'FAILED: reset touched real handovers'; END IF;
  RAISE NOTICE 'ok 6c: test reset clears test handovers and keeps the real ones';
END $$;

DO $$ BEGIN RAISE NOTICE 'CM HANDOVER QR SCENARIO PASSED'; END $$;
ROLLBACK;
