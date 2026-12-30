-- Phone-layout test data for a LOCAL Supabase only (never the live project).
-- Every name is invented; events, stores and PTs are flagged test where a flag exists.
BEGIN;
INSERT INTO public.stock_locations (id, name, type) VALUES
  ('204fd1da-b517-4651-81ba-58785b373053', 'Central Market (test)', 'retail'),
  ('11111111-0000-4000-8000-000000000001', 'Office (test)', 'office'),
  ('11111111-0000-4000-8000-000000000002', 'Event: Test Pop-up Atrium', 'event'),
  ('11111111-0000-4000-8000-000000000003', 'Event: Test Bazaar Closed', 'event')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.cm_settings (id, location_id) VALUES (1, '204fd1da-b517-4651-81ba-58785b373053') ON CONFLICT (id) DO NOTHING;

INSERT INTO public.products (id, sku, name, category, color, selling_price, cost_price, is_core_sku, barcode)
SELECT ('22222222-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       (ARRAY['A','H','C','V','K'])[1 + n % 5] || (20 + n),
       'Test Series - ' || (ARRAY['Ankle','Half','Crew','No Show','Kids'])[1 + n % 5] || ' - Colour ' || n,
       (ARRAY['ankle','half','crew','no_show','kids'])[1 + n % 5],
       (ARRAY['Black','White','Grey','Navy','Mustard','Olive'])[1 + n % 6],
       12 + (n % 4), 4, true, '95500000000' || lpad(n::text, 2, '0')
FROM generate_series(1, 24) n ON CONFLICT DO NOTHING;

INSERT INTO public.events (id, name, location, start_date, end_date, status, notes, stock_location_id, event_size, category, is_test)
VALUES
 ('33333333-0000-4000-8000-000000000001', 'Test Pop-up Atrium with a fairly long event name', 'Test Mall, Level 1 Atrium', current_date - 1, current_date + 3, 'active', 'Test notes', '11111111-0000-4000-8000-000000000002', 'medium', 'mall', true),
 ('33333333-0000-4000-8000-000000000002', 'Test Bazaar Closed', 'Test Hall', current_date - 30, current_date - 27, 'closed', null, '11111111-0000-4000-8000-000000000003', 'small', 'bazaar', true)
ON CONFLICT DO NOTHING;
UPDATE public.stock_locations SET event_id = '33333333-0000-4000-8000-000000000001' WHERE id = '11111111-0000-4000-8000-000000000002';
UPDATE public.stock_locations SET event_id = '33333333-0000-4000-8000-000000000002' WHERE id = '11111111-0000-4000-8000-000000000003';

INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT '11111111-0000-4000-8000-000000000002', id, 20 + (row_number() over ()) FROM public.products ON CONFLICT DO NOTHING;
INSERT INTO public.location_stock (location_id, product_id, quantity)
SELECT '204fd1da-b517-4651-81ba-58785b373053', id, 10 FROM public.products ON CONFLICT DO NOTHING;
-- Sunway Pyramid (kiosk 2) starts with Central Market's list at 0/0, as the kiosk migration does
-- on live; the sandbox is a copy of it.
INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
SELECT k.id, z.product_id, 0, 0, k.default_par, true
FROM public.cm_stock_zones z
JOIN public.cm_kiosks c ON c.id = z.kiosk_id AND c.code = 'cm'
CROSS JOIN public.cm_kiosks k WHERE k.code = 'sunway' AND z.active
ON CONFLICT DO NOTHING;
INSERT INTO public.cm_test_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
SELECT kiosk_id, product_id, display_qty, back_qty, par_display, active
FROM public.cm_stock_zones WHERE kiosk_id = (SELECT id FROM public.cm_kiosks WHERE code = 'sunway')
ON CONFLICT DO NOTHING;

INSERT INTO public.pos_staff (id, name, phone) VALUES
 ('44444444-0000-4000-8000-000000000001', 'Test PT Aina', '60100000001'),
 ('44444444-0000-4000-8000-000000000002', 'Test PT Badrul', '60100000002')
ON CONFLICT DO NOTHING;
INSERT INTO public.event_staff (event_id, staff_id) VALUES
 ('33333333-0000-4000-8000-000000000001', '44444444-0000-4000-8000-000000000001'),
 ('33333333-0000-4000-8000-000000000001', '44444444-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO public.layout_parts (id, name, size_variant, kind, qty_owned, notes) VALUES
 ('55555555-0000-4000-8000-000000000001', 'Test pegboard panel', 'regular', 'equipment', 12, 'Test part'),
 ('55555555-0000-4000-8000-000000000002', 'Test stand leg', 'none', 'equipment', 24, null),
 ('55555555-0000-4000-8000-000000000003', 'Test cable ties', 'none', 'consumable', 200, null)
ON CONFLICT DO NOTHING;
INSERT INTO public.layout_fixtures (id, name, width, depth, unit, quantity_owned, display_capacity, color, style, height) VALUES
 ('66666666-0000-4000-8000-000000000001', 'Test pegboard rack', 1.2, 0.4, 'm', 4, 120, '#FFD700', 'pegboard', 1.8),
 ('66666666-0000-4000-8000-000000000002', 'Test counter table', 1.5, 0.6, 'm', 2, 0, '#333333', 'counter', 0.9),
 ('66666666-0000-4000-8000-000000000003', 'Test stock box', 0.5, 0.4, 'm', 6, 60, '#AAAAAA', 'box', 0.4)
ON CONFLICT DO NOTHING;
INSERT INTO public.layout_fixture_parts (fixture_id, part_id, qty, role) VALUES
 ('66666666-0000-4000-8000-000000000001', '55555555-0000-4000-8000-000000000001', 2, 'pegboard'),
 ('66666666-0000-4000-8000-000000000001', '55555555-0000-4000-8000-000000000002', 2, 'stand')
ON CONFLICT DO NOTHING;

INSERT INTO public.event_history (id, event_id, name, start_date, end_date, days, category, sales, rental, pt_cost, pt_days, delivery, ankle, half, crew, source)
VALUES
 ('77777777-0000-4000-8000-000000000001', null, 'Test History Mall Weekend', current_date - 90, current_date - 88, 3, 'mall', 8450, 1200, 720, 6, 280, 120, 80, 140, 'sheet'),
 ('77777777-0000-4000-8000-000000000002', null, 'Test History Festival', current_date - 60, current_date - 57, 4, 'festival', 12300, 2500, 960, 8, 280, 200, 150, 180, 'sheet')
ON CONFLICT DO NOTHING;
INSERT INTO public.event_history_items (history_id, sku, qty, net_sales)
SELECT '77777777-0000-4000-8000-000000000001', sku, 10, 130 FROM public.products LIMIT 8;

INSERT INTO public.stores (id, store_code, store_name, pic_name, pic_phone, address, city, state, postcode, store_type, qr_code_ref, is_test)
VALUES
 ('88888888-0000-4000-8000-000000000001', 'TST-001', 'Test Barbershop One', 'Test Owner A', '60100000011', '1 Test Street', 'Test City', 'Selangor', '40000', 'barbershop', 'qr-test-001', true),
 ('88888888-0000-4000-8000-000000000002', 'TST-002', 'Test Shoe Store Two with long name', 'Test Owner B', '60100000012', '2 Test Street', 'Test City', 'Johor', '80000', 'shoe_store', 'qr-test-002', true)
ON CONFLICT DO NOTHING;
COMMIT;
