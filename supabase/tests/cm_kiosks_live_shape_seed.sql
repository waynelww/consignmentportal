-- Live-shaped Central Market data for the kiosk migration test (20261231_cm_kiosks.sql).
-- SCRATCH database only (scripts/db/scratch-base.sh), BEFORE the kiosk migration: it uses the
-- pre-kiosk function signatures. Every name is invented ("Test PT …", "Test Series …").
--
-- Shape of live CM on 30 Dec 2026: 199 on-list SKUs (+ 27 inactive Special Patches, + 1 WWJ off-list),
-- 742 pairs on DISPLAY, go-live baseline 2026-12-29 00:54 UTC, a closed shift yesterday, ONE open
-- shift today with sales (cash/card/qr, a discount, a void), a refill, a write-off, an exchange,
-- a restock count, a parked item, a flag, a handover token, an approved pay week and a draft one,
-- a roster, and a test-mode shift on the sandbox.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('xcms.cm_internal', 'off', true);

INSERT INTO auth.users (id, email) VALUES ('00000000-0000-4000-8000-00000000b001', 'kiosk-mig-admin@example.test')
ON CONFLICT DO NOTHING;
INSERT INTO public.profiles (id, full_name, role) VALUES ('00000000-0000-4000-8000-00000000b001', 'Test Admin (kiosk migration)', 'super_admin')
ON CONFLICT DO NOTHING;

INSERT INTO public.stock_locations (id, name, type) VALUES
  ('204fd1da-b517-4651-81ba-58785b373053', 'Central Market (Kiosk)', 'retail')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.cm_settings (id, location_id, default_float, default_par)
VALUES (1, '204fd1da-b517-4651-81ba-58785b373053', 200, 6)
ON CONFLICT (id) DO UPDATE SET location_id = EXCLUDED.location_id;

-- 199 on-list SKUs, 27 inactive Special Patches, 1 off-list (WWJ).
INSERT INTO public.products (id, sku, name, category, color, selling_price, cost_price, is_active)
SELECT ('55555555-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'KM' || n,
       'Test Series - Colour ' || n || ' (Ankle)', 'ankle', 'Black', 12 + (n % 4), 4, true
FROM generate_series(1, 199) n;
INSERT INTO public.products (id, sku, name, category, color, selling_price, cost_price, is_active)
SELECT ('55555555-0000-4000-8001-' || lpad(n::text, 12, '0'))::uuid, 'SP' || n,
       'Special Patches Series - Patch ' || n, 'ankle', 'Black', 4, 1, false
FROM generate_series(1, 27) n;
INSERT INTO public.products (id, sku, name, category, color, selling_price, cost_price, is_active)
VALUES ('55555555-0000-4000-8002-000000000001', 'WWJ1', 'We Want Jam - Test Collab', 'ankle', 'Black', 15, 5, true);

-- Stock arrives at the CM location: the sync trigger creates the zone rows (and sandbox rows) in BACK.
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT '204fd1da-b517-4651-81ba-58785b373053', id, 8 FROM public.products WHERE sku LIKE 'KM%';
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT '204fd1da-b517-4651-81ba-58785b373053', id, 2 FROM public.products WHERE sku IN ('SP1', 'SP2', 'WWJ1');

-- Go-live opening count: 742 pairs on DISPLAY (3 each + 1 more on the first 145), the rest in BACK.
SELECT set_config('xcms.cm_internal', 'on', true);
UPDATE public.cm_stock_zones z SET
  display_qty = 3 + CASE WHEN substr(p.sku, 3)::int <= 145 THEN 1 ELSE 0 END,
  back_qty = 8 - (3 + CASE WHEN substr(p.sku, 3)::int <= 145 THEN 1 ELSE 0 END)
FROM public.products p WHERE p.id = z.product_id AND p.sku LIKE 'KM%';
UPDATE public.cm_test_stock_zones t SET display_qty = z.display_qty, back_qty = z.back_qty
FROM public.cm_stock_zones z WHERE z.product_id = t.product_id;
SELECT set_config('xcms.cm_internal', 'off', true);

INSERT INTO public.cm_staff (id, name, active, is_test) VALUES
  ('66666666-0000-4000-8000-000000000001', 'Test PT Kiosk One', true, false),
  ('66666666-0000-4000-8000-000000000002', 'Test PT Kiosk Two', true, false),
  ('66666666-0000-4000-8000-000000000003', 'Test PT Kiosk Three', true, false),
  ('66666666-0000-4000-8000-000000000009', 'Test PT Kiosk Sandbox', true, true);

UPDATE public.cm_settings SET baseline_at = '2026-12-29 00:54:00+00',
  baseline_by_staff = '66666666-0000-4000-8000-000000000001', updated_at = '2026-12-29 00:54:00+00'
WHERE id = 1;

-- Yesterday: one closed shift (inserted as history).
INSERT INTO public.cm_shifts (id, client_id, staff_id, business_day, first_of_day, opening_float, status, started_at, ended_at, is_test)
VALUES ('77777777-0000-4000-8000-000000000001', gen_random_uuid(), '66666666-0000-4000-8000-000000000002',
        (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1, true, 200, 'closed',
        now() - interval '1 day 10 hours', now() - interval '1 day', false);
INSERT INTO public.cm_shift_staff (shift_id, staff_id, role) VALUES
  ('77777777-0000-4000-8000-000000000001', '66666666-0000-4000-8000-000000000002', 'owner');

COMMIT;

-- Today: the open shift and its activity, through the (pre-kiosk) functions.
\set ON_ERROR_STOP on
DO $$
DECLARE
  v_shift UUID;
  v_res JSONB;
  v_sale UUID;
  p1 UUID := '55555555-0000-4000-8000-000000000001';
  p2 UUID := '55555555-0000-4000-8000-000000000002';
  p3 UUID := '55555555-0000-4000-8000-000000000003';
  pt UUID := '66666666-0000-4000-8000-000000000001';
  pt2 UUID := '66666666-0000-4000-8000-000000000003';
  i INT;
BEGIN
  v_res := public.cm_open_shift(gen_random_uuid(), pt, 200);
  v_shift := (v_res->>'shift_id')::uuid;
  INSERT INTO public.cm_shift_staff (shift_id, staff_id, role) VALUES (v_shift, pt2, 'helper');

  FOR i IN 1..6 LOOP
    v_res := public.cm_record_sale(gen_random_uuid(), v_shift, pt,
      (ARRAY['cash','card','qr'])[1 + i % 3], 24, CASE WHEN i = 2 THEN 'Test 10%' ELSE NULL END,
      CASE WHEN i = 2 THEN 2.4 ELSE 0 END, CASE WHEN i = 2 THEN 21.6 ELSE 24 END,
      CASE WHEN i % 3 = 0 THEN 50 ELSE NULL END, CASE WHEN i % 3 = 0 THEN 26 ELSE NULL END,
      jsonb_build_array(jsonb_build_object('product_id', (ARRAY[p1,p2,p3])[1 + i % 3], 'sku', 'KM' || (1 + i % 3),
        'name', 'Test Series', 'kind', 'stock', 'qty', 2, 'stock_qty', 2, 'unit_price', 12, 'is_pair', true)),
      false);
    IF i = 4 THEN v_sale := (v_res->>'sale_id')::uuid; END IF;
  END LOOP;
  PERFORM public.cm_void_sale(gen_random_uuid(), v_sale, v_shift, pt, 'Test void');
  PERFORM public.cm_refill(gen_random_uuid(), v_shift, pt, jsonb_build_array(jsonb_build_object('product_id', p1, 'qty', 2)));
  PERFORM public.cm_record_writeoff(gen_random_uuid(), v_shift, pt, p2, 1, 'display', 'damaged', 'Test', 'test/writeoff.jpg', false);
  PERFORM public.cm_record_exchange(gen_random_uuid(), v_shift, pt, 'Test Customer', NULL, 'Test exchange', 'test/exchange.jpg',
    jsonb_build_array(jsonb_build_object('product_id', p3, 'qty', 1)),
    jsonb_build_array(jsonb_build_object('product_id', p1, 'qty', 1)), false);
  PERFORM public.cm_receive_incoming(gen_random_uuid(), v_shift, pt, 'office', NULL, 'Test restock', 'test/restock.jpg',
    jsonb_build_array(jsonb_build_object('product_id', p2, 'qty', 5)));
  PERFORM public.cm_park_item(gen_random_uuid(), 'sale', '{"test":true}'::jsonb, 'Test parked sale', '66666666-0000-4000-8000-000000000002',
    '77777777-0000-4000-8000-000000000001', 'NO_OPEN_SHIFT', 'Test', 'Test phone', now() - interval '1 hour');
  INSERT INTO public.cm_handover_tokens (token_hash, short_code, shift_id, outgoing_staff_id, outgoing_payload,
    ttl_minutes, expires_at)
  VALUES (md5(random()::text), 'TESTAB', v_shift, pt, '{}'::jsonb, 10, now() + interval '10 minutes');
  UPDATE public.cm_handover_tokens SET cancelled_at = now() WHERE shift_id = v_shift;
  PERFORM public.cm_admin_adjust('00000000-0000-4000-8000-00000000b001', p3, 'back', 1, 'Test adjust');

  -- Test mode on the sandbox.
  v_res := public.cm_open_shift(gen_random_uuid(), '66666666-0000-4000-8000-000000000009', 200);
  PERFORM public.cm_record_sale(gen_random_uuid(), (v_res->>'shift_id')::uuid, '66666666-0000-4000-8000-000000000009',
    'cash', 12, NULL, 0, 12, 20, 8,
    jsonb_build_array(jsonb_build_object('product_id', p1, 'sku', 'KM1', 'name', 'Test', 'kind', 'stock',
      'qty', 1, 'stock_qty', 1, 'unit_price', 12, 'is_pair', true)), false);
END $$;

-- PT pay: roster, an approved week (locked by the guards) and a draft week.
DO $$
DECLARE
  w public.cm_pay_weeks;
  a UUID := '00000000-0000-4000-8000-00000000b001';
BEGIN
  INSERT INTO public.cm_pt_roster (business_day, shift, staff_id) VALUES
    ('2026-12-24', 'morning', '66666666-0000-4000-8000-000000000001'),
    ('2026-12-24', 'evening', '66666666-0000-4000-8000-000000000002'),
    ('2026-12-31', 'morning', '66666666-0000-4000-8000-000000000003');
  w := public.cm_pay_save_week('2026-12-17', jsonb_build_array(
    jsonb_build_object('business_day', '2026-12-17', 'shift', 'morning', 'staff_id', '66666666-0000-4000-8000-000000000001',
      'staff_name', 'Test PT Kiosk One', 'hours', 6, 'sales', 450, 'base_pay', 60, 'commission', 20, 'commission_tier', 20, 'pay', 80)),
    '{"total_pay": 80, "total_sales": 450}'::jsonb, '[]'::jsonb, 'Test', now(), a, 'calculated');
  PERFORM public.cm_pay_approve(w.id, a, w.calculated_at, '[]'::jsonb);
  PERFORM public.cm_pay_save_week('2026-12-24', jsonb_build_array(
    jsonb_build_object('business_day', '2026-12-29', 'shift', 'evening', 'staff_id', '66666666-0000-4000-8000-000000000002',
      'staff_name', 'Test PT Kiosk Two', 'hours', 6, 'sales', 650, 'base_pay', 60, 'commission', 50, 'commission_tier', 50, 'pay', 110)),
    '{"total_pay": 110, "total_sales": 650}'::jsonb, '[]'::jsonb, 'Test', now(), a, 'cron_draft');
END $$;

-- Bring DISPLAY back to 742 pairs after today's activity (BACK -> DISPLAY on a few SKUs;
-- the location total is unchanged).
DO $$
DECLARE v_gap INT;
BEGIN
  PERFORM set_config('xcms.cm_internal', 'on', true);
  SELECT 742 - SUM(display_qty) INTO v_gap FROM public.cm_stock_zones WHERE active;
  UPDATE public.cm_stock_zones z SET display_qty = display_qty + 1, back_qty = back_qty - 1
  WHERE z.product_id IN (SELECT product_id FROM public.cm_stock_zones
                         WHERE active AND back_qty > 0 ORDER BY product_id DESC LIMIT GREATEST(v_gap, 0));
  IF (SELECT SUM(display_qty) FROM public.cm_stock_zones WHERE active) <> 742 THEN
    RAISE EXCEPTION 'seed: display is not 742';
  END IF;
END $$;
