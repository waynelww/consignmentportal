-- ═══════════════════════════════════════════════════════════════════════════
-- Kiosks: Central Market (live since 29 Dec 2026) + Sunway Pyramid (pushcart, 1 Jan 2027).
-- ONE code path for every kiosk. Apply AFTER 20261229_cm_opening_till.sql.
--
-- TIMING: apply only after Central Market closes (after 10pm MYT) and BEFORE the deploy.
-- The till functions change signature (they now take p_kiosk), so the code deployed before
-- this migration cannot record till actions once it is applied, and the new code cannot
-- run before it. CM is closed in between, so nothing is lost: queued offline items stay on
-- the phones and sync after the deploy (an item with no kiosk is Central Market).
--
-- What this adds
--   * cm_kiosks: one row per kiosk. Its own stock location, default float and par, go-live
--     opening count (baseline_at + who), test baseline, till start date for PT pay.
--       cm     = Central Market, seeded from cm_settings exactly as it is (location, float, par,
--                baseline_at and who) — nothing about CM changes.
--       sunway = Sunway Pyramid, a new stock location "Sunway Pyramid (Pushcart)", float 200,
--                CM's default par, baseline_at NULL (opening count still to do), till 2027-01-01.
--   * kiosk_id NOT NULL on every per-kiosk table (header rows; child rows such as sale items,
--     exchange items, incoming items, shift staff/counts/start checks and handover checks go
--     with their parent). Backfilled to cm. Keys per product / per day include kiosk_id.
--   * Sunway's on-list SKUs: a copy of CM's ACTIVE zone rows, all at 0 stock, CM's default par.
--     Sunway's sandbox (test) zones: a copy of Sunway's live zones.
--
-- cm_settings: left in place, untouched. Its location / float / par / baseline columns are no
-- longer read (they moved to cm_kiosks). The two flag thresholds (writeoff_flag_threshold,
-- exchange_flag_threshold) stay global and are still read from cm_settings.
--
-- Shared by every kiosk (no kiosk_id): cm_staff + cm_staff_pins (one PIN works at either kiosk),
-- cm_discounts, cm_pay_weeks + cm_pay_week_events (one pay week, one payout per PT).
--
-- Functions: every function that read cm_settings WHERE id = 1 or worked on zones / shifts /
-- sales now takes p_kiosk UUID (or reads the kiosk from its shift / row) and raises
-- CM:KIOSK_MISMATCH when a shift, sale, token or record belongs to another kiosk.
-- Old signatures are DROPPED (no overloads). All rules kept: row locks (now per kiosk),
-- idempotent client_id, BACK/DISPLAY rules, runs-once opening count, test isolation.
-- New: a PT cannot be on an open shift at two kiosks at once (CM:OPEN_AT_OTHER_KIOSK:<name>).
--
-- Grants: cm_kiosks RLS on, no policies, service_role only. Every function SET search_path =
-- public, EXECUTE revoked from PUBLIC/anon/authenticated, granted to service_role.
-- Never touched: Office (HQ) stock, event tables, Shopify.
-- ═══════════════════════════════════════════════════════════════════════════

-- 1 ── cm_kiosks ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_kiosks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  location_id UUID NOT NULL UNIQUE REFERENCES public.stock_locations(id),
  default_float NUMERIC(10,2) NOT NULL DEFAULT 200 CHECK (default_float >= 0),
  default_par INT NOT NULL DEFAULT 6 CHECK (default_par >= 0),
  baseline_at TIMESTAMPTZ,
  baseline_by_staff UUID REFERENCES public.cm_staff(id),
  baseline_by_user UUID REFERENCES public.profiles(id),
  test_baseline_at TIMESTAMPTZ,
  test_baseline_by_staff UUID REFERENCES public.cm_staff(id),
  till_start DATE NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  sort INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.cm_kiosks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_kiosks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cm_kiosks TO service_role;

-- 2 ── Seed the two kiosks ───────────────────────────────────────────────────
DO $$
DECLARE
  s RECORD;
  v_sunway_loc UUID;
BEGIN
  SELECT * INTO s FROM public.cm_settings WHERE id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'cm_settings row 1 missing'; END IF;

  -- Central Market: exactly as cm_settings has it today.
  INSERT INTO public.cm_kiosks (code, name, location_id, default_float, default_par,
                                baseline_at, baseline_by_staff, baseline_by_user,
                                test_baseline_at, test_baseline_by_staff, till_start, sort)
  VALUES ('cm', 'Central Market', s.location_id, s.default_float, s.default_par,
          s.baseline_at, s.baseline_by_staff, s.baseline_by_user,
          s.test_baseline_at, s.test_baseline_by_staff, DATE '2026-12-29', 10)
  ON CONFLICT (code) DO NOTHING;

  -- Sunway Pyramid: its own new stock location.
  SELECT id INTO v_sunway_loc FROM public.stock_locations WHERE name = 'Sunway Pyramid (Pushcart)';
  IF v_sunway_loc IS NULL THEN
    INSERT INTO public.stock_locations (name, type, is_active)
    VALUES ('Sunway Pyramid (Pushcart)', 'retail', true)
    RETURNING id INTO v_sunway_loc;
  END IF;
  INSERT INTO public.cm_kiosks (code, name, location_id, default_float, default_par, till_start, sort)
  VALUES ('sunway', 'Sunway Pyramid', v_sunway_loc, 200, s.default_par, DATE '2027-01-01', 20)
  ON CONFLICT (code) DO NOTHING;
END $$;

-- 3 ── kiosk_id on every per-kiosk table (backfilled to cm, then NOT NULL) ────
-- ADD COLUMN ... DEFAULT <constant> fills every existing row without firing row triggers
-- (the approved-pay-week guard on cm_pay_lines would refuse an UPDATE) and without
-- rewriting the table. The default is dropped straight after: new rows must name their kiosk.
DO $$
DECLARE
  v_cm UUID := (SELECT id FROM public.cm_kiosks WHERE code = 'cm');
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'cm_shifts', 'cm_sales', 'cm_refills', 'cm_writeoffs', 'cm_exchanges', 'cm_incoming',
    'cm_adjustments', 'cm_flags', 'cm_handover_tokens', 'cm_parked_items',
    'cm_stock_zones', 'cm_test_stock_zones', 'cm_opening_draft_lines', 'cm_test_opening_draft_lines',
    'cm_pt_roster', 'cm_pay_lines'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = t AND column_name = 'kiosk_id') THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN kiosk_id UUID NOT NULL DEFAULT %L', t, v_cm);
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN kiosk_id DROP DEFAULT', t);
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (kiosk_id) REFERENCES public.cm_kiosks(id)',
                     t, t || '_kiosk_id_fkey');
    END IF;
  END LOOP;
END $$;

-- 4 ── Keys and indexes per kiosk ────────────────────────────────────────────
-- Zones and opening drafts: one row per kiosk per product.
ALTER TABLE public.cm_stock_zones DROP CONSTRAINT cm_stock_zones_pkey;
ALTER TABLE public.cm_stock_zones ADD CONSTRAINT cm_stock_zones_pkey PRIMARY KEY (kiosk_id, product_id);
ALTER TABLE public.cm_test_stock_zones DROP CONSTRAINT cm_test_stock_zones_pkey;
ALTER TABLE public.cm_test_stock_zones ADD CONSTRAINT cm_test_stock_zones_pkey PRIMARY KEY (kiosk_id, product_id);
ALTER TABLE public.cm_opening_draft_lines DROP CONSTRAINT cm_opening_draft_lines_pkey;
ALTER TABLE public.cm_opening_draft_lines ADD CONSTRAINT cm_opening_draft_lines_pkey PRIMARY KEY (kiosk_id, product_id);
ALTER TABLE public.cm_test_opening_draft_lines DROP CONSTRAINT cm_test_opening_draft_lines_pkey;
ALTER TABLE public.cm_test_opening_draft_lines ADD CONSTRAINT cm_test_opening_draft_lines_pkey PRIMARY KEY (kiosk_id, product_id);

-- One open shift per kiosk per mode.
DROP INDEX IF EXISTS public.cm_one_open_shift;
CREATE UNIQUE INDEX cm_one_open_shift ON public.cm_shifts (kiosk_id, is_test) WHERE status = 'open';
DROP INDEX IF EXISTS public.idx_cm_shifts_day;
CREATE INDEX idx_cm_shifts_day ON public.cm_shifts (kiosk_id, business_day, started_at);

-- Sale numbers run per kiosk per day per mode.
ALTER TABLE public.cm_sales DROP CONSTRAINT cm_sales_business_day_is_test_sale_no_key;
ALTER TABLE public.cm_sales ADD CONSTRAINT cm_sales_kiosk_day_test_sale_no_key UNIQUE (kiosk_id, business_day, is_test, sale_no);
CREATE INDEX IF NOT EXISTS idx_cm_sales_kiosk_day ON public.cm_sales (kiosk_id, is_test, business_day, created_at);

DROP INDEX IF EXISTS public.idx_cm_writeoffs_day;
CREATE INDEX idx_cm_writeoffs_day ON public.cm_writeoffs (kiosk_id, is_test, business_day, created_at);
DROP INDEX IF EXISTS public.idx_cm_exchanges_day;
CREATE INDEX idx_cm_exchanges_day ON public.cm_exchanges (kiosk_id, is_test, business_day, created_at);
DROP INDEX IF EXISTS public.idx_cm_incoming_day;
CREATE INDEX idx_cm_incoming_day ON public.cm_incoming (kiosk_id, mode, business_day, created_at);
DROP INDEX IF EXISTS public.idx_cm_parked_status;
CREATE INDEX idx_cm_parked_status ON public.cm_parked_items (kiosk_id, is_test, status, parked_at DESC);
DROP INDEX IF EXISTS public.idx_cm_refills_product;
CREATE INDEX idx_cm_refills_product ON public.cm_refills (kiosk_id, product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cm_adjustments_kiosk ON public.cm_adjustments (kiosk_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cm_flags_kiosk ON public.cm_flags (kiosk_id, is_test, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cm_handover_tokens_kiosk ON public.cm_handover_tokens (kiosk_id, created_at DESC);

-- Roster: one PT per kiosk per day per shift. Pay lines: one per kiosk per day per shift
-- (a pay week stays one row for both kiosks: one payout per PT per week).
ALTER TABLE public.cm_pt_roster DROP CONSTRAINT cm_pt_roster_day_shift;
ALTER TABLE public.cm_pt_roster ADD CONSTRAINT cm_pt_roster_day_shift UNIQUE (kiosk_id, business_day, shift);
ALTER TABLE public.cm_pay_lines DROP CONSTRAINT cm_pay_lines_slot;
ALTER TABLE public.cm_pay_lines ADD CONSTRAINT cm_pay_lines_slot UNIQUE (pay_week_id, kiosk_id, business_day, shift);

-- 5 ── Sunway's on-list SKUs and sandbox ─────────────────────────────────────
INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active, updated_at)
SELECT k.id, z.product_id, 0, 0, k.default_par, true, now()
FROM public.cm_stock_zones z
CROSS JOIN public.cm_kiosks k
WHERE k.code = 'sunway'
  AND z.kiosk_id = (SELECT id FROM public.cm_kiosks WHERE code = 'cm')
  AND z.active
ON CONFLICT (kiosk_id, product_id) DO NOTHING;

INSERT INTO public.cm_test_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active, updated_at)
SELECT z.kiosk_id, z.product_id, z.display_qty, z.back_qty, z.par_display, z.active, now()
FROM public.cm_stock_zones z
WHERE z.kiosk_id = (SELECT id FROM public.cm_kiosks WHERE code = 'sunway')
ON CONFLICT (kiosk_id, product_id) DO NOTHING;

-- 6 ── Functions ─────────────────────────────────────────────────────────────
-- Old signatures go first, so no call can land on an old overload.
DROP FUNCTION IF EXISTS public.cm_admin_adjust(UUID, UUID, TEXT, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.cm_confirm_opening(UUID, JSONB);
DROP FUNCTION IF EXISTS public.cm_confirm_opening_apply(UUID, UUID, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.cm_confirm_opening_by_staff(UUID, JSONB);
DROP FUNCTION IF EXISTS public.cm_handover_cash(UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN, JSONB);
DROP FUNCTION IF EXISTS public.cm_handover(UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.cm_handover_cancel(UUID, UUID);
DROP FUNCTION IF EXISTS public.cm_handover_complete(UUID, INTEGER, UUID);
DROP FUNCTION IF EXISTS public.cm_handover_join(UUID, UUID, UUID[]);
DROP FUNCTION IF EXISTS public.cm_handover_mismatch(UUID, INTEGER, UUID[], BOOLEAN);
DROP FUNCTION IF EXISTS public.cm_handover_start(TEXT, TEXT, UUID, UUID, JSONB, INTEGER);
DROP FUNCTION IF EXISTS public.cm_handover_submit(UUID, INTEGER, TEXT, UUID, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.cm_leave_shift(UUID);
DROP FUNCTION IF EXISTS public.cm_open_shift(UUID, UUID, NUMERIC);
DROP FUNCTION IF EXISTS public.cm_open_shift_of(UUID, UUID);
DROP FUNCTION IF EXISTS public.cm_opening_save_draft(UUID, JSONB);
DROP FUNCTION IF EXISTS public.cm_park_item(UUID, TEXT, JSONB, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.cm_receive_incoming(UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.cm_record_exchange(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.cm_record_sale(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.cm_record_writeoff(UUID, UUID, UUID, UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.cm_refill(UUID, UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS public.cm_resolve_parked(UUID, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.cm_return_to_zone(BOOLEAN, UUID, UUID, TEXT, INTEGER, UUID, TEXT);
DROP FUNCTION IF EXISTS public.cm_take_from_zone(BOOLEAN, UUID, UUID, TEXT, INTEGER, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.cm_test_confirm_opening(UUID, JSONB);
DROP FUNCTION IF EXISTS public.cm_void_exchange(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.cm_void_incoming(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.cm_void_sale(UUID, UUID, UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.cm_void_writeoff(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.crm_record_cm_sale(TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN);

-- 6.1 Helpers ------------------------------------------------------------------

-- The kiosk row, locked FOR UPDATE: the per-kiosk lock every till write takes (it replaces the
-- old single cm_settings lock, so two kiosks never wait on each other).
CREATE OR REPLACE FUNCTION public.cm_kiosk_lock(p_kiosk UUID)
RETURNS public.cm_kiosks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE k public.cm_kiosks;
BEGIN
  IF p_kiosk IS NULL THEN RAISE EXCEPTION 'CM:KIOSK_UNKNOWN:'; END IF;
  SELECT * INTO k FROM public.cm_kiosks WHERE id = p_kiosk FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:KIOSK_UNKNOWN:'; END IF;
  RETURN k;
END;
$$;

-- Refuses a record that belongs to another kiosk.
CREATE OR REPLACE FUNCTION public.cm_kiosk_check(p_kiosk UUID, p_row_kiosk UUID)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF p_kiosk IS NULL OR p_row_kiosk IS DISTINCT FROM p_kiosk THEN
    RAISE EXCEPTION 'CM:KIOSK_MISMATCH:';
  END IF;
END;
$$;

-- A PT may be on an open shift at one kiosk at a time. Locks the PT's staff row so two kiosks
-- taking the same PT at the same moment are serialised.
CREATE OR REPLACE FUNCTION public.cm_assert_not_elsewhere(p_kiosk UUID, p_staff UUID)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE v_name TEXT;
BEGIN
  PERFORM 1 FROM public.cm_staff WHERE id = p_staff FOR UPDATE;
  SELECT k.name INTO v_name
  FROM public.cm_shift_staff m
  JOIN public.cm_shifts s ON s.id = m.shift_id
  JOIN public.cm_kiosks k ON k.id = s.kiosk_id
  WHERE m.staff_id = p_staff AND m.left_at IS NULL AND s.status = 'open' AND s.kiosk_id <> p_kiosk
  LIMIT 1;
  IF v_name IS NOT NULL THEN RAISE EXCEPTION 'CM:OPEN_AT_OTHER_KIOSK:%', v_name; END IF;
END;
$$;

-- 6.2 Shift guards ---------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cm_open_shift_of(p_kiosk UUID, p_shift UUID, p_staff UUID)
RETURNS public.cm_shifts
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE v_shift public.cm_shifts;
BEGIN
  SELECT * INTO v_shift FROM public.cm_shifts WHERE id = p_shift FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:NO_OPEN_SHIFT:'; END IF;
  -- A shift of another kiosk is refused outright, never parked against this kiosk.
  PERFORM public.cm_kiosk_check(p_kiosk, v_shift.kiosk_id);
  IF v_shift.status <> 'open' THEN RAISE EXCEPTION 'CM:NO_OPEN_SHIFT:'; END IF;
  -- An admin applying a parked item (cm_resolve_parked only): the PT who made it may have
  -- left; the mode was matched by cm_resolve_parked against the parked item.
  IF COALESCE(current_setting('xcms.cm_parked_apply', true), '') = p_shift::text THEN
    RETURN v_shift;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_shift_staff WHERE shift_id = p_shift AND staff_id = p_staff AND left_at IS NULL) THEN
    RAISE EXCEPTION 'CM:NOT_ON_SHIFT:';
  END IF;
  IF (SELECT is_test FROM public.cm_staff WHERE id = p_staff) IS DISTINCT FROM v_shift.is_test THEN
    RAISE EXCEPTION 'CM:MODE_MISMATCH:';
  END IF;
  RETURN v_shift;
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_open_shift(p_kiosk UUID, p_client_id UUID, p_staff_id UUID, p_opening_float NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_existing RECORD;
  v_test BOOLEAN;
  v_today DATE := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_first BOOLEAN;
  v_id UUID;
BEGIN
  SELECT id, kiosk_id INTO v_existing FROM public.cm_shifts WHERE client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_existing.kiosk_id);
    RETURN jsonb_build_object('shift_id', v_existing.id, 'duplicate', true);
  END IF;

  SELECT is_test INTO v_test FROM public.cm_staff WHERE id = p_staff_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:INCOMING_UNKNOWN:'; END IF;

  v_k := public.cm_kiosk_lock(p_kiosk);
  IF NOT v_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  -- The PT's own shift at another kiosk first: it is the more useful message for them.
  PERFORM public.cm_assert_not_elsewhere(p_kiosk, p_staff_id);
  IF EXISTS (SELECT 1 FROM public.cm_shifts WHERE kiosk_id = p_kiosk AND status = 'open' AND is_test = v_test) THEN
    RAISE EXCEPTION 'CM:SHIFT_OPEN:';
  END IF;
  IF p_opening_float IS NULL OR p_opening_float < 0 THEN RAISE EXCEPTION 'CM:FLOAT_REQUIRED:'; END IF;

  v_first := NOT EXISTS (SELECT 1 FROM public.cm_shifts WHERE kiosk_id = p_kiosk AND business_day = v_today AND is_test = v_test);
  INSERT INTO public.cm_shifts (kiosk_id, client_id, staff_id, business_day, first_of_day, opening_float, is_test)
  VALUES (p_kiosk, p_client_id, p_staff_id, v_today, v_first, p_opening_float, v_test)
  RETURNING id INTO v_id;
  INSERT INTO public.cm_shift_staff (shift_id, staff_id, role) VALUES (v_id, p_staff_id, 'owner');

  RETURN jsonb_build_object('shift_id', v_id, 'duplicate', false, 'first_of_day', v_first,
                            'opening_float', p_opening_float, 'is_test', v_test);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_leave_shift(p_kiosk UUID, p_staff UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.cm_shift_staff m JOIN public.cm_shifts s ON s.id = m.shift_id
    WHERE s.kiosk_id = p_kiosk AND s.status = 'open' AND m.staff_id = p_staff AND m.role = 'owner' AND m.left_at IS NULL
  ) THEN
    RAISE EXCEPTION 'CM:OWNER_ON_SHIFT:';
  END IF;
  UPDATE public.cm_shift_staff m SET left_at = now()
  FROM public.cm_shifts s
  WHERE m.shift_id = s.id AND s.kiosk_id = p_kiosk AND s.status = 'open' AND m.staff_id = p_staff AND m.left_at IS NULL;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.3 Zones ----------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cm_take_from_zone(p_kiosk UUID, p_test BOOLEAN, p_product UUID, p_zone TEXT, p_qty INTEGER, p_offline BOOLEAN, p_ledger_reason TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_loc UUID := (SELECT location_id FROM public.cm_kiosks WHERE id = p_kiosk);
  v_have INT;
  v_take INT;
BEGIN
  IF v_loc IS NULL THEN RAISE EXCEPTION 'CM:KIOSK_UNKNOWN:'; END IF;
  IF p_zone NOT IN ('display', 'back') THEN RAISE EXCEPTION 'CM:BAD_ZONE:'; END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;

  IF p_test THEN
    PERFORM 1 FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.product_id = p_product AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product; END IF;
    SELECT CASE WHEN p_zone = 'display' THEN display_qty ELSE back_qty END INTO v_have
    FROM public.cm_test_stock_zones WHERE kiosk_id = p_kiosk AND product_id = p_product FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.product_id = p_product AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product; END IF;
    SELECT CASE WHEN p_zone = 'display' THEN display_qty ELSE back_qty END INTO v_have
    FROM public.cm_stock_zones WHERE kiosk_id = p_kiosk AND product_id = p_product FOR UPDATE;
  END IF;
  v_have := COALESCE(v_have, 0);

  -- No quantities in the error: the PT never sees stock figures.
  IF v_have < p_qty AND NOT COALESCE(p_offline, false) THEN
    RAISE EXCEPTION 'CM:SHORT_ZONE:%', p_zone;
  END IF;
  v_take := LEAST(v_have, p_qty);
  IF v_take = 0 THEN RETURN 0; END IF;

  IF p_test THEN
    IF p_zone = 'display' THEN
      UPDATE public.cm_test_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    ELSE
      UPDATE public.cm_test_stock_zones SET back_qty = back_qty - v_take, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    END IF;
  ELSE
    IF p_zone = 'display' THEN
      UPDATE public.cm_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = back_qty - v_take, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    END IF;
    UPDATE public.location_stock SET quantity = quantity - v_take, updated_at = now()
    WHERE location_id = v_loc AND product_id = p_product;
    INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
    VALUES (p_product, v_take, v_loc, NULL, p_ledger_reason, NULL);
  END IF;
  RETURN v_take;
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_return_to_zone(p_kiosk UUID, p_test BOOLEAN, p_product UUID, p_zone TEXT, p_qty INTEGER, p_actor UUID, p_ledger_reason TEXT)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN RETURN; END IF;
  SELECT * INTO v_k FROM public.cm_kiosks WHERE id = p_kiosk;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:KIOSK_UNKNOWN:'; END IF;
  IF p_test THEN
    INSERT INTO public.cm_test_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
    VALUES (p_kiosk, p_product, 0, 0, v_k.default_par, false)
    ON CONFLICT (kiosk_id, product_id) DO NOTHING;
    IF p_zone = 'display' THEN
      UPDATE public.cm_test_stock_zones SET display_qty = display_qty + p_qty, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    ELSE
      UPDATE public.cm_test_stock_zones SET back_qty = back_qty + p_qty, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    END IF;
  ELSE
    INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
    VALUES (p_kiosk, p_product, 0, 0, v_k.default_par, false)
    ON CONFLICT (kiosk_id, product_id) DO NOTHING;
    IF p_zone = 'display' THEN
      UPDATE public.cm_stock_zones SET display_qty = display_qty + p_qty, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = back_qty + p_qty, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product;
    END IF;
    INSERT INTO public.location_stock (location_id, product_id, quantity)
    VALUES (v_k.location_id, p_product, p_qty)
    ON CONFLICT (location_id, product_id)
    DO UPDATE SET quantity = public.location_stock.quantity + p_qty, updated_at = now();
    INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
    VALUES (p_product, p_qty, NULL, v_k.location_id, p_ledger_reason, p_actor);
  END IF;
END;
$$;

-- External change to ANY kiosk's location total (admin Add stock, transfers, Office sync):
-- it goes into that kiosk's BACK. BACK may never go below 0.
CREATE OR REPLACE FUNCTION public.cm_location_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_pid UUID := COALESCE(NEW.product_id, OLD.product_id);
  v_loc UUID := COALESCE(NEW.location_id, OLD.location_id);
  v_delta INT := COALESCE(NEW.quantity, 0) - COALESCE(OLD.quantity, 0);
  v_back INT;
BEGIN
  IF current_setting('xcms.cm_internal', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  SELECT * INTO v_k FROM public.cm_kiosks WHERE location_id = v_loc;
  IF NOT FOUND THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- A SKU new to the kiosk location gets a zone row (real and sandbox). Ineligible
  -- SKUs get one too, inactive, so any stock they hold still reconciles.
  INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
  SELECT v_k.id, v_pid, 0, 0, v_k.default_par, (public.cm_is_eligible(p.name, p.sku) AND p.is_active)
  FROM public.products p WHERE p.id = v_pid
  ON CONFLICT (kiosk_id, product_id) DO NOTHING;
  IF v_delta <> 0 THEN
    SELECT back_qty INTO v_back FROM public.cm_stock_zones WHERE kiosk_id = v_k.id AND product_id = v_pid FOR UPDATE;
    IF v_back + v_delta < 0 THEN
      RAISE EXCEPTION 'CM:BACK_SHORT:%:%', v_pid, GREATEST(0, v_back);
    END IF;
    UPDATE public.cm_stock_zones SET back_qty = back_qty + v_delta, updated_at = now() WHERE kiosk_id = v_k.id AND product_id = v_pid;
  END IF;

  -- Sandbox row for a SKU new to the location: copied AFTER the real change above,
  -- so it starts with the same quantities. Existing sandbox rows are left alone.
  INSERT INTO public.cm_test_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
  SELECT kiosk_id, product_id, display_qty, back_qty, par_display, active
  FROM public.cm_stock_zones WHERE kiosk_id = v_k.id AND product_id = v_pid
  ON CONFLICT (kiosk_id, product_id) DO NOTHING;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_admin_adjust(p_kiosk UUID, p_actor UUID, p_product_id UUID, p_zone TEXT, p_delta INTEGER, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_current INT;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  v_k := public.cm_kiosk_lock(p_kiosk);
  IF v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF p_zone NOT IN ('display', 'back') THEN RAISE EXCEPTION 'CM:BAD_ZONE:'; END IF;
  IF p_delta IS NULL OR p_delta = 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;

  SELECT CASE WHEN p_zone = 'display' THEN display_qty ELSE back_qty END INTO v_current
  FROM public.cm_stock_zones WHERE kiosk_id = p_kiosk AND product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product_id; END IF;
  IF v_current + p_delta < 0 THEN RAISE EXCEPTION 'CM:ADJUST_NEGATIVE:%:%', p_zone, v_current; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  IF p_zone = 'display' THEN
    UPDATE public.cm_stock_zones SET display_qty = display_qty + p_delta, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product_id;
  ELSE
    UPDATE public.cm_stock_zones SET back_qty = back_qty + p_delta, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = p_product_id;
  END IF;
  INSERT INTO public.location_stock (location_id, product_id, quantity)
  VALUES (v_k.location_id, p_product_id, GREATEST(0, p_delta))
  ON CONFLICT (location_id, product_id)
  DO UPDATE SET quantity = public.location_stock.quantity + p_delta, updated_at = now();
  PERFORM set_config('xcms.cm_internal', 'off', true);

  INSERT INTO public.cm_adjustments (kiosk_id, product_id, zone, delta, kind, reason, actor_id)
  VALUES (p_kiosk, p_product_id, p_zone, p_delta, 'manual', btrim(p_reason), p_actor);
  INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
  SELECT p_product_id, ABS(p_delta),
         CASE WHEN p_delta < 0 THEN v_k.location_id END,
         CASE WHEN p_delta > 0 THEN v_k.location_id END,
         CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END || ' manual adjustment (' || p_zone || '): ' || btrim(p_reason), p_actor;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.4 Counts and handover ----------------------------------------------------------

-- Internal (called by cm_handover only): the kiosk is the shift's.
CREATE OR REPLACE FUNCTION public.cm_apply_counts(p_shift UUID, p_display JSONB, p_back JSONB)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_test BOOLEAN;
  v_kiosk UUID;
  v_loc UUID;
  v_kname TEXT;
  r RECORD;
  v_expected INT;
  v_delta INT;
BEGIN
  SELECT s.is_test, s.kiosk_id, k.location_id, CASE WHEN k.code = 'cm' THEN 'CM' ELSE k.name END INTO v_test, v_kiosk, v_loc, v_kname
  FROM public.cm_shifts s JOIN public.cm_kiosks k ON k.id = s.kiosk_id WHERE s.id = p_shift;
  IF v_kiosk IS NULL THEN RAISE EXCEPTION 'CM:NO_OPEN_SHIFT:'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN
    SELECT z.product_id, z.zone, z.counted, z.first_counted
    FROM (
      SELECT (i->>'product_id')::uuid AS product_id, 'display'::text AS zone,
             (i->>'counted')::int AS counted, NULLIF(i->>'first_counted', '')::int AS first_counted
      FROM jsonb_array_elements(p_display) i
      UNION ALL
      SELECT (i->>'product_id')::uuid, 'back', (i->>'counted')::int, NULL
      FROM jsonb_array_elements(COALESCE(p_back, '[]'::jsonb)) i
    ) z
    ORDER BY z.product_id, z.zone
  LOOP
    IF r.counted IS NULL OR r.counted < 0 THEN RAISE EXCEPTION 'CM:BAD_COUNT:%', r.product_id; END IF;

    IF v_test THEN
      PERFORM 1 FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.kiosk_id = v_kiosk AND z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
      FOR UPDATE OF z;
      IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

      SELECT CASE WHEN r.zone = 'display' THEN display_qty ELSE back_qty END INTO v_expected
      FROM public.cm_test_stock_zones WHERE kiosk_id = v_kiosk AND product_id = r.product_id;
      INSERT INTO public.cm_shift_counts (shift_id, product_id, zone, expected, counted, first_counted, is_test)
      VALUES (p_shift, r.product_id, r.zone, v_expected, r.counted, COALESCE(r.first_counted, r.counted), true);
      IF r.zone = 'display' THEN
        UPDATE public.cm_test_stock_zones SET display_qty = r.counted, updated_at = now() WHERE kiosk_id = v_kiosk AND product_id = r.product_id;
      ELSE
        UPDATE public.cm_test_stock_zones SET back_qty = r.counted, updated_at = now() WHERE kiosk_id = v_kiosk AND product_id = r.product_id;
      END IF;
    ELSE
      PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.kiosk_id = v_kiosk AND z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
      FOR UPDATE OF z;
      IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

      SELECT CASE WHEN r.zone = 'display' THEN display_qty ELSE back_qty END INTO v_expected
      FROM public.cm_stock_zones WHERE kiosk_id = v_kiosk AND product_id = r.product_id;
      v_delta := r.counted - v_expected;

      INSERT INTO public.cm_shift_counts (shift_id, product_id, zone, expected, counted, first_counted, is_test)
      VALUES (p_shift, r.product_id, r.zone, v_expected, r.counted, COALESCE(r.first_counted, r.counted), false);

      IF r.zone = 'display' THEN
        UPDATE public.cm_stock_zones SET display_qty = r.counted, updated_at = now() WHERE kiosk_id = v_kiosk AND product_id = r.product_id;
      ELSE
        UPDATE public.cm_stock_zones SET back_qty = r.counted, updated_at = now() WHERE kiosk_id = v_kiosk AND product_id = r.product_id;
      END IF;

      IF v_delta <> 0 THEN
        INSERT INTO public.location_stock (location_id, product_id, quantity)
        VALUES (v_loc, r.product_id, GREATEST(0, v_delta))
        ON CONFLICT (location_id, product_id)
        DO UPDATE SET quantity = public.location_stock.quantity + v_delta, updated_at = now();
        INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
        SELECT r.product_id, ABS(v_delta),
               CASE WHEN v_delta < 0 THEN v_loc END,
               CASE WHEN v_delta > 0 THEN v_loc END,
               v_kname || ' count variance (' || r.zone || '): shift ' || left(p_shift::text, 8), NULL;
      END IF;
    END IF;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_outgoing_staff_id UUID, p_incoming_staff_id UUID, p_display JSONB, p_back JSONB, p_cash_counted NUMERIC, p_card_terminal NUMERIC, p_flags UUID[], p_recounts JSONB, p_keep_helper BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_new_id UUID;
  v_active INT;
  v_closing BOOLEAN := p_incoming_staff_id IS NULL;
  v_flags UUID[] := COALESCE(p_flags, '{}');
  v_recs JSONB := '{}'::jsonb;
  v_display_eff JSONB := '[]'::jsonb;
  v_item JSONB;
  v_pid UUID;
  v_counted INT;
  v_rec JSONB;
  v_cash NUMERIC;
  v_card NUMERIC;
  v_qr NUMERIC;
  v_today DATE := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_done RECORD;
BEGIN
  SELECT id, kiosk_id INTO v_done FROM public.cm_shifts WHERE end_client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_done.kiosk_id);
    RETURN jsonb_build_object(
      'shift_id', v_done.id,
      'new_shift_id', (SELECT id FROM public.cm_shifts WHERE client_id = p_client_id),
      'duplicate', true);
  END IF;

  v_k := public.cm_kiosk_lock(p_kiosk);
  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_outgoing_staff_id);
  IF NOT v_shift.is_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;

  IF NOT v_closing THEN
    IF p_incoming_staff_id = p_outgoing_staff_id THEN RAISE EXCEPTION 'CM:SAME_PT:'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.cm_staff WHERE id = p_incoming_staff_id AND active) THEN
      RAISE EXCEPTION 'CM:INCOMING_UNKNOWN:';
    END IF;
    IF (SELECT is_test FROM public.cm_staff WHERE id = p_incoming_staff_id) IS DISTINCT FROM v_shift.is_test THEN
      RAISE EXCEPTION 'CM:MODE_MISMATCH:';
    END IF;
    PERFORM public.cm_assert_not_elsewhere(p_kiosk, p_incoming_staff_id);
    IF p_back IS NOT NULL AND jsonb_array_length(p_back) > 0 THEN RAISE EXCEPTION 'CM:BACK_ON_HANDOVER:'; END IF;
  END IF;

  IF p_cash_counted IS NULL OR p_cash_counted < 0 THEN RAISE EXCEPTION 'CM:CASH_REQUIRED:'; END IF;
  IF p_card_terminal IS NULL OR p_card_terminal < 0 THEN RAISE EXCEPTION 'CM:CARD_REQUIRED:'; END IF;

  IF v_shift.is_test THEN
    SELECT COUNT(*) INTO v_active FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  ELSE
    SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  END IF;
  IF (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_display, '[]'::jsonb)) i) <> v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:display';
  END IF;
  IF v_closing AND (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_back, '[]'::jsonb)) i) <> v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:back';
  END IF;

  -- Recounts: exactly the flagged SKUs, each once, each flagged SKU on the display count.
  SELECT COALESCE(jsonb_object_agg(i->>'product_id', i), '{}'::jsonb) INTO v_recs
  FROM jsonb_array_elements(COALESCE(p_recounts, '[]'::jsonb)) i;
  IF EXISTS (SELECT 1 FROM unnest(v_flags) f WHERE NOT (v_recs ? f::text)) THEN RAISE EXCEPTION 'CM:RECOUNT_INCOMPLETE:'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_recs) k WHERE NOT (k::uuid = ANY (v_flags))) THEN
    RAISE EXCEPTION 'CM:RECOUNT_NOT_FLAGGED:';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_flags) f WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_display) d WHERE (d->>'product_id')::uuid = f)) THEN
    RAISE EXCEPTION 'CM:RECOUNT_NOT_FLAGGED:';
  END IF;

  -- Effective display counts: a flagged SKU takes the agreed recount.
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_display) LOOP
    v_pid := (v_item->>'product_id')::uuid;
    v_counted := (v_item->>'counted')::int;
    IF v_pid = ANY (v_flags) THEN
      v_rec := v_recs -> (v_pid::text);
      IF (v_rec->>'count_a')::int < 0 OR (v_rec->>'count_a')::int <> (v_rec->>'count_b')::int THEN
        RAISE EXCEPTION 'CM:RECOUNT_MISMATCH:%', v_pid;
      END IF;
      INSERT INTO public.cm_start_checks (shift_id, product_id, previous_count, recount_by_a, recount_by_b, second_staff_id)
      VALUES (p_shift_id, v_pid, v_counted, (v_rec->>'count_a')::int, (v_rec->>'count_b')::int, p_outgoing_staff_id);
      v_display_eff := v_display_eff || jsonb_build_array(jsonb_build_object(
        'product_id', v_pid, 'counted', (v_rec->>'count_a')::int, 'first_counted', v_counted));
    ELSE
      v_display_eff := v_display_eff || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'counted', v_counted));
    END IF;
  END LOOP;

  PERFORM public.cm_apply_counts(p_shift_id, v_display_eff, CASE WHEN v_closing THEN p_back ELSE '[]'::jsonb END);

  SELECT
    COALESCE(SUM(total) FILTER (WHERE payment_method = 'cash' AND voided_at IS NULL), 0),
    COALESCE(SUM(total) FILTER (WHERE payment_method = 'card' AND voided_at IS NULL), 0),
    COALESCE(SUM(total) FILTER (WHERE payment_method = 'qr' AND voided_at IS NULL), 0)
  INTO v_cash, v_card, v_qr
  FROM public.cm_sales WHERE shift_id = p_shift_id;

  UPDATE public.cm_shifts
  SET status = 'closed', ended_at = now(), end_client_id = p_client_id, closing_day = v_closing,
      cash_expected = v_shift.opening_float + v_cash, cash_counted = p_cash_counted,
      card_expected = v_card, card_terminal_total = p_card_terminal, qr_total = v_qr
  WHERE id = p_shift_id;

  IF NOT v_closing THEN
    INSERT INTO public.cm_shifts (kiosk_id, client_id, staff_id, business_day, first_of_day, opening_float, handover_flags, is_test)
    VALUES (p_kiosk, p_client_id, p_incoming_staff_id, v_today, false, p_cash_counted, v_flags, v_shift.is_test)
    RETURNING id INTO v_new_id;
    INSERT INTO public.cm_shift_staff (shift_id, staff_id, role) VALUES (v_new_id, p_incoming_staff_id, 'owner');
    IF COALESCE(p_keep_helper, false) THEN
      INSERT INTO public.cm_shift_staff (shift_id, staff_id, role) VALUES (v_new_id, p_outgoing_staff_id, 'helper');
    END IF;
  END IF;

  RETURN jsonb_build_object('shift_id', p_shift_id, 'new_shift_id', v_new_id, 'duplicate', false,
    'closed_day', v_closing, 'is_test', v_shift.is_test,
    'cash_expected', v_shift.opening_float + v_cash, 'cash_counted', p_cash_counted,
    'card_expected', v_card, 'card_terminal_total', p_card_terminal, 'qr_total', v_qr);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover_cash(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_outgoing_staff_id UUID, p_incoming_staff_id UUID, p_display JSONB, p_back JSONB, p_cash_counted NUMERIC, p_card_terminal NUMERIC, p_flags UUID[], p_recounts JSONB, p_keep_helper BOOLEAN, p_cash_breakdown JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_sen BIGINT := 0;
  v_result JSONB;
  v_closed UUID;
  v_business_day DATE;
  v_breakdown JSONB;
BEGIN
  -- 1. The breakdown: an object with exactly the ten keys, each a whole count of 0 or more.
  IF p_cash_breakdown IS NULL OR jsonb_typeof(p_cash_breakdown) <> 'object' THEN
    RAISE EXCEPTION 'CM:CASH_BREAKDOWN_INVALID:';
  END IF;
  IF (SELECT COUNT(*) FROM jsonb_object_keys(p_cash_breakdown)) <> 10
     OR EXISTS (
       SELECT 1 FROM jsonb_object_keys(p_cash_breakdown) k
       WHERE k NOT IN ('100', '50', '20', '10', '5', '1', '0.5', '0.2', '0.1', '0.05')
     ) THEN
    RAISE EXCEPTION 'CM:CASH_BREAKDOWN_INVALID:';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_cash_breakdown) e
    WHERE jsonb_typeof(e.value) <> 'number' OR (e.value #>> '{}') !~ '^[0-9]+$'
  ) THEN
    RAISE EXCEPTION 'CM:CASH_BREAKDOWN_INVALID:';
  END IF;

  -- 2. The breakdown adds up to the cash counted, to the sen (sen = integer, no rounding).
  SELECT COALESCE(SUM(d.sen * (p_cash_breakdown ->> d.key)::BIGINT), 0) INTO v_sen
  FROM (VALUES
    ('100', 10000), ('50', 5000), ('20', 2000), ('10', 1000), ('5', 500), ('1', 100),
    ('0.5', 50), ('0.2', 20), ('0.1', 10), ('0.05', 5)
  ) AS d(key, sen);
  IF p_cash_counted IS NULL OR ROUND(p_cash_counted * 100) <> v_sen THEN
    RAISE EXCEPTION 'CM:CASH_MISMATCH:';
  END IF;

  -- Stored in one fixed shape, zeros included.
  v_breakdown := jsonb_build_object(
    '100', (p_cash_breakdown ->> '100')::INT,
    '50', (p_cash_breakdown ->> '50')::INT,
    '20', (p_cash_breakdown ->> '20')::INT,
    '10', (p_cash_breakdown ->> '10')::INT,
    '5', (p_cash_breakdown ->> '5')::INT,
    '1', (p_cash_breakdown ->> '1')::INT,
    '0.5', (p_cash_breakdown ->> '0.5')::INT,
    '0.2', (p_cash_breakdown ->> '0.2')::INT,
    '0.1', (p_cash_breakdown ->> '0.1')::INT,
    '0.05', (p_cash_breakdown ->> '0.05')::INT
  );

  -- 3. The handover itself (its own checks, locks and idempotency apply).
  v_result := public.cm_handover(
    p_kiosk, p_client_id, p_shift_id, p_outgoing_staff_id, p_incoming_staff_id,
    p_display, p_back, p_cash_counted, p_card_terminal, p_flags, p_recounts, p_keep_helper
  );

  -- 4. Store the breakdown on the shift that closed. On an idempotent replay it is already set.
  v_closed := (v_result ->> 'shift_id')::UUID;
  SELECT business_day INTO v_business_day FROM public.cm_shifts WHERE id = v_closed;
  UPDATE public.cm_shifts
  SET cash_breakdown = v_breakdown
  WHERE id = v_closed AND cash_breakdown IS NULL;

  RETURN v_result || jsonb_build_object('cash_breakdown', v_breakdown, 'business_day', v_business_day);
END;
$$;

-- QR handover. The token carries its shift's kiosk; every step checks it.
CREATE OR REPLACE FUNCTION public.cm_handover_start(p_kiosk UUID, p_token_hash TEXT, p_short_code TEXT, p_shift_id UUID, p_outgoing_staff_id UUID, p_payload JSONB, p_ttl_minutes INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_active INT;
  v_id UUID;
  v_expires TIMESTAMPTZ := now() + make_interval(mins => p_ttl_minutes);
BEGIN
  v_k := public.cm_kiosk_lock(p_kiosk);
  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_outgoing_staff_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.cm_shift_staff
    WHERE shift_id = p_shift_id AND staff_id = p_outgoing_staff_id AND role = 'owner' AND left_at IS NULL
  ) THEN
    RAISE EXCEPTION 'CM:NOT_ON_SHIFT:';
  END IF;
  IF NOT v_shift.is_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;

  IF v_shift.is_test THEN
    SELECT COUNT(*) INTO v_active FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  ELSE
    SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  END IF;
  IF (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_payload->'display', '[]'::jsonb)) i) <> v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:display';
  END IF;

  UPDATE public.cm_handover_tokens SET cancelled_at = now()
  WHERE shift_id = p_shift_id AND used_at IS NULL AND cancelled_at IS NULL;

  INSERT INTO public.cm_handover_tokens (kiosk_id, token_hash, short_code, shift_id, outgoing_staff_id, outgoing_payload, ttl_minutes, expires_at, is_test)
  VALUES (p_kiosk, p_token_hash, p_short_code, p_shift_id, p_outgoing_staff_id, p_payload, p_ttl_minutes, v_expires, v_shift.is_test)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('handover_id', v_id, 'expires_at', v_expires, 'is_test', v_shift.is_test);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover_join(p_kiosk UUID, p_handover_id UUID, p_incoming_staff_id UUID, p_picked UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  v_cash JSONB;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, t.kiosk_id);

  IF t.incoming_staff_id IS NOT NULL AND t.incoming_staff_id = p_incoming_staff_id THEN
    RETURN jsonb_build_object('handover_id', t.id, 'round', t.round_no, 'resumed', true);
  END IF;
  PERFORM public.cm_handover_check_open(t);
  IF p_incoming_staff_id = t.outgoing_staff_id THEN RAISE EXCEPTION 'CM:SAME_PT:'; END IF;
  IF t.incoming_staff_id IS NOT NULL THEN RAISE EXCEPTION 'CM:HANDOVER_TAKEN:'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cm_staff WHERE id = p_incoming_staff_id AND active) THEN
    RAISE EXCEPTION 'CM:INCOMING_UNKNOWN:';
  END IF;
  IF (SELECT is_test FROM public.cm_staff WHERE id = p_incoming_staff_id) IS DISTINCT FROM t.is_test THEN
    RAISE EXCEPTION 'CM:MODE_MISMATCH:';
  END IF;
  PERFORM public.cm_assert_not_elsewhere(p_kiosk, p_incoming_staff_id);

  v_cash := jsonb_build_object(
    'total_sen', ROUND(((t.outgoing_payload->>'cash_counted')::numeric) * 100)::bigint,
    'breakdown', t.outgoing_payload->'cash_breakdown');

  INSERT INTO public.cm_handover_checks (
    handover_id, round, kind, picked_skus, incoming_staff_id,
    outgoing_staff_id, outgoing_counts, outgoing_cash, outgoing_at, is_test)
  VALUES (
    t.id, 1, 'spot', COALESCE(p_picked, '{}'), p_incoming_staff_id,
    t.outgoing_staff_id,
    -- The outgoing figures for the picked SKUs, copied for the admin view only.
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', d->>'product_id', 'counted', (d->>'counted')::int)), '[]'::jsonb)
       FROM jsonb_array_elements(t.outgoing_payload->'display') d
      WHERE (d->>'product_id')::uuid = ANY (COALESCE(p_picked, '{}'))),
    v_cash, now(), t.is_test);

  UPDATE public.cm_handover_tokens
  SET incoming_staff_id = p_incoming_staff_id, round_no = 1,
      expires_at = GREATEST(expires_at, now() + make_interval(mins => ttl_minutes))
  WHERE id = t.id;

  RETURN jsonb_build_object('handover_id', t.id, 'round', 1, 'resumed', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover_submit(p_kiosk UUID, p_handover_id UUID, p_round INTEGER, p_side TEXT, p_staff_id UUID, p_counts JSONB, p_cash JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  c public.cm_handover_checks;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, t.kiosk_id);
  PERFORM public.cm_handover_check_open(t);
  IF t.round_no <> p_round THEN RAISE EXCEPTION 'CM:ROUND_CHANGED:'; END IF;
  SELECT * INTO c FROM public.cm_handover_checks WHERE handover_id = p_handover_id AND round = p_round FOR UPDATE;
  IF NOT FOUND OR c.result <> 'open' THEN RAISE EXCEPTION 'CM:ROUND_CLOSED:'; END IF;

  IF p_side = 'incoming' THEN
    IF p_staff_id IS DISTINCT FROM t.incoming_staff_id THEN RAISE EXCEPTION 'CM:HANDOVER_TAKEN:'; END IF;
    IF c.incoming_counts IS NOT NULL THEN RAISE EXCEPTION 'CM:ALREADY_SUBMITTED:'; END IF;
    UPDATE public.cm_handover_checks
    SET incoming_counts = p_counts, incoming_cash = p_cash, incoming_staff_id = p_staff_id, incoming_at = now()
    WHERE id = c.id;
  ELSIF p_side = 'outgoing' THEN
    IF c.kind <> 'recount' THEN RAISE EXCEPTION 'CM:NOT_RECOUNT:'; END IF;
    IF p_staff_id IS DISTINCT FROM t.outgoing_staff_id THEN RAISE EXCEPTION 'CM:NOT_ON_SHIFT:'; END IF;
    IF c.outgoing_counts IS NOT NULL THEN RAISE EXCEPTION 'CM:ALREADY_SUBMITTED:'; END IF;
    UPDATE public.cm_handover_checks
    SET outgoing_counts = p_counts, outgoing_cash = p_cash, outgoing_at = now()
    WHERE id = c.id;
  ELSE
    RAISE EXCEPTION 'CM:BAD_SIDE:';
  END IF;

  UPDATE public.cm_handover_tokens SET expires_at = GREATEST(expires_at, now() + make_interval(mins => ttl_minutes))
  WHERE id = t.id;

  -- Only who has submitted is returned. The counts stay on the server.
  SELECT * INTO c FROM public.cm_handover_checks WHERE id = c.id;
  RETURN jsonb_build_object(
    'round', c.round, 'kind', c.kind,
    'incoming_submitted', c.incoming_counts IS NOT NULL,
    'outgoing_submitted', c.outgoing_counts IS NOT NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover_mismatch(p_kiosk UUID, p_handover_id UUID, p_round INTEGER, p_skus UUID[], p_cash BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  c public.cm_handover_checks;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, t.kiosk_id);
  PERFORM public.cm_handover_check_open(t);
  IF t.round_no <> p_round THEN RAISE EXCEPTION 'CM:ROUND_CHANGED:'; END IF;
  IF COALESCE(cardinality(p_skus), 0) = 0 AND NOT COALESCE(p_cash, false) THEN RAISE EXCEPTION 'CM:BAD_RECOUNT:'; END IF;
  SELECT * INTO c FROM public.cm_handover_checks WHERE handover_id = p_handover_id AND round = p_round FOR UPDATE;
  IF NOT FOUND OR c.result <> 'open' THEN RAISE EXCEPTION 'CM:ROUND_CLOSED:'; END IF;
  IF c.incoming_counts IS NULL OR (c.kind = 'recount' AND c.outgoing_counts IS NULL) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  UPDATE public.cm_handover_checks SET result = 'mismatch', decided_at = now() WHERE id = c.id;
  INSERT INTO public.cm_handover_checks (handover_id, round, kind, picked_skus, cash_recount, is_test)
  VALUES (t.id, p_round + 1, 'recount', p_skus, COALESCE(p_cash, false), t.is_test);
  UPDATE public.cm_handover_tokens
  SET round_no = p_round + 1, recount_skus = p_skus, recount_cash = COALESCE(p_cash, false),
      expires_at = GREATEST(expires_at, now() + make_interval(mins => ttl_minutes))
  WHERE id = t.id;

  RETURN jsonb_build_object('round', p_round + 1, 'kind', 'recount');
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover_complete(p_kiosk UUID, p_handover_id UUID, p_round INTEGER, p_incoming_staff_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
  c public.cm_handover_checks;
  v_item JSONB;
  v_pid UUID;
  v_ref INT;
  v_in INT;
  v_out_sen BIGINT;
  v_in_sen BIGINT;
  v_recs JSONB := '[]'::jsonb;
  v_cash NUMERIC;
  v_breakdown JSONB;
  v_result JSONB;
  v_flags UUID[] := '{}';
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, t.kiosk_id);
  PERFORM public.cm_handover_check_open(t);
  IF t.round_no <> p_round OR t.incoming_staff_id IS DISTINCT FROM p_incoming_staff_id THEN
    RAISE EXCEPTION 'CM:ROUND_CHANGED:';
  END IF;
  SELECT * INTO c FROM public.cm_handover_checks WHERE handover_id = p_handover_id AND round = p_round FOR UPDATE;
  IF NOT FOUND OR c.result <> 'open' THEN RAISE EXCEPTION 'CM:ROUND_CLOSED:'; END IF;
  IF c.incoming_counts IS NULL OR (c.kind = 'recount' AND c.outgoing_counts IS NULL) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  -- Every picked line counted once, and nothing else.
  IF (SELECT COUNT(*) FROM jsonb_array_elements(c.incoming_counts)) <> cardinality(c.picked_skus)
     OR (SELECT COUNT(DISTINCT e->>'product_id') FROM jsonb_array_elements(c.incoming_counts) e) <> cardinality(c.picked_skus) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  -- Each line of this round: the incoming count must equal the reference.
  --   spot: the outgoing display count (the original count).
  --   recount: the outgoing recount count.
  FOR v_item IN SELECT value FROM jsonb_array_elements(c.incoming_counts) LOOP
    v_pid := (v_item->>'product_id')::uuid;
    IF NOT (v_pid = ANY (c.picked_skus)) THEN RAISE EXCEPTION 'CM:RECOUNT_NOT_FLAGGED:'; END IF;
    v_in := (v_item->>'counted')::int;
    IF c.kind = 'spot' THEN
      SELECT (d->>'counted')::int INTO v_ref FROM jsonb_array_elements(t.outgoing_payload->'display') d
      WHERE (d->>'product_id')::uuid = v_pid;
    ELSE
      SELECT (o->>'counted')::int INTO v_ref FROM jsonb_array_elements(c.outgoing_counts) o
      WHERE (o->>'product_id')::uuid = v_pid;
    END IF;
    IF v_ref IS NULL OR v_ref <> v_in THEN RAISE EXCEPTION 'CM:RECOUNT_MISMATCH:%', v_pid; END IF;
    IF c.kind = 'recount' THEN
      v_recs := v_recs || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'count_a', v_in, 'count_b', v_ref));
      v_flags := array_append(v_flags, v_pid);
    END IF;
  END LOOP;
  IF c.kind = 'recount' AND cardinality(c.picked_skus) <> cardinality(v_flags) THEN
    RAISE EXCEPTION 'CM:ROUND_INCOMPLETE:';
  END IF;

  -- Cash: a spot round always counts the drawer; a recount counts it only when the
  -- mismatch flagged cash. The incoming total must equal the reference total, to the sen.
  IF c.kind = 'recount' AND c.cash_recount THEN
    v_out_sen := COALESCE((c.outgoing_cash->>'total_sen')::bigint, -1);
    v_cash := (c.outgoing_cash->>'total_sen')::numeric / 100;
    v_breakdown := c.outgoing_cash->'breakdown';
  ELSE
    v_out_sen := ROUND(((t.outgoing_payload->>'cash_counted')::numeric) * 100)::bigint;
    v_cash := (t.outgoing_payload->>'cash_counted')::numeric;
    v_breakdown := t.outgoing_payload->'cash_breakdown';
  END IF;
  IF c.kind = 'spot' OR c.cash_recount THEN
    v_in_sen := COALESCE((c.incoming_cash->>'total_sen')::bigint, -1);
    IF v_in_sen < 0 OR v_out_sen < 0 OR v_in_sen <> v_out_sen THEN RAISE EXCEPTION 'CM:CASH_MISMATCH:'; END IF;
  END IF;

  -- A recount round must recount exactly the lines the first mismatch flagged.
  IF c.kind = 'recount' AND NOT (t.recount_skus @> c.picked_skus AND c.picked_skus @> t.recount_skus) THEN
    RAISE EXCEPTION 'CM:RECOUNT_INCOMPLETE:';
  END IF;

  v_result := public.cm_handover_cash(
    p_kiosk,
    t.id,                                       -- the handover is its own idempotency key
    t.shift_id,
    t.outgoing_staff_id,
    p_incoming_staff_id,
    t.outgoing_payload->'display',
    NULL,
    v_cash,
    (t.outgoing_payload->>'card_terminal_total')::numeric,
    v_flags,
    v_recs,
    COALESCE((t.outgoing_payload->>'keep_helper')::boolean, false),
    v_breakdown
  );

  UPDATE public.cm_handover_tokens
  SET used_at = now(), new_shift_id = (v_result->>'new_shift_id')::uuid
  WHERE id = t.id;
  UPDATE public.cm_handover_checks SET result = 'match', decided_at = now() WHERE id = c.id;

  RETURN v_result || jsonb_build_object('handover_id', t.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_handover_cancel(p_kiosk UUID, p_handover_id UUID, p_outgoing_staff_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t public.cm_handover_tokens;
BEGIN
  SELECT * INTO t FROM public.cm_handover_tokens WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:HANDOVER_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, t.kiosk_id);
  IF t.outgoing_staff_id <> p_outgoing_staff_id THEN RAISE EXCEPTION 'CM:NOT_ON_SHIFT:'; END IF;
  IF t.used_at IS NOT NULL THEN RAISE EXCEPTION 'CM:HANDOVER_USED:'; END IF;
  IF t.cancelled_at IS NULL THEN
    UPDATE public.cm_handover_tokens SET cancelled_at = now() WHERE id = t.id;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.5 Sales, refills, write-offs, exchanges, incoming -----------------------------

CREATE OR REPLACE FUNCTION public.cm_record_sale(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_staff_id UUID, p_payment TEXT, p_subtotal NUMERIC, p_discount_label TEXT, p_discount_amount NUMERIC, p_total NUMERIC, p_cash_received NUMERIC, p_change NUMERIC, p_items JSONB, p_offline BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_existing RECORD;
  v_sale_id UUID;
  v_sale_no INT;
  r RECORD;
  v_have INT;
  v_take INT;
  v_short INT;
  v_shorts JSONB := '[]'::jsonb;
  v_label TEXT;
BEGIN
  v_k := public.cm_kiosk_lock(p_kiosk);

  SELECT id, sale_no, total, kiosk_id INTO v_existing FROM public.cm_sales WHERE client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_existing.kiosk_id);
    RETURN jsonb_build_object('sale_id', v_existing.id, 'sale_no', v_existing.sale_no,
                              'total', v_existing.total, 'duplicate', true);
  END IF;

  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF p_payment NOT IN ('cash', 'card', 'qr') THEN RAISE EXCEPTION 'CM:BAD_PAYMENT:'; END IF;
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'CM:EMPTY_CART:'; END IF;
  v_label := CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END;

  PERFORM set_config('xcms.cm_internal', 'on', true);

  -- Display stock, locked in product order.
  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, MIN(i->>'sku') AS sku, SUM((i->>'stock_qty')::int) AS need
    FROM jsonb_array_elements(p_items) i
    WHERE i->>'kind' = 'stock'
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF v_shift.is_test THEN
      SELECT display_qty INTO v_have FROM public.cm_test_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    ELSE
      SELECT display_qty INTO v_have FROM public.cm_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    END IF;
    v_have := COALESCE(v_have, 0);
    IF v_have < r.need AND NOT p_offline THEN
      RAISE EXCEPTION 'CM:SHORT_DISPLAY:%:%', r.sku, v_have;
    END IF;
    v_take := LEAST(v_have, r.need);
    v_short := r.need - v_take;
    IF v_take > 0 THEN
      IF v_shift.is_test THEN
        UPDATE public.cm_test_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
      ELSE
        UPDATE public.cm_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
        UPDATE public.location_stock SET quantity = quantity - v_take, updated_at = now()
        WHERE location_id = v_k.location_id AND product_id = r.product_id;
        INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
        VALUES (r.product_id, v_take, v_k.location_id, NULL, v_label || ' sale (display)', NULL);
      END IF;
    END IF;
    -- Shortfall (offline only) is recorded against the sale once it exists.
    IF v_short > 0 THEN
      v_shorts := v_shorts || jsonb_build_array(jsonb_build_object('product_id', r.product_id, 'shortfall', v_short));
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  SELECT COALESCE(MAX(sale_no), 0) + 1 INTO v_sale_no FROM public.cm_sales
  WHERE kiosk_id = p_kiosk AND business_day = v_shift.business_day AND is_test = v_shift.is_test;

  INSERT INTO public.cm_sales (
    kiosk_id, client_id, sale_no, shift_id, staff_id, business_day, is_test, payment_method, subtotal,
    discount_label, discount_amount, total, cash_received, change, offline
  ) VALUES (
    p_kiosk, p_client_id, v_sale_no, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, p_payment, p_subtotal,
    p_discount_label, COALESCE(p_discount_amount, 0), p_total, p_cash_received, p_change, COALESCE(p_offline, false)
  ) RETURNING id INTO v_sale_id;

  INSERT INTO public.cm_sale_items (sale_id, product_id, sku, name, kind, qty, stock_qty, unit_price, is_pair)
  SELECT v_sale_id, (i->>'product_id')::uuid, i->>'sku', i->>'name', i->>'kind',
         (i->>'qty')::int,
         CASE WHEN i->>'kind' = 'stock' THEN (i->>'stock_qty')::int ELSE 0 END,
         (i->>'unit_price')::numeric, COALESCE((i->>'is_pair')::boolean, true)
  FROM jsonb_array_elements(p_items) i;

  INSERT INTO public.cm_flags (kiosk_id, sale_id, product_id, shortfall, is_test)
  SELECT p_kiosk, v_sale_id, (f->>'product_id')::uuid, (f->>'shortfall')::int, v_shift.is_test
  FROM jsonb_array_elements(v_shorts) f;

  RETURN jsonb_build_object('sale_id', v_sale_id, 'sale_no', v_sale_no, 'total', p_total, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_void_sale(p_kiosk UUID, p_client_id UUID, p_sale_id UUID, p_shift_id UUID, p_staff_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_sale public.cm_sales;
  v_shift public.cm_shifts;
  v_k public.cm_kiosks;
  r RECORD;
  v_back INT;
  v_short INT;
BEGIN
  SELECT * INTO v_sale FROM public.cm_sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:SALE_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, v_sale.kiosk_id);
  IF v_sale.voided_at IS NOT NULL THEN
    IF v_sale.void_client_id = p_client_id THEN
      RETURN jsonb_build_object('sale_id', v_sale.id, 'duplicate', true);
    END IF;
    RAISE EXCEPTION 'CM:ALREADY_VOIDED:';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;

  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_staff_id);
  IF v_sale.shift_id <> p_shift_id THEN RAISE EXCEPTION 'CM:VOID_OTHER_SHIFT:'; END IF;
  SELECT * INTO v_k FROM public.cm_kiosks WHERE id = p_kiosk;

  PERFORM set_config('xcms.cm_internal', 'on', true);

  FOR r IN
    SELECT si.product_id, MIN(si.sku) AS sku, SUM(si.stock_qty) AS qty
    FROM public.cm_sale_items si
    WHERE si.sale_id = v_sale.id AND si.kind = 'stock'
    GROUP BY si.product_id
    ORDER BY si.product_id
  LOOP
    -- Give back what was taken: the sold qty less any shortfall flagged on sync.
    SELECT COALESCE(SUM(f.shortfall), 0) INTO v_short
    FROM public.cm_flags f WHERE f.sale_id = v_sale.id AND f.product_id = r.product_id;
    v_back := r.qty - v_short;
    IF v_back > 0 THEN
      IF v_shift.is_test THEN
        UPDATE public.cm_test_stock_zones SET display_qty = display_qty + v_back, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
      ELSE
        UPDATE public.cm_stock_zones SET display_qty = display_qty + v_back, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
        UPDATE public.location_stock SET quantity = quantity + v_back, updated_at = now()
        WHERE location_id = v_k.location_id AND product_id = r.product_id;
        INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
        VALUES (r.product_id, v_back, NULL, v_k.location_id,
                CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END || ' void (display)', NULL);
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_sales
  SET voided_at = now(), void_reason = btrim(p_reason), void_staff_id = p_staff_id,
      void_shift_id = p_shift_id, void_client_id = p_client_id
  WHERE id = v_sale.id;
  INSERT INTO public.cm_sale_audit (sale_id, action, staff_id, shift_id, reason)
  VALUES (v_sale.id, 'void', p_staff_id, p_shift_id, btrim(p_reason));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_refill(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_staff_id UUID, p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_prev UUID;
  r RECORD;
  v_back INT;
  v_sku TEXT;
BEGIN
  SELECT kiosk_id INTO v_prev FROM public.cm_refills WHERE client_id = p_client_id LIMIT 1;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_prev);
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  v_k := public.cm_kiosk_lock(p_kiosk);
  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'CM:EMPTY_REFILL:'; END IF;

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, SUM((i->>'qty')::int) AS qty
    FROM jsonb_array_elements(p_items) i
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF r.qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;
    IF v_shift.is_test THEN
      SELECT back_qty INTO v_back FROM public.cm_test_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    ELSE
      SELECT back_qty INTO v_back FROM public.cm_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    END IF;
    v_back := COALESCE(v_back, 0);
    IF v_back < r.qty THEN
      SELECT sku INTO v_sku FROM public.products WHERE id = r.product_id;
      RAISE EXCEPTION 'CM:SHORT_BACK:%:%', v_sku, v_back;
    END IF;
    IF v_shift.is_test THEN
      UPDATE public.cm_test_stock_zones
      SET back_qty = back_qty - r.qty, display_qty = display_qty + r.qty, updated_at = now()
      WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
    ELSE
      UPDATE public.cm_stock_zones
      SET back_qty = back_qty - r.qty, display_qty = display_qty + r.qty, updated_at = now()
      WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
    END IF;
    INSERT INTO public.cm_refills (kiosk_id, client_id, shift_id, staff_id, product_id, qty, is_test)
    VALUES (p_kiosk, p_client_id, p_shift_id, p_staff_id, r.product_id, r.qty, v_shift.is_test);
  END LOOP;

  RETURN jsonb_build_object('duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_record_writeoff(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_staff_id UUID, p_product_id UUID, p_qty INTEGER, p_zone TEXT, p_reason TEXT, p_note TEXT, p_photo_path TEXT, p_offline BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_existing RECORD;
  v_product RECORD;
  v_taken INT;
  v_id UUID;
BEGIN
  v_k := public.cm_kiosk_lock(p_kiosk);

  SELECT id, kiosk_id INTO v_existing FROM public.cm_writeoffs WHERE client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_existing.kiosk_id);
    RETURN jsonb_build_object('writeoff_id', v_existing.id, 'duplicate', true);
  END IF;

  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF p_reason NOT IN ('failed_patch', 'damaged', 'other') THEN RAISE EXCEPTION 'CM:BAD_REASON:'; END IF;
  IF p_reason = 'other' AND length(btrim(COALESCE(p_note, ''))) = 0 THEN RAISE EXCEPTION 'CM:NOTE_REQUIRED:'; END IF;
  IF length(btrim(COALESCE(p_photo_path, ''))) = 0 THEN RAISE EXCEPTION 'CM:PHOTO_REQUIRED:'; END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;

  SELECT id, sku, name INTO v_product FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product_id; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  v_taken := public.cm_take_from_zone(p_kiosk, v_shift.is_test, p_product_id, p_zone, p_qty,
                                      p_offline, CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END
                                        || ' write-off: ' || public.cm_writeoff_reason_label(p_reason));
  PERFORM set_config('xcms.cm_internal', 'off', true);

  INSERT INTO public.cm_writeoffs (kiosk_id, client_id, shift_id, staff_id, business_day, is_test, product_id, sku, name,
                                   qty, qty_taken, zone, reason, note, photo_path, offline)
  VALUES (p_kiosk, p_client_id, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, p_product_id, v_product.sku, v_product.name,
          p_qty, v_taken, p_zone, p_reason, NULLIF(btrim(COALESCE(p_note, '')), ''), btrim(p_photo_path), COALESCE(p_offline, false))
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('writeoff_id', v_id, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_void_writeoff(p_kiosk UUID, p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_row public.cm_writeoffs;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  v_k := public.cm_kiosk_lock(p_kiosk);
  SELECT * INTO v_row FROM public.cm_writeoffs WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:WRITEOFF_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, v_row.kiosk_id);
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'CM:RECORD_VOIDED:'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  PERFORM public.cm_return_to_zone(p_kiosk, v_row.is_test, v_row.product_id, v_row.zone, v_row.qty_taken,
                                   p_actor, CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END
                                     || ' write-off void: ' || btrim(p_reason));
  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_writeoffs SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'returned', v_row.qty_taken, 'zone', v_row.zone);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_record_exchange(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_staff_id UUID, p_customer_name TEXT, p_customer_phone TEXT, p_note TEXT, p_photo_path TEXT, p_returned JSONB, p_given JSONB, p_offline BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_existing RECORD;
  v_id UUID;
  v_ret INT;
  v_giv INT;
  r RECORD;
  v_taken INT;
BEGIN
  v_k := public.cm_kiosk_lock(p_kiosk);

  SELECT id, kiosk_id INTO v_existing FROM public.cm_exchanges WHERE client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_existing.kiosk_id);
    RETURN jsonb_build_object('exchange_id', v_existing.id, 'duplicate', true);
  END IF;

  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF length(btrim(COALESCE(p_customer_name, ''))) = 0 THEN RAISE EXCEPTION 'CM:CUSTOMER_REQUIRED:'; END IF;
  IF length(btrim(COALESCE(p_photo_path, ''))) = 0 THEN RAISE EXCEPTION 'CM:PHOTO_REQUIRED:'; END IF;
  IF jsonb_array_length(COALESCE(p_returned, '[]'::jsonb)) = 0 OR jsonb_array_length(COALESCE(p_given, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'CM:EXCHANGE_EMPTY:';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_returned) i WHERE COALESCE((i->>'qty')::int, 0) <= 0)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_given) i WHERE COALESCE((i->>'qty')::int, 0) <= 0) THEN
    RAISE EXCEPTION 'CM:BAD_QTY:';
  END IF;
  SELECT SUM((i->>'qty')::int) INTO v_ret FROM jsonb_array_elements(p_returned) i;
  SELECT SUM((i->>'qty')::int) INTO v_giv FROM jsonb_array_elements(p_given) i;
  IF v_ret <> v_giv THEN RAISE EXCEPTION 'CM:EXCHANGE_UNEVEN:'; END IF;
  -- A swap is for a different colour or length: the same SKU cannot be both returned and given.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_returned) a JOIN jsonb_array_elements(p_given) b
      ON (a->>'product_id') = (b->>'product_id')
  ) THEN
    RAISE EXCEPTION 'CM:EXCHANGE_SAME_SKU:';
  END IF;

  -- Returned products: any sock product (same eligibility as the kiosk list; never patches).
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_returned) i
    LEFT JOIN public.products p ON p.id = (i->>'product_id')::uuid
    WHERE p.id IS NULL OR NOT public.cm_is_eligible(p.name, p.sku)
  ) THEN
    RAISE EXCEPTION 'CM:NOT_ELIGIBLE:';
  END IF;

  INSERT INTO public.cm_exchanges (kiosk_id, client_id, shift_id, staff_id, business_day, is_test, customer_name, customer_phone,
                                   note, photo_path, offline)
  VALUES (p_kiosk, p_client_id, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, btrim(p_customer_name),
          NULLIF(btrim(COALESCE(p_customer_phone, '')), ''), NULLIF(btrim(COALESCE(p_note, '')), ''),
          btrim(p_photo_path), COALESCE(p_offline, false))
  RETURNING id INTO v_id;

  INSERT INTO public.cm_exchange_items (exchange_id, direction, product_id, sku, name, qty)
  SELECT v_id, 'returned', p.id, p.sku, p.name, SUM((i->>'qty')::int)::int
  FROM jsonb_array_elements(p_returned) i JOIN public.products p ON p.id = (i->>'product_id')::uuid
  GROUP BY p.id, p.sku, p.name;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, COALESCE(i->>'zone', 'display') AS zone, SUM((i->>'qty')::int)::int AS qty
    FROM jsonb_array_elements(p_given) i
    GROUP BY 1, 2
    ORDER BY 1, 2
  LOOP
    v_taken := public.cm_take_from_zone(p_kiosk, v_shift.is_test, r.product_id, r.zone, r.qty,
                                        p_offline, CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END || ' online exchange: given');
    INSERT INTO public.cm_exchange_items (exchange_id, direction, product_id, sku, name, qty, zone, qty_taken)
    SELECT v_id, 'given', p.id, p.sku, p.name, r.qty, r.zone, v_taken FROM public.products p WHERE p.id = r.product_id;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  RETURN jsonb_build_object('exchange_id', v_id, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_void_exchange(p_kiosk UUID, p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_row public.cm_exchanges;
  r RECORD;
  v_back INT := 0;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  v_k := public.cm_kiosk_lock(p_kiosk);
  SELECT * INTO v_row FROM public.cm_exchanges WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:EXCHANGE_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, v_row.kiosk_id);
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'CM:RECORD_VOIDED:'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN
    SELECT product_id, zone, qty_taken FROM public.cm_exchange_items
    WHERE exchange_id = p_id AND direction = 'given' AND qty_taken > 0
    ORDER BY product_id, zone
  LOOP
    PERFORM public.cm_return_to_zone(p_kiosk, v_row.is_test, r.product_id, r.zone, r.qty_taken,
                                     p_actor, CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END
                                       || ' online exchange void: ' || btrim(p_reason));
    v_back := v_back + r.qty_taken;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_exchanges SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'returned', v_back);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_receive_incoming(p_kiosk UUID, p_client_id UUID, p_shift_id UUID, p_staff_id UUID, p_source TEXT, p_event_id UUID, p_note TEXT, p_photo_path TEXT, p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_shift public.cm_shifts;
  v_existing RECORD;
  v_test BOOLEAN;
  v_staff_name TEXT;
  v_event_name TEXT;
  v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_label TEXT;
  v_total INT;
  v_id UUID;
  r RECORD;
BEGIN
  v_k := public.cm_kiosk_lock(p_kiosk);

  SELECT id, total_pairs, kiosk_id INTO v_existing FROM public.cm_incoming WHERE client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_existing.kiosk_id);
    RETURN jsonb_build_object('incoming_id', v_existing.id, 'total_pairs', v_existing.total_pairs, 'duplicate', true);
  END IF;

  -- Open shift of this kiosk, PT on it, same mode (raises NO_OPEN_SHIFT / NOT_ON_SHIFT / MODE_MISMATCH / KIOSK_MISMATCH).
  v_shift := public.cm_open_shift_of(p_kiosk, p_shift_id, p_staff_id);
  v_test := v_shift.is_test;
  IF NOT v_test AND v_k.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.cm_handover_tokens t
    WHERE t.shift_id = p_shift_id AND t.used_at IS NULL AND t.cancelled_at IS NULL AND t.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'CM:HANDOVER_PENDING:';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('event', 'office', 'other') THEN RAISE EXCEPTION 'CM:BAD_SOURCE:'; END IF;
  IF p_source <> 'event' AND p_event_id IS NOT NULL THEN RAISE EXCEPTION 'CM:BAD_SOURCE:'; END IF;
  IF p_source = 'other' AND v_note IS NULL THEN RAISE EXCEPTION 'CM:NOTE_REQUIRED:'; END IF;
  IF p_source = 'event' AND p_event_id IS NOT NULL THEN
    -- Read for the label only (name). No event stock is read or changed.
    SELECT name INTO v_event_name FROM public.events WHERE id = p_event_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:EVENT_NOT_FOUND:'; END IF;
  END IF;

  IF jsonb_typeof(COALESCE(p_items, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'CM:INCOMING_EMPTY:';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) i
    WHERE (i->>'product_id') IS NULL OR COALESCE((i->>'qty')::int, 0) <= 0 OR (i->>'qty')::int > 99999
  ) THEN
    RAISE EXCEPTION 'CM:BAD_QTY:';
  END IF;

  -- Every SKU must be on this kiosk's list (active zone row in this mode, active, eligible).
  FOR r IN SELECT DISTINCT (i->>'product_id')::uuid AS product_id FROM jsonb_array_elements(p_items) i LOOP
    IF v_test THEN
      PERFORM 1 FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.kiosk_id = p_kiosk AND z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    ELSE
      PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.kiosk_id = p_kiosk AND z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;
  END LOOP;

  SELECT SUM((i->>'qty')::int)::int INTO v_total FROM jsonb_array_elements(p_items) i;
  SELECT name INTO v_staff_name FROM public.cm_staff WHERE id = p_staff_id;

  v_label := CASE p_source
    WHEN 'office' THEN 'Office'
    WHEN 'other' THEN 'Other: ' || v_note
    ELSE CASE WHEN v_event_name IS NOT NULL THEN v_event_name || ' (event)' ELSE 'Past event, not sure which' END
  END;

  -- Header first: the handover trigger fires here, before any stock moves.
  INSERT INTO public.cm_incoming (kiosk_id, client_id, shift_id, staff_id, business_day, mode, source, event_id, event_name,
                                  note, photo_path, total_pairs)
  VALUES (p_kiosk, p_client_id, p_shift_id, p_staff_id, v_shift.business_day, CASE WHEN v_test THEN 'test' ELSE 'real' END,
          p_source, p_event_id, v_event_name, v_note, NULLIF(btrim(COALESCE(p_photo_path, '')), ''), v_total)
  RETURNING id INTO v_id;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN
    SELECT p.id AS product_id, p.sku, p.name, SUM((i->>'qty')::int)::int AS qty
    FROM jsonb_array_elements(p_items) i JOIN public.products p ON p.id = (i->>'product_id')::uuid
    GROUP BY p.id, p.sku, p.name
    ORDER BY p.id
  LOOP
    INSERT INTO public.cm_incoming_items (incoming_id, product_id, sku, name, qty)
    VALUES (v_id, r.product_id, r.sku, r.name, r.qty);
    -- BACK zone + (real only) the location total and the ledger row NULL -> kiosk.
    PERFORM public.cm_return_to_zone(p_kiosk, v_test, r.product_id, 'back', r.qty, NULL,
                                     CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END
                                       || ' restock count (' || v_label || ') — ' || COALESCE(v_staff_name, 'PT'));
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  RETURN jsonb_build_object('incoming_id', v_id, 'total_pairs', v_total, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_void_incoming(p_kiosk UUID, p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_row public.cm_incoming;
  v_test BOOLEAN;
  v_have INT;
  r RECORD;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  v_k := public.cm_kiosk_lock(p_kiosk);
  SELECT * INTO v_row FROM public.cm_incoming WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:INCOMING_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, v_row.kiosk_id);
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'CM:RECORD_VOIDED:'; END IF;
  v_test := v_row.mode = 'test';

  -- Check every line first (rows locked), so nothing moves unless all of it can.
  FOR r IN SELECT product_id, sku, qty FROM public.cm_incoming_items WHERE incoming_id = p_id ORDER BY product_id LOOP
    IF v_test THEN
      SELECT back_qty INTO v_have FROM public.cm_test_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    ELSE
      SELECT back_qty INTO v_have FROM public.cm_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    END IF;
    IF COALESCE(v_have, 0) < r.qty THEN
      -- Admin-facing only (never sent to a PT): names the SKU and the figures.
      RAISE EXCEPTION 'CM:INCOMING_BACK_SHORT:%:%:%', r.sku, COALESCE(v_have, 0), r.qty;
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN SELECT product_id, qty FROM public.cm_incoming_items WHERE incoming_id = p_id ORDER BY product_id LOOP
    IF v_test THEN
      UPDATE public.cm_test_stock_zones SET back_qty = back_qty - r.qty, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = back_qty - r.qty, updated_at = now() WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
      UPDATE public.location_stock SET quantity = quantity - r.qty, updated_at = now()
      WHERE location_id = v_k.location_id AND product_id = r.product_id;
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      VALUES (r.product_id, r.qty, v_k.location_id, NULL,
              CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END || ' restock count void: ' || btrim(p_reason), p_actor);
    END IF;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_incoming SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'removed', v_row.total_pairs);
END;
$$;

-- 6.6 Parked sync items ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cm_park_item(p_kiosk UUID, p_client_id UUID, p_kind TEXT, p_payload JSONB, p_summary TEXT, p_staff_id UUID, p_original_shift_id UUID, p_refusal_code TEXT, p_refusal_message TEXT, p_device_label TEXT, p_made_at TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_prev RECORD;
  v_shift public.cm_shifts;
  v_staff_test BOOLEAN;
  v_test BOOLEAN;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cm_kiosks WHERE id = p_kiosk) THEN RAISE EXCEPTION 'CM:KIOSK_UNKNOWN:'; END IF;
  SELECT id, kiosk_id INTO v_prev FROM public.cm_parked_items WHERE client_id = p_client_id;
  IF FOUND THEN
    PERFORM public.cm_kiosk_check(p_kiosk, v_prev.kiosk_id);
    RETURN jsonb_build_object('id', v_prev.id, 'duplicate', true);
  END IF;

  IF p_kind NOT IN ('sale', 'void', 'refill', 'writeoff', 'exchange', 'end_shift', 'incoming') THEN
    RAISE EXCEPTION 'CM:PARKED_BAD_KIND:';
  END IF;
  IF p_refusal_code NOT IN ('NO_OPEN_SHIFT', 'NOT_ON_SHIFT', 'MODE_MISMATCH') THEN
    RAISE EXCEPTION 'CM:PARKED_BAD_KIND:';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RAISE EXCEPTION 'CM:PARKED_BAD_KIND:'; END IF;

  SELECT is_test INTO v_staff_test FROM public.cm_staff WHERE id = p_staff_id;
  IF p_original_shift_id IS NOT NULL THEN
    SELECT * INTO v_shift FROM public.cm_shifts WHERE id = p_original_shift_id;
    -- An item made on another kiosk's shift is never parked here.
    IF v_shift.id IS NOT NULL THEN PERFORM public.cm_kiosk_check(p_kiosk, v_shift.kiosk_id); END IF;
  END IF;

  -- Still sendable: shift open, PT on it, same mode. Then it syncs normally; never park it.
  IF v_shift.id IS NOT NULL AND v_shift.status = 'open'
     AND EXISTS (SELECT 1 FROM public.cm_shift_staff
                 WHERE shift_id = v_shift.id AND staff_id = p_staff_id AND left_at IS NULL)
     AND v_staff_test IS NOT DISTINCT FROM v_shift.is_test THEN
    RAISE EXCEPTION 'CM:STILL_SENDABLE:';
  END IF;

  -- The mode it was made in: its shift's, else (shift wiped by Reset test data) its PT's.
  v_test := COALESCE(v_shift.is_test, v_staff_test, false);

  INSERT INTO public.cm_parked_items (kiosk_id, client_id, kind, payload, summary, staff_id, original_shift_id,
                                      refusal_code, refusal_message, device_label, is_test, made_at)
  VALUES (p_kiosk, p_client_id, p_kind, p_payload, COALESCE(p_summary, ''),
          CASE WHEN v_staff_test IS NULL THEN NULL ELSE p_staff_id END,
          p_original_shift_id, p_refusal_code, COALESCE(p_refusal_message, ''),
          NULLIF(btrim(COALESCE(p_device_label, '')), ''), v_test, COALESCE(p_made_at, now()))
  ON CONFLICT (client_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.cm_parked_items WHERE client_id = p_client_id;
    RETURN jsonb_build_object('id', v_id, 'duplicate', true);
  END IF;
  RETURN jsonb_build_object('id', v_id, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_resolve_parked(p_kiosk UUID, p_actor UUID, p_id UUID, p_action TEXT, p_note TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row public.cm_parked_items;
  v_shift public.cm_shifts;
  v_loc UUID;
  v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_p JSONB;
  v_result JSONB;
  v_sale_shift UUID;
  v_xid BIGINT := (pg_current_xact_id()::text::bigint % 4294967296);
BEGIN
  IF p_action NOT IN ('apply', 'discard') THEN RAISE EXCEPTION 'CM:PARKED_BAD_ACTION:'; END IF;
  SELECT * INTO v_row FROM public.cm_parked_items WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PARKED_NOT_FOUND:'; END IF;
  PERFORM public.cm_kiosk_check(p_kiosk, v_row.kiosk_id);
  IF v_row.status <> 'parked' THEN RAISE EXCEPTION 'CM:PARKED_RESOLVED:%', v_row.status; END IF;
  SELECT location_id INTO v_loc FROM public.cm_kiosks WHERE id = p_kiosk;

  IF p_action = 'discard' THEN
    IF length(regexp_replace(COALESCE(v_note, ''), '[^[:alpha:]]', '', 'g')) < 3 THEN
      RAISE EXCEPTION 'CM:PARKED_NOTE_REQUIRED:';
    END IF;
    UPDATE public.cm_parked_items
    SET status = 'discarded', resolved_by = p_actor, resolved_at = now(), resolve_note = v_note
    WHERE id = p_id;
    RETURN jsonb_build_object('ok', true, 'status', 'discarded');
  END IF;

  -- apply: onto this kiosk's open shift of the same mode.
  IF v_row.kind IN ('sale', 'end_shift') THEN RAISE EXCEPTION 'CM:PARKED_NOT_APPLICABLE:%', v_row.kind; END IF;
  IF v_row.staff_id IS NULL THEN RAISE EXCEPTION 'CM:PARKED_NO_STAFF:'; END IF;

  SELECT * INTO v_shift FROM public.cm_shifts
  WHERE kiosk_id = p_kiosk AND status = 'open' AND is_test = v_row.is_test
  ORDER BY started_at DESC LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PARKED_NO_SHIFT:%', CASE WHEN v_row.is_test THEN 'test' ELSE 'real' END; END IF;

  v_p := v_row.payload;
  PERFORM set_config('xcms.cm_parked_apply', v_shift.id::text, true);

  IF v_row.kind = 'refill' THEN
    v_result := public.cm_refill(p_kiosk, v_row.client_id, v_shift.id, v_row.staff_id, v_p->'items');
  ELSIF v_row.kind = 'writeoff' THEN
    v_result := public.cm_record_writeoff(
      p_kiosk, v_row.client_id, v_shift.id, v_row.staff_id,
      (v_p->>'product_id')::uuid, (v_p->>'qty')::int, v_p->>'zone', v_p->>'reason',
      v_p->>'note', v_p->>'photo_path', COALESCE((v_p->>'offline')::boolean, true));
  ELSIF v_row.kind = 'exchange' THEN
    v_result := public.cm_record_exchange(
      p_kiosk, v_row.client_id, v_shift.id, v_row.staff_id,
      v_p->>'customer_name', v_p->>'customer_phone', v_p->>'note', v_p->>'photo_path',
      v_p->'returned', v_p->'given', COALESCE((v_p->>'offline')::boolean, true));
  ELSIF v_row.kind = 'void' THEN
    SELECT shift_id INTO v_sale_shift FROM public.cm_sales WHERE id = (v_p->>'sale_id')::uuid;
    IF v_sale_shift IS DISTINCT FROM v_shift.id THEN RAISE EXCEPTION 'CM:PARKED_VOID_CLOSED:'; END IF;
    v_result := public.cm_void_sale(p_kiosk, v_row.client_id, (v_p->>'sale_id')::uuid, v_shift.id, v_row.staff_id, v_p->>'reason');
  ELSIF v_row.kind = 'incoming' THEN
    v_result := public.cm_receive_incoming(
      p_kiosk, v_row.client_id, v_shift.id, v_row.staff_id, v_p->>'source', NULLIF(v_p->>'event_id', '')::uuid,
      v_p->>'note', v_p->>'photo_path', v_p->'items');
  END IF;

  PERFORM set_config('xcms.cm_parked_apply', '', true);

  -- The ledger rows this transaction wrote (real mode only; test mode writes none).
  UPDATE public.stock_transfers
  SET reason = 'Parked item applied: ' || reason, created_by = p_actor
  WHERE created_at = now()
    AND (xmin::text::bigint) = v_xid
    AND (from_location_id = v_loc OR to_location_id = v_loc)
    AND reason NOT LIKE 'Parked item applied: %';

  UPDATE public.cm_parked_items
  SET status = 'applied', resolved_by = p_actor, resolved_at = now(), resolve_note = v_note, applied_shift_id = v_shift.id
  WHERE id = p_id;

  RETURN jsonb_build_object('ok', true, 'status', 'applied', 'shift_id', v_shift.id,
                            'duplicate', COALESCE((v_result->>'duplicate')::boolean, false));
END;
$$;

-- 6.7 Go-live opening count (per kiosk, runs once per kiosk) ------------------------

CREATE OR REPLACE FUNCTION public.cm_confirm_opening_apply(p_kiosk UUID, p_actor UUID, p_staff UUID, p_rows JSONB, p_listed_only BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_k public.cm_kiosks;
  v_active INT;
  r RECORD;
  v_old_display INT;
  v_old_back INT;
  v_old_total INT;
  v_new_total INT;
  v_elig BOOLEAN;
  v_listed BOOLEAN;
  v_count INT := 0;
  v_now TIMESTAMPTZ := now();
  v_label TEXT;
BEGIN
  IF (p_actor IS NULL) = (p_staff IS NULL) THEN RAISE EXCEPTION 'CM:BAD_ACTOR:'; END IF;

  v_k := public.cm_kiosk_lock(p_kiosk);
  IF v_k.baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:'; END IF;
  v_label := CASE WHEN v_k.code = 'cm' THEN 'CM' ELSE v_k.name END;

  IF (SELECT COUNT(*) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i)
     <> (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i) THEN
    RAISE EXCEPTION 'CM:DUPLICATE_SKU:opening';
  END IF;

  -- Every SKU on this kiosk's list must be in the count.
  SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
  WHERE z.kiosk_id = p_kiosk AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i WHERE (i->>'product_id')::uuid = z.product_id);
  IF v_active > 0 THEN RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:opening'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, (i->>'display')::int AS display, (i->>'back')::int AS back
    FROM jsonb_array_elements(p_rows) i
    ORDER BY 1
  LOOP
    IF r.display IS NULL OR r.back IS NULL OR r.display < 0 OR r.back < 0 THEN
      RAISE EXCEPTION 'CM:BAD_COUNT:%', r.product_id;
    END IF;

    SELECT public.cm_is_eligible(p.name, p.sku) AND p.is_active INTO v_elig
    FROM public.products p WHERE p.id = r.product_id;
    IF NOT COALESCE(v_elig, false) THEN RAISE EXCEPTION 'CM:NOT_ELIGIBLE:%', r.product_id; END IF;

    v_old_display := NULL; v_old_back := NULL; v_listed := NULL; v_old_total := NULL;
    SELECT display_qty, back_qty, active INTO v_old_display, v_old_back, v_listed
    FROM public.cm_stock_zones WHERE kiosk_id = p_kiosk AND product_id = r.product_id FOR UPDATE;
    IF p_listed_only AND NOT COALESCE(v_listed, false) THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;
    v_old_display := COALESCE(v_old_display, 0);
    v_old_back := COALESCE(v_old_back, 0);
    SELECT quantity INTO v_old_total FROM public.location_stock
    WHERE location_id = v_k.location_id AND product_id = r.product_id;
    v_old_total := COALESCE(v_old_total, 0);
    v_new_total := r.display + r.back;

    INSERT INTO public.cm_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active)
    VALUES (p_kiosk, r.product_id, r.display, r.back, v_k.default_par, true)
    ON CONFLICT (kiosk_id, product_id) DO UPDATE
      SET display_qty = EXCLUDED.display_qty, back_qty = EXCLUDED.back_qty, active = true, updated_at = now();

    INSERT INTO public.location_stock (location_id, product_id, quantity)
    VALUES (v_k.location_id, r.product_id, v_new_total)
    ON CONFLICT (location_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now();

    IF r.display <> v_old_display THEN
      INSERT INTO public.cm_adjustments (kiosk_id, product_id, zone, delta, kind, reason, actor_id, staff_id)
      VALUES (p_kiosk, r.product_id, 'display', r.display - v_old_display, 'opening',
              'Opening count: display ' || v_old_display || ' → ' || r.display, p_actor, p_staff);
    END IF;
    IF r.back <> v_old_back THEN
      INSERT INTO public.cm_adjustments (kiosk_id, product_id, zone, delta, kind, reason, actor_id, staff_id)
      VALUES (p_kiosk, r.product_id, 'back', r.back - v_old_back, 'opening',
              'Opening count: back ' || v_old_back || ' → ' || r.back, p_actor, p_staff);
    END IF;
    IF v_new_total <> v_old_total THEN
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      SELECT r.product_id, ABS(v_new_total - v_old_total),
             CASE WHEN v_new_total < v_old_total THEN v_k.location_id END,
             CASE WHEN v_new_total > v_old_total THEN v_k.location_id END,
             v_label || CASE WHEN p_staff IS NOT NULL THEN ' opening count adjustment (till)' ELSE ' opening count adjustment' END,
             p_actor;
    END IF;

    -- The permanent per-SKU record: what was confirmed and what XCMS held before.
    -- A PT's own counted_by_staff / counted_at stay as they were; the admin path stamps itself.
    INSERT INTO public.cm_opening_draft_lines AS d
      (kiosk_id, product_id, display, back, counted_by_staff, counted_by_user, counted_at, updated_at, confirmed_at, prev_display, prev_back, prev_total)
    VALUES (p_kiosk, r.product_id, r.display, r.back, p_staff, p_actor, v_now, v_now, v_now, v_old_display, v_old_back, v_old_total)
    ON CONFLICT (kiosk_id, product_id) DO UPDATE SET
      display = EXCLUDED.display, back = EXCLUDED.back,
      counted_by_staff = CASE WHEN p_actor IS NOT NULL THEN NULL ELSE COALESCE(d.counted_by_staff, EXCLUDED.counted_by_staff) END,
      counted_by_user = p_actor,
      counted_at = CASE WHEN p_actor IS NOT NULL OR d.counted_at IS NULL THEN v_now ELSE d.counted_at END,
      updated_at = v_now, confirmed_at = v_now,
      prev_display = EXCLUDED.prev_display, prev_back = EXCLUDED.prev_back, prev_total = EXCLUDED.prev_total;

    v_count := v_count + 1;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  -- Draft lines for SKUs that were not part of the confirmed count are dropped (none for the till:
  -- it sends exactly its draft). Confirmed lines stay as the record.
  DELETE FROM public.cm_opening_draft_lines WHERE kiosk_id = p_kiosk AND confirmed_at IS NULL;

  UPDATE public.cm_kiosks
  SET baseline_at = v_now, baseline_by_staff = p_staff, baseline_by_user = p_actor, updated_at = now()
  WHERE id = p_kiosk;
  RETURN jsonb_build_object('ok', true, 'skus', v_count, 'baseline_at', v_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_confirm_opening(p_kiosk UUID, p_actor UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'CM:BAD_ACTOR:'; END IF;
  RETURN public.cm_confirm_opening_apply(p_kiosk, p_actor, NULL, p_rows, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_confirm_opening_by_staff(p_kiosk UUID, p_staff UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_staff RECORD;
BEGIN
  SELECT id, active, is_test INTO v_staff FROM public.cm_staff WHERE id = p_staff;
  IF v_staff.id IS NULL OR NOT v_staff.active THEN RAISE EXCEPTION 'CM:STAFF_INACTIVE:'; END IF;
  IF v_staff.is_test THEN RAISE EXCEPTION 'CM:MODE_MISMATCH:'; END IF;
  RETURN public.cm_confirm_opening_apply(p_kiosk, NULL, p_staff, p_rows, true);
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_opening_save_draft(p_kiosk UUID, p_staff UUID, p_lines JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_staff RECORD;
  v_k public.cm_kiosks;
  r RECORD;
  v_listed BOOLEAN;
  v_saved INT := 0;
BEGIN
  SELECT id, active, is_test INTO v_staff FROM public.cm_staff WHERE id = p_staff;
  IF v_staff.id IS NULL OR NOT v_staff.active THEN RAISE EXCEPTION 'CM:STAFF_INACTIVE:'; END IF;
  -- Shares the lock the confirm takes, so a save and a confirm never interleave.
  SELECT * INTO v_k FROM public.cm_kiosks WHERE id = p_kiosk FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:KIOSK_UNKNOWN:'; END IF;
  IF NOT v_staff.is_test AND v_k.baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:'; END IF;
  IF v_staff.is_test AND v_k.test_baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:test'; END IF;
  IF jsonb_typeof(COALESCE(p_lines, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_lines) > 1000 THEN
    RAISE EXCEPTION 'CM:BAD_COUNT:lines';
  END IF;

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id,
           CASE WHEN i ? 'display' AND jsonb_typeof(i->'display') = 'number' THEN (i->>'display')::int END AS display,
           CASE WHEN i ? 'back' AND jsonb_typeof(i->'back') = 'number' THEN (i->>'back')::int END AS back
    FROM jsonb_array_elements(p_lines) i
  LOOP
    IF (r.display IS NOT NULL AND r.display < 0) OR (r.back IS NOT NULL AND r.back < 0) THEN
      RAISE EXCEPTION 'CM:BAD_COUNT:%', r.product_id;
    END IF;
    v_listed := NULL;
    IF v_staff.is_test THEN
      SELECT z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) INTO v_listed
      FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.kiosk_id = p_kiosk AND z.product_id = r.product_id;
    ELSE
      SELECT z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) INTO v_listed
      FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.kiosk_id = p_kiosk AND z.product_id = r.product_id;
    END IF;
    IF NOT COALESCE(v_listed, false) THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

    IF v_staff.is_test THEN
      IF r.display IS NULL AND r.back IS NULL THEN
        DELETE FROM public.cm_test_opening_draft_lines WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
      ELSE
        INSERT INTO public.cm_test_opening_draft_lines AS d (kiosk_id, product_id, display, back, counted_by_staff, counted_at, updated_at)
        VALUES (p_kiosk, r.product_id, r.display, r.back, p_staff, now(), now())
        ON CONFLICT (kiosk_id, product_id) DO UPDATE SET
          display = EXCLUDED.display, back = EXCLUDED.back, updated_at = now(),
          counted_by_staff = CASE WHEN d.display IS NOT DISTINCT FROM EXCLUDED.display AND d.back IS NOT DISTINCT FROM EXCLUDED.back THEN d.counted_by_staff ELSE EXCLUDED.counted_by_staff END,
          counted_at = CASE WHEN d.display IS NOT DISTINCT FROM EXCLUDED.display AND d.back IS NOT DISTINCT FROM EXCLUDED.back THEN d.counted_at ELSE now() END;
      END IF;
    ELSE
      IF r.display IS NULL AND r.back IS NULL THEN
        DELETE FROM public.cm_opening_draft_lines WHERE kiosk_id = p_kiosk AND product_id = r.product_id AND confirmed_at IS NULL;
      ELSE
        INSERT INTO public.cm_opening_draft_lines AS d (kiosk_id, product_id, display, back, counted_by_staff, counted_at, updated_at)
        VALUES (p_kiosk, r.product_id, r.display, r.back, p_staff, now(), now())
        ON CONFLICT (kiosk_id, product_id) DO UPDATE SET
          display = EXCLUDED.display, back = EXCLUDED.back, updated_at = now(),
          counted_by_staff = CASE WHEN d.display IS NOT DISTINCT FROM EXCLUDED.display AND d.back IS NOT DISTINCT FROM EXCLUDED.back THEN d.counted_by_staff ELSE EXCLUDED.counted_by_staff END,
          counted_at = CASE WHEN d.display IS NOT DISTINCT FROM EXCLUDED.display AND d.back IS NOT DISTINCT FROM EXCLUDED.back THEN d.counted_at ELSE now() END;
      END IF;
    END IF;
    v_saved := v_saved + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'saved', v_saved, 'saved_at', now());
END;
$$;

CREATE OR REPLACE FUNCTION public.cm_test_confirm_opening(p_kiosk UUID, p_staff UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_staff RECORD;
  v_k public.cm_kiosks;
  v_missing INT;
  r RECORD;
  v_listed BOOLEAN;
  v_count INT := 0;
  v_now TIMESTAMPTZ := now();
BEGIN
  SELECT id, active, is_test INTO v_staff FROM public.cm_staff WHERE id = p_staff;
  IF v_staff.id IS NULL OR NOT v_staff.active THEN RAISE EXCEPTION 'CM:STAFF_INACTIVE:'; END IF;
  IF NOT v_staff.is_test THEN RAISE EXCEPTION 'CM:MODE_MISMATCH:'; END IF;

  v_k := public.cm_kiosk_lock(p_kiosk);
  IF v_k.test_baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:test'; END IF;

  IF (SELECT COUNT(*) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i)
     <> (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i) THEN
    RAISE EXCEPTION 'CM:DUPLICATE_SKU:opening';
  END IF;
  SELECT COUNT(*) INTO v_missing FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
  WHERE z.kiosk_id = p_kiosk AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i WHERE (i->>'product_id')::uuid = z.product_id);
  IF v_missing > 0 THEN RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:opening'; END IF;

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, (i->>'display')::int AS display, (i->>'back')::int AS back
    FROM jsonb_array_elements(p_rows) i ORDER BY 1
  LOOP
    IF r.display IS NULL OR r.back IS NULL OR r.display < 0 OR r.back < 0 THEN
      RAISE EXCEPTION 'CM:BAD_COUNT:%', r.product_id;
    END IF;
    v_listed := NULL;
    SELECT z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) INTO v_listed
    FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.kiosk_id = p_kiosk AND z.product_id = r.product_id FOR UPDATE OF z;
    IF NOT COALESCE(v_listed, false) THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;
    UPDATE public.cm_test_stock_zones SET display_qty = r.display, back_qty = r.back, updated_at = now()
    WHERE kiosk_id = p_kiosk AND product_id = r.product_id;
    v_count := v_count + 1;
  END LOOP;

  UPDATE public.cm_test_opening_draft_lines SET confirmed_at = v_now WHERE kiosk_id = p_kiosk;
  UPDATE public.cm_kiosks SET test_baseline_at = v_now, test_baseline_by_staff = p_staff, updated_at = now() WHERE id = p_kiosk;
  RETURN jsonb_build_object('ok', true, 'skus', v_count, 'baseline_at', v_now, 'test', true);
END;
$$;

-- Reset test data: ALL kiosks. Each kiosk's sandbox zones are rebuilt from its own live zones.
CREATE OR REPLACE FUNCTION public.cm_test_reset()
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_zones INT;
BEGIN
  DELETE FROM public.cm_parked_items WHERE is_test;
  DELETE FROM public.cm_flags WHERE is_test;
  DELETE FROM public.cm_writeoffs WHERE is_test;
  DELETE FROM public.cm_exchanges WHERE is_test;   -- cascades cm_exchange_items
  DELETE FROM public.cm_incoming WHERE mode = 'test';  -- cascades cm_incoming_items
  DELETE FROM public.cm_sales WHERE is_test;       -- cascades cm_sale_items, cm_sale_audit
  DELETE FROM public.cm_refills WHERE is_test;
  DELETE FROM public.cm_handover_tokens WHERE is_test;  -- cascades cm_handover_checks
  DELETE FROM public.cm_shifts WHERE is_test;      -- cascades cm_shift_staff, cm_shift_counts, cm_start_checks
  DELETE FROM public.cm_test_opening_draft_lines WHERE true;
  UPDATE public.cm_kiosks SET test_baseline_at = NULL, test_baseline_by_staff = NULL WHERE true;

  DELETE FROM public.cm_test_stock_zones WHERE true;  -- the API role loads pg_safeupdate, which refuses a DELETE with no WHERE
  INSERT INTO public.cm_test_stock_zones (kiosk_id, product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT kiosk_id, product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- 6.8 PT pay: one week for every kiosk; each line names its kiosk (old callers: Central Market).
CREATE OR REPLACE FUNCTION public.cm_pay_save_week(p_week_start DATE, p_lines JSONB, p_totals JSONB, p_hourly JSONB, p_source_note TEXT, p_fetched_at TIMESTAMPTZ, p_actor UUID, p_kind TEXT)
RETURNS public.cm_pay_weeks
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  w public.cm_pay_weeks;
  v_cm UUID := (SELECT id FROM public.cm_kiosks WHERE code = 'cm');
BEGIN
  IF extract(isodow FROM p_week_start) <> 4 THEN RAISE EXCEPTION 'CM:PAY_NOT_THURSDAY:'; END IF;
  IF p_kind NOT IN ('calculated', 'cron_draft') THEN RAISE EXCEPTION 'CM:PAY_BAD_KIND:'; END IF;

  INSERT INTO public.cm_pay_weeks (week_start, week_end) VALUES (p_week_start, p_week_start + 6)
  ON CONFLICT (week_start) DO NOTHING;
  SELECT * INTO w FROM public.cm_pay_weeks WHERE week_start = p_week_start FOR UPDATE;
  IF w.status = 'approved' THEN RAISE EXCEPTION 'CM:PAY_LOCKED:'; END IF;

  DELETE FROM public.cm_pay_lines WHERE pay_week_id = w.id;
  INSERT INTO public.cm_pay_lines (pay_week_id, kiosk_id, business_day, shift, staff_id, staff_name, hours, sales,
    base_pay, commission, commission_tier, pay, full_day, note)
  SELECT w.id, COALESCE(NULLIF(l->>'kiosk_id', '')::uuid, v_cm),
    (l->>'business_day')::date, l->>'shift', (l->>'staff_id')::uuid, COALESCE(l->>'staff_name', ''),
    (l->>'hours')::numeric, (l->>'sales')::numeric, (l->>'base_pay')::numeric, (l->>'commission')::numeric,
    (l->>'commission_tier')::int, (l->>'pay')::numeric, COALESCE((l->>'full_day')::boolean, false), COALESCE(l->>'note', '')
  FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) AS l;
  IF EXISTS (SELECT 1 FROM public.cm_pay_lines WHERE pay_week_id = w.id AND (business_day < w.week_start OR business_day > w.week_end)) THEN
    RAISE EXCEPTION 'CM:PAY_LINE_OUTSIDE_WEEK:';
  END IF;

  UPDATE public.cm_pay_weeks SET
    totals = COALESCE(p_totals, '{}'::jsonb), hourly_sales = COALESCE(p_hourly, '[]'::jsonb),
    sales_source_note = COALESCE(p_source_note, ''), sales_fetched_at = p_fetched_at,
    calculated_at = now(), calculated_by = p_actor, updated_at = now()
  WHERE id = w.id RETURNING * INTO w;

  INSERT INTO public.cm_pay_week_events (pay_week_id, kind, actor, detail)
  VALUES (w.id, p_kind, p_actor, jsonb_build_object('lines', jsonb_array_length(COALESCE(p_lines, '[]'::jsonb)),
    'total_pay', p_totals->'total_pay', 'total_sales', p_totals->'total_sales'));
  RETURN w;
END;
$$;

-- 6.9 Xocks Card sale (shared by every kiosk): the voucher and the sale in one transaction.
-- redeemed_channel stays 'cm' (the kiosk till); the sale row carries its kiosk.
CREATE OR REPLACE FUNCTION public.crm_record_cm_sale(p_kiosk UUID, p_voucher_code TEXT, p_client_id UUID, p_shift_id UUID, p_staff_id UUID, p_payment TEXT, p_subtotal NUMERIC, p_discount_label TEXT, p_discount_amount NUMERIC, p_total NUMERIC, p_cash_received NUMERIC, p_change NUMERIC, p_items JSONB, p_offline BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v           RECORD;
  v_res       JSONB;
  v_expected  NUMERIC;
  v_now       TIMESTAMPTZ := now();
BEGIN
  -- Lock the voucher first: two tills (or a till and the webhook) cannot both win.
  SELECT * INTO v FROM public.crm_vouchers WHERE code = upper(p_voucher_code) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRM:VOUCHER_NOT_FOUND:'; END IF;

  IF v.redeemed_at IS NOT NULL THEN
    -- Same till retry (same client_id) returns the original sale, with no second deduction.
    IF v.cm_client_id IS NOT DISTINCT FROM p_client_id THEN
      RETURN jsonb_build_object('sale_id', v.cm_sale_id, 'sale_no',
        (SELECT sale_no FROM public.cm_sales WHERE id = v.cm_sale_id),
        'total', v.cm_total, 'duplicate', true, 'voucher_code', v.code);
    END IF;
    RAISE EXCEPTION 'CRM:ALREADY_USED:';
  END IF;
  IF v.shopify_status <> 'active' THEN RAISE EXCEPTION 'CRM:NOT_ACTIVE:'; END IF;
  IF v.expired_at IS NOT NULL OR v_now >= v.valid_until THEN RAISE EXCEPTION 'CRM:EXPIRED:'; END IF;
  IF p_subtotal < v.min_spend THEN RAISE EXCEPTION 'CRM:BELOW_MIN:'; END IF;

  v_expected := round(p_subtotal * v.percent / 100, 2);
  IF p_discount_amount IS DISTINCT FROM v_expected OR p_total IS DISTINCT FROM (p_subtotal - v_expected) THEN
    RAISE EXCEPTION 'CRM:AMOUNT_MISMATCH:';
  END IF;

  -- The kiosk sale path (cm_record_sale, kiosk first): stock off DISPLAY, sale row, items, flags.
  v_res := public.cm_record_sale(
    p_kiosk, p_client_id, p_shift_id, p_staff_id, p_payment, p_subtotal, p_discount_label,
    p_discount_amount, p_total, p_cash_received, p_change, p_items, p_offline
  );
  IF COALESCE((v_res->>'duplicate')::boolean, false) THEN
    RAISE EXCEPTION 'CRM:SALE_EXISTS_WITHOUT_VOUCHER:';
  END IF;

  UPDATE public.crm_vouchers SET
    redeemed_at = v_now, redeemed_channel = 'cm',
    cm_sale_id = (v_res->>'sale_id')::uuid, cm_client_id = p_client_id, cm_shift_id = p_shift_id,
    cm_staff_id = p_staff_id, cm_subtotal = p_subtotal, cm_discount = p_discount_amount, cm_total = p_total,
    deactivate_status = 'pending', deactivate_attempts = 0, deactivate_error = NULL, updated_at = v_now
  WHERE id = v.id;

  RETURN v_res || jsonb_build_object('voucher_code', v.code, 'voucher_percent', v.percent);
END;
$$;

-- 7 ── Grants: service role only ─────────────────────────────────────────────
DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.cm_kiosk_lock(UUID)',
    'public.cm_kiosk_check(UUID, UUID)',
    'public.cm_assert_not_elsewhere(UUID, UUID)',
    'public.cm_open_shift_of(UUID, UUID, UUID)',
    'public.cm_open_shift(UUID, UUID, UUID, NUMERIC)',
    'public.cm_leave_shift(UUID, UUID)',
    'public.cm_take_from_zone(UUID, BOOLEAN, UUID, TEXT, INTEGER, BOOLEAN, TEXT)',
    'public.cm_return_to_zone(UUID, BOOLEAN, UUID, TEXT, INTEGER, UUID, TEXT)',
    'public.cm_location_sync()',
    'public.cm_admin_adjust(UUID, UUID, UUID, TEXT, INTEGER, TEXT)',
    'public.cm_apply_counts(UUID, JSONB, JSONB)',
    'public.cm_handover(UUID, UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN)',
    'public.cm_handover_cash(UUID, UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN, JSONB)',
    'public.cm_handover_start(UUID, TEXT, TEXT, UUID, UUID, JSONB, INTEGER)',
    'public.cm_handover_join(UUID, UUID, UUID, UUID[])',
    'public.cm_handover_submit(UUID, UUID, INTEGER, TEXT, UUID, JSONB, JSONB)',
    'public.cm_handover_mismatch(UUID, UUID, INTEGER, UUID[], BOOLEAN)',
    'public.cm_handover_complete(UUID, UUID, INTEGER, UUID)',
    'public.cm_handover_cancel(UUID, UUID, UUID)',
    'public.cm_record_sale(UUID, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN)',
    'public.cm_void_sale(UUID, UUID, UUID, UUID, UUID, TEXT)',
    'public.cm_refill(UUID, UUID, UUID, UUID, JSONB)',
    'public.cm_record_writeoff(UUID, UUID, UUID, UUID, UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN)',
    'public.cm_void_writeoff(UUID, UUID, UUID, TEXT)',
    'public.cm_record_exchange(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, BOOLEAN)',
    'public.cm_void_exchange(UUID, UUID, UUID, TEXT)',
    'public.cm_receive_incoming(UUID, UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, JSONB)',
    'public.cm_void_incoming(UUID, UUID, UUID, TEXT)',
    'public.cm_park_item(UUID, UUID, TEXT, JSONB, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)',
    'public.cm_resolve_parked(UUID, UUID, UUID, TEXT, TEXT)',
    'public.cm_confirm_opening_apply(UUID, UUID, UUID, JSONB, BOOLEAN)',
    'public.cm_confirm_opening(UUID, UUID, JSONB)',
    'public.cm_confirm_opening_by_staff(UUID, UUID, JSONB)',
    'public.cm_opening_save_draft(UUID, UUID, JSONB)',
    'public.cm_test_confirm_opening(UUID, UUID, JSONB)',
    'public.cm_test_reset()',
    'public.cm_pay_save_week(DATE, JSONB, JSONB, JSONB, TEXT, TIMESTAMPTZ, UUID, TEXT)',
    'public.crm_record_cm_sale(UUID, TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- Two older helpers had no search_path; every cm_ function now pins it (bodies unchanged).
ALTER FUNCTION public.cm_writeoff_reason_label(TEXT) SET search_path = public;
ALTER FUNCTION public.cm_pay_events_guard() SET search_path = public;
