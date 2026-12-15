-- Scenario for test events (migration 20261219_events_is_test.sql). Run on a SCRATCH
-- Postgres only, never on XCMS. Stub tables below stand in for the real ones (only the
-- columns the function reads). It runs in one transaction and rolls back.
-- Prints EVENT TEST RESET SCENARIO PASSED on success.
BEGIN;

CREATE TABLE events (id uuid PRIMARY KEY, name text, is_test boolean NOT NULL DEFAULT false, stock_location_id uuid);
CREATE TABLE location_stock (location_id uuid, product_id uuid, quantity int, PRIMARY KEY (location_id, product_id));
CREATE TABLE stock_transfers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_location_id uuid, to_location_id uuid, product_id uuid, quantity int);
CREATE TABLE pos_sales (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL);
CREATE TABLE pos_sale_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE);
CREATE TABLE pos_sale_audit (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE);
CREATE TABLE pos_event_signins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL);
CREATE TABLE pos_writeoffs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL);
CREATE TABLE event_pack_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL);
CREATE TABLE event_pack_loss_confirms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL);

\i supabase/migrations/20261219_events_is_test.sql

DO $$
DECLARE
  real_ev uuid := '00000000-0000-0000-0000-00000000000a';
  test_ev uuid := '00000000-0000-0000-0000-00000000000b';
  other_test uuid := '00000000-0000-0000-0000-00000000000c';
  office_loc uuid := '00000000-0000-0000-0000-0000000000f0';
  real_loc uuid := '00000000-0000-0000-0000-0000000000a0';
  test_loc uuid := '00000000-0000-0000-0000-0000000000b0';
  other_loc uuid := '00000000-0000-0000-0000-0000000000c0';
  prod uuid := '00000000-0000-0000-0000-0000000000d0';
  sale_test uuid := gen_random_uuid();
  sale_real uuid := gen_random_uuid();
  sale_other uuid := gen_random_uuid();
  res jsonb;
  refused boolean := false;
BEGIN
  INSERT INTO events (id, name, is_test, stock_location_id) VALUES
    (real_ev, 'Real', false, real_loc),
    (test_ev, 'Practice', true, test_loc),
    (other_test, 'Practice 2', true, other_loc);
  INSERT INTO location_stock VALUES (office_loc, prod, 100), (real_loc, prod, 7), (test_loc, prod, 4), (other_loc, prod, 9);
  INSERT INTO pos_sales (id, event_id) VALUES (sale_test, test_ev), (sale_real, real_ev), (sale_other, other_test);
  INSERT INTO pos_sale_items (sale_id) VALUES (sale_test), (sale_real), (sale_other);
  INSERT INTO pos_sale_audit (sale_id) VALUES (sale_test), (sale_real), (sale_other);
  INSERT INTO pos_event_signins (event_id) VALUES (test_ev), (real_ev), (other_test);
  INSERT INTO stock_transfers (from_location_id, to_location_id, product_id, quantity) VALUES
    (NULL, test_loc, prod, 4), (NULL, real_loc, prod, 7), (NULL, other_loc, prod, 9);

  -- 1. A real event is refused, and nothing is deleted.
  BEGIN
    PERFORM event_reset_test_data(real_ev);
  EXCEPTION WHEN others THEN
    refused := SQLERRM = 'event_not_test';
  END;
  ASSERT refused, 'reset must refuse a real event';
  ASSERT (SELECT count(*) FROM pos_sales WHERE event_id = real_ev) = 1, 'real event sales must survive a refused reset';

  -- 2. Reset the test event: its own rows go, nothing else does.
  res := event_reset_test_data(test_ev);
  ASSERT (res->>'sales')::int = 1, 'one test sale removed';
  ASSERT NOT EXISTS (SELECT 1 FROM pos_sales WHERE event_id = test_ev), 'test sales gone';
  ASSERT NOT EXISTS (SELECT 1 FROM pos_event_signins WHERE event_id = test_ev), 'test sign-ins gone';
  ASSERT NOT EXISTS (SELECT 1 FROM location_stock WHERE location_id = test_loc), 'test location stock gone';
  ASSERT NOT EXISTS (SELECT 1 FROM stock_transfers WHERE to_location_id = test_loc OR from_location_id = test_loc), 'test location ledger gone';

  -- 3. The other test event, the real event and Office are untouched.
  ASSERT (SELECT count(*) FROM pos_sales WHERE event_id = other_test) = 1, 'other test event sales untouched';
  ASSERT (SELECT quantity FROM location_stock WHERE location_id = other_loc) = 9, 'other test event stock untouched';
  ASSERT (SELECT count(*) FROM pos_sales WHERE event_id = real_ev) = 1, 'real event sales untouched';
  ASSERT (SELECT quantity FROM location_stock WHERE location_id = real_loc) = 7, 'real location stock untouched';
  ASSERT (SELECT quantity FROM location_stock WHERE location_id = office_loc) = 100, 'Office stock untouched';

  RAISE NOTICE 'EVENT TEST RESET SCENARIO PASSED';
END $$;

ROLLBACK;
