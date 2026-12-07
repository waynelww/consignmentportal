-- Central Market (CM) kiosk module.
--
-- CM is its own module. It shares NOTHING with events except the stock
-- location machinery (location_stock + stock_transfers). It never reads or
-- writes pos_sales, pos_sale_items, pos_staff, pos_staff_pins, event_staff,
-- pos_discounts or event targets, and event reports never read cm_ tables.
--
-- Stock model
--   location_stock (Central Market location) = the total = DISPLAY + BACK.
--   cm_stock_zones.display_qty / back_qty hold the two zones.
--   * Sales come off DISPLAY (and the location total).
--   * Refills move BACK -> DISPLAY (total unchanged).
--   * Office -> CM transfers (existing transferStock) change the location total
--     only; the trigger cm_location_sync puts that change into BACK, so the
--     transfer lands in BACK without any code change to transferStock.
--   * Any other write to the CM location that would take BACK below 0 is refused.
--   * Counts and manual adjustments set the zone(s) and move the total by the
--     same amount, so Display + Back = location total always holds.
--
-- TEST MODE (sandbox)
--   * cm_staff.is_test marks a PT as a test PT. A test PT's shifts, sales, voids,
--     refills and counts are stored with is_test = true.
--   * Test activity works on cm_test_stock_zones, a sandbox copy of cm_stock_zones.
--     It never writes location_stock, stock_transfers, cm_stock_zones, or any real
--     cash/card/QR figure. Test mode needs no go-live baseline.
--   * A test shift and a real shift are independent: one open shift per mode
--     (the unique index is on is_test). Real PTs and test PTs never share a shift,
--     and a handover never crosses modes (CM:MODE_MISMATCH).
--   * cm_test_reset() deletes all test activity and re-copies the real zones into
--     the sandbox. Real data is never touched by it.
--   * Every real report and admin view filters is_test = false.
--
-- Every table: RLS on, no policies, revoked from anon/authenticated. All access
-- goes through /api/cm/* and /api/admin/cm/* with the service role. The SQL
-- functions are executable by service_role only.
--
-- NOT APPLIED. Apply with the Supabase connector after review.

-- 0 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  location_id UUID NOT NULL REFERENCES public.stock_locations(id),
  default_float NUMERIC(10,2) NOT NULL DEFAULT 200 CHECK (default_float >= 0),
  default_par INT NOT NULL DEFAULT 6 CHECK (default_par >= 0),
  -- Set once by the go-live opening count. Real sales, refills and counts are refused until then.
  baseline_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.cm_settings (id, location_id)
VALUES (1, '204fd1da-b517-4651-81ba-58785b373053')
ON CONFLICT (id) DO NOTHING;

-- Staff (CM PTs are separate from event part-timers) + server-only PIN hashes.
-- is_test: a test PT practises in the sandbox (see TEST MODE above).
CREATE TABLE IF NOT EXISTS public.cm_staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  phone TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  is_test BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cm_staff_name ON public.cm_staff (lower(name));

CREATE TABLE IF NOT EXISTS public.cm_staff_pins (
  staff_id UUID PRIMARY KEY REFERENCES public.cm_staff(id) ON DELETE CASCADE,
  pin_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Stock zones per SKU. A row = the SKU is on the CM list (active).
CREATE TABLE IF NOT EXISTS public.cm_stock_zones (
  product_id UUID PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  display_qty INT NOT NULL DEFAULT 0 CHECK (display_qty >= 0),
  back_qty INT NOT NULL DEFAULT 0 CHECK (back_qty >= 0),
  par_display INT NOT NULL DEFAULT 6 CHECK (par_display >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Sandbox zones for test mode: a copy of cm_stock_zones, re-copied by cm_test_reset().
-- Never linked to location_stock.
CREATE TABLE IF NOT EXISTS public.cm_test_stock_zones (
  product_id UUID PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  display_qty INT NOT NULL DEFAULT 0 CHECK (display_qty >= 0),
  back_qty INT NOT NULL DEFAULT 0 CHECK (back_qty >= 0),
  par_display INT NOT NULL DEFAULT 6 CHECK (par_display >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cm_discounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL,
  -- Same rule types as lib/pos/discounts.ts (evaluated there, in the API, before every sale).
  type TEXT NOT NULL CHECK (type IN ('free_cheapest', 'percent', 'free_then_percent', 'bundle_price', 'group_percent', 'addon_free', 'per_pair_off')),
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  active BOOLEAN NOT NULL DEFAULT true,
  sort INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Shifts: one open shift per MODE (real, and test separately).
CREATE TABLE IF NOT EXISTS public.cm_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  end_client_id UUID UNIQUE,
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  business_day DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  first_of_day BOOLEAN NOT NULL,
  opening_float NUMERIC(10,2) NOT NULL CHECK (opening_float >= 0),
  handover_flags UUID[] NOT NULL DEFAULT '{}',
  is_test BOOLEAN NOT NULL DEFAULT false,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  closing_day BOOLEAN NOT NULL DEFAULT false,
  cash_expected NUMERIC(10,2),
  cash_counted NUMERIC(10,2),
  card_expected NUMERIC(10,2),
  card_terminal_total NUMERIC(10,2),
  qr_total NUMERIC(10,2)
);
-- Who worked a shift: the owner (opened it or took the handover) and any helpers
-- (the outgoing PT who stayed on during an overlap). A PT acts on a shift only
-- while they have a row with left_at IS NULL. Every sale, void and refill is
-- stamped with the acting PT's staff_id; variance lists all of these PTs.
CREATE TABLE IF NOT EXISTS public.cm_shift_staff (
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id) ON DELETE CASCADE,
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'helper')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at TIMESTAMPTZ,
  PRIMARY KEY (shift_id, staff_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_shift_staff_open ON public.cm_shift_staff (staff_id) WHERE left_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS cm_one_open_shift ON public.cm_shifts (is_test) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_cm_shifts_day ON public.cm_shifts (business_day, started_at);

-- Handover start checks: flagged SKUs and their two-PT recount.
CREATE TABLE IF NOT EXISTS public.cm_start_checks (
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  previous_count INT NOT NULL,
  recount_by_a INT NOT NULL CHECK (recount_by_a >= 0),
  recount_by_b INT NOT NULL CHECK (recount_by_b >= 0),
  second_staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  PRIMARY KEY (shift_id, product_id)
);

-- Blind counts at the end of a shift. variance = counted - expected (generated).
CREATE TABLE IF NOT EXISTS public.cm_shift_counts (
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  zone TEXT NOT NULL CHECK (zone IN ('display', 'back')),
  expected INT NOT NULL,
  counted INT NOT NULL CHECK (counted >= 0),
  first_counted INT,            -- the outgoing PT's blind count, when the incoming PT's recount changed it
  is_test BOOLEAN NOT NULL DEFAULT false,
  variance INT GENERATED ALWAYS AS (counted - expected) STORED,
  PRIMARY KEY (shift_id, product_id, zone)
);

-- Sales, items, voids/audit.
CREATE TABLE IF NOT EXISTS public.cm_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  sale_no INT NOT NULL,
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id),
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  business_day DATE NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT false,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'qr')),
  subtotal NUMERIC(10,2) NOT NULL CHECK (subtotal >= 0),
  discount_label TEXT,
  discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  total NUMERIC(10,2) NOT NULL CHECK (total >= 0),
  cash_received NUMERIC(10,2),
  change NUMERIC(10,2),
  offline BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  void_staff_id UUID REFERENCES public.cm_staff(id),
  void_shift_id UUID REFERENCES public.cm_shifts(id),
  void_client_id UUID UNIQUE,
  UNIQUE (business_day, is_test, sale_no)
);
CREATE INDEX IF NOT EXISTS idx_cm_sales_shift ON public.cm_sales (shift_id);

CREATE TABLE IF NOT EXISTS public.cm_sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.cm_sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('stock', 'patch', 'free_patch')),
  qty INT NOT NULL CHECK (qty > 0),
  stock_qty INT NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  is_pair BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_cm_sale_items_sale ON public.cm_sale_items (sale_id);

CREATE TABLE IF NOT EXISTS public.cm_sale_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.cm_sales(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('void')),
  staff_id UUID REFERENCES public.cm_staff(id),
  shift_id UUID REFERENCES public.cm_shifts(id),
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Refills BACK -> DISPLAY, one row per SKU per batch (client_id = batch id).
CREATE TABLE IF NOT EXISTS public.cm_refills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL,
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id),
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  product_id UUID NOT NULL REFERENCES public.products(id),
  qty INT NOT NULL CHECK (qty > 0),
  is_test BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (client_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_refills_product ON public.cm_refills (product_id, created_at DESC);

-- Manual stock adjustments, opening-count adjustments and recounts. Reason required.
-- Real only: admin adjustments never happen in test mode.
CREATE TABLE IF NOT EXISTS public.cm_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id),
  zone TEXT NOT NULL CHECK (zone IN ('display', 'back')),
  delta INT NOT NULL CHECK (delta <> 0),
  kind TEXT NOT NULL CHECK (kind IN ('manual', 'opening', 'recount')),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  shift_id UUID REFERENCES public.cm_shifts(id),
  staff_id UUID REFERENCES public.cm_staff(id),
  actor_id UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Offline sales that ran past DISPLAY when they synced. Admin reviews these.
CREATE TABLE IF NOT EXISTS public.cm_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.cm_sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  shortfall INT NOT NULL CHECK (shortfall > 0),
  kind TEXT NOT NULL DEFAULT 'display_short_on_sync',
  is_test BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- RLS: on, no policies, no client access.
ALTER TABLE public.cm_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_staff_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_stock_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_test_stock_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_discounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_start_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_shift_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_sale_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_refills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_shift_staff ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_settings, public.cm_staff, public.cm_staff_pins, public.cm_stock_zones,
  public.cm_test_stock_zones, public.cm_discounts, public.cm_shifts, public.cm_start_checks, public.cm_shift_counts,
  public.cm_sales, public.cm_sale_items, public.cm_sale_audit, public.cm_refills,
  public.cm_adjustments, public.cm_flags, public.cm_shift_staff FROM anon, authenticated;

-- 1 ─────────────────────────────────────────────────────────────────────────
-- Which products may be CM stock. Collab products (Luwis / We Want Jam / WWJ),
-- Special Patches Series and the Patches SKU are never sold on CM. Their zone
-- row still exists (inactive) so any stock they hold still reconciles.
CREATE OR REPLACE FUNCTION public.cm_is_eligible(p_name TEXT, p_sku TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT NOT (
       COALESCE(p_name, '') ~* '(luwis|we\s*want\s*jam|\mwwj\M)'
    OR split_part(COALESCE(p_name, ''), ' - ', 1) ~* '^\s*special patches series\s*$'
    OR upper(btrim(COALESCE(p_sku, ''))) = 'PATCHES'
  );
$$;

-- Seed: a zone for every row the CM location holds today. Everything starts in
-- BACK (display 0) so the go-live opening count can split it. Runs BEFORE the
-- sync trigger exists, so nothing is doubled.
INSERT INTO public.cm_stock_zones (product_id, display_qty, back_qty, par_display, active)
SELECT ls.product_id, 0, ls.quantity, s.default_par,
       (public.cm_is_eligible(p.name, p.sku) AND p.is_active)
FROM public.location_stock ls
JOIN public.cm_settings s ON s.location_id = ls.location_id
JOIN public.products p ON p.id = ls.product_id
ON CONFLICT (product_id) DO NOTHING;

-- The sandbox starts as a copy of the real zones.
INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active)
SELECT product_id, display_qty, back_qty, par_display, active FROM public.cm_stock_zones
ON CONFLICT (product_id) DO NOTHING;

-- 2 ─────────────────────────────────────────────────────────────────────────
-- Keeps Display + Back = CM location total for changes NOT made by CM code
-- (Office -> CM transfers land in BACK). Covers INSERT, UPDATE and DELETE of a
-- CM location row (DELETE counts as quantity -> 0). Same Back guard for all three:
-- BACK may never go below 0, so moving stock out can never take Display stock.
-- Test mode never writes location_stock, so this trigger never runs for it.
CREATE OR REPLACE FUNCTION public.cm_location_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_cm UUID;
  v_pid UUID := COALESCE(NEW.product_id, OLD.product_id);
  v_loc UUID := COALESCE(NEW.location_id, OLD.location_id);
  v_delta INT := COALESCE(NEW.quantity, 0) - COALESCE(OLD.quantity, 0);
  v_back INT;
BEGIN
  IF current_setting('xcms.cm_internal', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  SELECT location_id INTO v_cm FROM public.cm_settings WHERE id = 1;
  IF v_loc IS DISTINCT FROM v_cm THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- A SKU new to the CM location gets a zone row (real and sandbox). Ineligible
  -- SKUs get one too, inactive, so any stock they hold still reconciles.
  INSERT INTO public.cm_stock_zones (product_id, display_qty, back_qty, par_display, active)
  SELECT v_pid, 0, 0, (SELECT default_par FROM public.cm_settings WHERE id = 1),
         (public.cm_is_eligible(p.name, p.sku) AND p.is_active)
  FROM public.products p WHERE p.id = v_pid
  ON CONFLICT (product_id) DO NOTHING;
  IF v_delta <> 0 THEN
    SELECT back_qty INTO v_back FROM public.cm_stock_zones WHERE product_id = v_pid FOR UPDATE;
    IF v_back + v_delta < 0 THEN
      RAISE EXCEPTION 'CM:BACK_SHORT:%:%', v_pid, GREATEST(0, v_back);
    END IF;
    UPDATE public.cm_stock_zones SET back_qty = back_qty + v_delta, updated_at = now() WHERE product_id = v_pid;
  END IF;

  -- Sandbox row for a SKU new to the CM location: copied AFTER the real change above,
  -- so it starts with the same quantities. Existing sandbox rows are left alone.
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active)
  SELECT product_id, display_qty, back_qty, par_display, active
  FROM public.cm_stock_zones WHERE product_id = v_pid
  ON CONFLICT (product_id) DO NOTHING;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS cm_location_sync ON public.location_stock;
CREATE TRIGGER cm_location_sync
AFTER INSERT OR UPDATE OF quantity OR DELETE ON public.location_stock
FOR EACH ROW EXECUTE FUNCTION public.cm_location_sync();

-- 3 ─────────────────────────────────────────────────────────────────────────
-- The open shift, if p_staff is on it (owner or an active helper) and is in the
-- same mode (real or test). Every PT action (sale, void, refill) goes through here.
CREATE OR REPLACE FUNCTION public.cm_open_shift_of(p_shift UUID, p_staff UUID)
RETURNS public.cm_shifts
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE v_shift public.cm_shifts;
BEGIN
  SELECT * INTO v_shift FROM public.cm_shifts WHERE id = p_shift FOR UPDATE;
  IF NOT FOUND OR v_shift.status <> 'open' THEN
    RAISE EXCEPTION 'CM:NO_OPEN_SHIFT:';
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

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Open a shift when none is open in the PT's mode (the first shift of the day,
-- or the first after a day was closed). The PT enters the opening float. Mid-day
-- changes over go through cm_handover, never here. Test PTs skip the go-live check.
CREATE OR REPLACE FUNCTION public.cm_open_shift(p_client_id UUID, p_staff_id UUID, p_opening_float NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_existing RECORD;
  v_test BOOLEAN;
  v_today DATE := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_first BOOLEAN;
  v_id UUID;
BEGIN
  SELECT id INTO v_existing FROM public.cm_shifts WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('shift_id', v_existing.id, 'duplicate', true);
  END IF;

  SELECT is_test INTO v_test FROM public.cm_staff WHERE id = p_staff_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:INCOMING_UNKNOWN:'; END IF;

  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  IF NOT v_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF EXISTS (SELECT 1 FROM public.cm_shifts WHERE status = 'open' AND is_test = v_test) THEN RAISE EXCEPTION 'CM:SHIFT_OPEN:'; END IF;
  IF p_opening_float IS NULL OR p_opening_float < 0 THEN RAISE EXCEPTION 'CM:FLOAT_REQUIRED:'; END IF;

  v_first := NOT EXISTS (SELECT 1 FROM public.cm_shifts WHERE business_day = v_today AND is_test = v_test);
  INSERT INTO public.cm_shifts (client_id, staff_id, business_day, first_of_day, opening_float, is_test)
  VALUES (p_client_id, p_staff_id, v_today, v_first, p_opening_float, v_test)
  RETURNING id INTO v_id;
  INSERT INTO public.cm_shift_staff (shift_id, staff_id, role) VALUES (v_id, p_staff_id, 'owner');

  RETURN jsonb_build_object('shift_id', v_id, 'duplicate', false, 'first_of_day', v_first,
                            'opening_float', p_opening_float, 'is_test', v_test);
END;
$$;

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Sale. Items: [{product_id, sku, name, kind:'stock'|'patch'|'free_patch', qty, stock_qty, unit_price, is_pair}]
-- Stock comes off DISPLAY. Patches/free patches never touch stock.
-- p_offline = true: never blocked on stock; any shortfall is recorded in cm_flags.
-- Test shifts sell from the sandbox only.
CREATE OR REPLACE FUNCTION public.cm_record_sale(
  p_client_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_payment TEXT,
  p_subtotal NUMERIC,
  p_discount_label TEXT,
  p_discount_amount NUMERIC,
  p_total NUMERIC,
  p_cash_received NUMERIC,
  p_change NUMERIC,
  p_items JSONB,
  p_offline BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_shift public.cm_shifts;
  v_existing RECORD;
  v_sale_id UUID;
  v_sale_no INT;
  r RECORD;
  v_have INT;
  v_take INT;
  v_short INT;
  v_shorts JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;

  SELECT id, sale_no, total INTO v_existing FROM public.cm_sales WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('sale_id', v_existing.id, 'sale_no', v_existing.sale_no,
                              'total', v_existing.total, 'duplicate', true);
  END IF;

  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF p_payment NOT IN ('cash', 'card', 'qr') THEN RAISE EXCEPTION 'CM:BAD_PAYMENT:'; END IF;
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'CM:EMPTY_CART:'; END IF;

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
      SELECT display_qty INTO v_have FROM public.cm_test_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    ELSE
      SELECT display_qty INTO v_have FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    END IF;
    v_have := COALESCE(v_have, 0);
    IF v_have < r.need AND NOT p_offline THEN
      RAISE EXCEPTION 'CM:SHORT_DISPLAY:%:%', r.sku, v_have;
    END IF;
    v_take := LEAST(v_have, r.need);
    v_short := r.need - v_take;
    IF v_take > 0 THEN
      IF v_shift.is_test THEN
        UPDATE public.cm_test_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE product_id = r.product_id;
      ELSE
        UPDATE public.cm_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE product_id = r.product_id;
        UPDATE public.location_stock SET quantity = quantity - v_take, updated_at = now()
        WHERE location_id = v_settings.location_id AND product_id = r.product_id;
        INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
        VALUES (r.product_id, v_take, v_settings.location_id, NULL, 'CM sale (display)', NULL);
      END IF;
    END IF;
    -- Shortfall (offline only) is recorded against the sale once it exists.
    IF v_short > 0 THEN
      v_shorts := v_shorts || jsonb_build_array(jsonb_build_object('product_id', r.product_id, 'shortfall', v_short));
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  SELECT COALESCE(MAX(sale_no), 0) + 1 INTO v_sale_no FROM public.cm_sales
  WHERE business_day = v_shift.business_day AND is_test = v_shift.is_test;

  INSERT INTO public.cm_sales (
    client_id, sale_no, shift_id, staff_id, business_day, is_test, payment_method, subtotal,
    discount_label, discount_amount, total, cash_received, change, offline
  ) VALUES (
    p_client_id, v_sale_no, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, p_payment, p_subtotal,
    p_discount_label, COALESCE(p_discount_amount, 0), p_total, p_cash_received, p_change, COALESCE(p_offline, false)
  ) RETURNING id INTO v_sale_id;

  INSERT INTO public.cm_sale_items (sale_id, product_id, sku, name, kind, qty, stock_qty, unit_price, is_pair)
  SELECT v_sale_id, (i->>'product_id')::uuid, i->>'sku', i->>'name', i->>'kind',
         (i->>'qty')::int,
         CASE WHEN i->>'kind' = 'stock' THEN (i->>'stock_qty')::int ELSE 0 END,
         (i->>'unit_price')::numeric, COALESCE((i->>'is_pair')::boolean, true)
  FROM jsonb_array_elements(p_items) i;

  INSERT INTO public.cm_flags (sale_id, product_id, shortfall, is_test)
  SELECT v_sale_id, (f->>'product_id')::uuid, (f->>'shortfall')::int, v_shift.is_test
  FROM jsonb_array_elements(v_shorts) f;

  RETURN jsonb_build_object('sale_id', v_sale_id, 'sale_no', v_sale_no, 'total', p_total, 'duplicate', false);
END;
$$;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- Void a sale in the OPEN shift (its own shift only). Stock goes back to
-- DISPLAY (only what was actually taken). Reason required; audit row kept.
CREATE OR REPLACE FUNCTION public.cm_void_sale(
  p_client_id UUID,
  p_sale_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_sale public.cm_sales;
  v_shift public.cm_shifts;
  v_settings RECORD;
  r RECORD;
  v_back INT;
  v_short INT;
BEGIN
  SELECT * INTO v_sale FROM public.cm_sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:SALE_NOT_FOUND:'; END IF;
  IF v_sale.voided_at IS NOT NULL THEN
    IF v_sale.void_client_id = p_client_id THEN
      RETURN jsonb_build_object('sale_id', v_sale.id, 'duplicate', true);
    END IF;
    RAISE EXCEPTION 'CM:ALREADY_VOIDED:';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;

  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
  IF v_sale.shift_id <> p_shift_id THEN RAISE EXCEPTION 'CM:VOID_OTHER_SHIFT:'; END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1;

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
        UPDATE public.cm_test_stock_zones SET display_qty = display_qty + v_back, updated_at = now() WHERE product_id = r.product_id;
      ELSE
        UPDATE public.cm_stock_zones SET display_qty = display_qty + v_back, updated_at = now() WHERE product_id = r.product_id;
        UPDATE public.location_stock SET quantity = quantity + v_back, updated_at = now()
        WHERE location_id = v_settings.location_id AND product_id = r.product_id;
        INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
        VALUES (r.product_id, v_back, NULL, v_settings.location_id, 'CM void (display)', NULL);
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

-- 7 ─────────────────────────────────────────────────────────────────────────
-- Refill: BACK -> DISPLAY. Items: [{product_id, qty}]. Stamped with PT + shift.
CREATE OR REPLACE FUNCTION public.cm_refill(
  p_client_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_shift public.cm_shifts;
  r RECORD;
  v_back INT;
  v_sku TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_refills WHERE client_id = p_client_id) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'CM:EMPTY_REFILL:'; END IF;

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, SUM((i->>'qty')::int) AS qty
    FROM jsonb_array_elements(p_items) i
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF r.qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;
    IF v_shift.is_test THEN
      SELECT back_qty INTO v_back FROM public.cm_test_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    ELSE
      SELECT back_qty INTO v_back FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    END IF;
    v_back := COALESCE(v_back, 0);
    IF v_back < r.qty THEN
      SELECT sku INTO v_sku FROM public.products WHERE id = r.product_id;
      RAISE EXCEPTION 'CM:SHORT_BACK:%:%', v_sku, v_back;
    END IF;
    IF v_shift.is_test THEN
      UPDATE public.cm_test_stock_zones
      SET back_qty = back_qty - r.qty, display_qty = display_qty + r.qty, updated_at = now()
      WHERE product_id = r.product_id;
    ELSE
      UPDATE public.cm_stock_zones
      SET back_qty = back_qty - r.qty, display_qty = display_qty + r.qty, updated_at = now()
      WHERE product_id = r.product_id;
    END IF;
    INSERT INTO public.cm_refills (client_id, shift_id, staff_id, product_id, qty, is_test)
    VALUES (p_client_id, p_shift_id, p_staff_id, r.product_id, r.qty, v_shift.is_test);
  END LOOP;

  RETURN jsonb_build_object('duplicate', false);
END;
$$;

-- 8 ─────────────────────────────────────────────────────────────────────────
-- Apply blind counts to the zones (shared by handover and end of day). The mode
-- comes from the shift: a test shift writes the sandbox only, never location_stock
-- or stock_transfers.
-- p_display: [{product_id, counted, first_counted?}] every listed SKU.
-- p_back:    [{product_id, counted}] every listed SKU, end of day only (else []).
-- Variance = counted − expected (zone at this moment).
CREATE OR REPLACE FUNCTION public.cm_apply_counts(p_shift UUID, p_display JSONB, p_back JSONB)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_test BOOLEAN := (SELECT is_test FROM public.cm_shifts WHERE id = p_shift);
  v_loc UUID := (SELECT location_id FROM public.cm_settings WHERE id = 1);
  r RECORD;
  v_expected INT;
  v_delta INT;
BEGIN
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
      WHERE z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
      FOR UPDATE OF z;
      IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

      SELECT CASE WHEN r.zone = 'display' THEN display_qty ELSE back_qty END INTO v_expected
      FROM public.cm_test_stock_zones WHERE product_id = r.product_id;
      INSERT INTO public.cm_shift_counts (shift_id, product_id, zone, expected, counted, first_counted, is_test)
      VALUES (p_shift, r.product_id, r.zone, v_expected, r.counted, COALESCE(r.first_counted, r.counted), true);
      IF r.zone = 'display' THEN
        UPDATE public.cm_test_stock_zones SET display_qty = r.counted, updated_at = now() WHERE product_id = r.product_id;
      ELSE
        UPDATE public.cm_test_stock_zones SET back_qty = r.counted, updated_at = now() WHERE product_id = r.product_id;
      END IF;
    ELSE
      PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
      FOR UPDATE OF z;
      IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

      SELECT CASE WHEN r.zone = 'display' THEN display_qty ELSE back_qty END INTO v_expected
      FROM public.cm_stock_zones WHERE product_id = r.product_id;
      v_delta := r.counted - v_expected;

      INSERT INTO public.cm_shift_counts (shift_id, product_id, zone, expected, counted, first_counted, is_test)
      VALUES (p_shift, r.product_id, r.zone, v_expected, r.counted, COALESCE(r.first_counted, r.counted), false);

      IF r.zone = 'display' THEN
        UPDATE public.cm_stock_zones SET display_qty = r.counted, updated_at = now() WHERE product_id = r.product_id;
      ELSE
        UPDATE public.cm_stock_zones SET back_qty = r.counted, updated_at = now() WHERE product_id = r.product_id;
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
               'CM count variance (' || r.zone || '): shift ' || left(p_shift::text, 8), NULL;
      END IF;
    END IF;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);
END;
$$;

-- Handover: the outgoing PT's blind count closes their shift; the incoming PT
-- agrees or flags SKUs (flagged SKUs are recounted by BOTH: count_a = incoming,
-- count_b = outgoing; they must match, and the agreed count is what is stored).
-- Then the incoming PT owns a new shift, opened with the counted cash as float.
-- The outgoing PT stays on as a helper when p_keep_helper (overlap). Pass a NULL
-- incoming PT for the last shift of the day: back is counted too, no new shift.
-- The incoming PT must be in the same mode as the shift (test handover = test PT).
-- Idempotent on p_client_id (stored as end_client_id on the closed shift and as
-- client_id on the new shift).
CREATE OR REPLACE FUNCTION public.cm_handover(
  p_client_id UUID,
  p_shift_id UUID,
  p_outgoing_staff_id UUID,
  p_incoming_staff_id UUID,
  p_display JSONB,
  p_back JSONB,
  p_cash_counted NUMERIC,
  p_card_terminal NUMERIC,
  p_flags UUID[],
  p_recounts JSONB,
  p_keep_helper BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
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
BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_shifts WHERE end_client_id = p_client_id) THEN
    RETURN jsonb_build_object(
      'shift_id', (SELECT id FROM public.cm_shifts WHERE end_client_id = p_client_id),
      'new_shift_id', (SELECT id FROM public.cm_shifts WHERE client_id = p_client_id),
      'duplicate', true);
  END IF;

  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  v_shift := public.cm_open_shift_of(p_shift_id, p_outgoing_staff_id);
  IF NOT v_shift.is_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;

  IF NOT v_closing THEN
    IF p_incoming_staff_id = p_outgoing_staff_id THEN RAISE EXCEPTION 'CM:SAME_PT:'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.cm_staff WHERE id = p_incoming_staff_id AND active) THEN
      RAISE EXCEPTION 'CM:INCOMING_UNKNOWN:';
    END IF;
    IF (SELECT is_test FROM public.cm_staff WHERE id = p_incoming_staff_id) IS DISTINCT FROM v_shift.is_test THEN
      RAISE EXCEPTION 'CM:MODE_MISMATCH:';
    END IF;
    IF p_back IS NOT NULL AND jsonb_array_length(p_back) > 0 THEN RAISE EXCEPTION 'CM:BACK_ON_HANDOVER:'; END IF;
  END IF;

  IF p_cash_counted IS NULL OR p_cash_counted < 0 THEN RAISE EXCEPTION 'CM:CASH_REQUIRED:'; END IF;
  IF p_card_terminal IS NULL OR p_card_terminal < 0 THEN RAISE EXCEPTION 'CM:CARD_REQUIRED:'; END IF;

  IF v_shift.is_test THEN
    SELECT COUNT(*) INTO v_active FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  ELSE
    SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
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
    INSERT INTO public.cm_shifts (client_id, staff_id, business_day, first_of_day, opening_float, handover_flags, is_test)
    VALUES (p_client_id, p_incoming_staff_id, v_today, false, p_cash_counted, v_flags, v_shift.is_test)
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

-- A helper signing out. Owners cannot leave an open shift (they hand it over).
CREATE OR REPLACE FUNCTION public.cm_leave_shift(p_staff UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.cm_shift_staff m JOIN public.cm_shifts s ON s.id = m.shift_id
    WHERE s.status = 'open' AND m.staff_id = p_staff AND m.role = 'owner' AND m.left_at IS NULL
  ) THEN
    RAISE EXCEPTION 'CM:OWNER_ON_SHIFT:';
  END IF;
  UPDATE public.cm_shift_staff m SET left_at = now()
  FROM public.cm_shifts s
  WHERE m.shift_id = s.id AND s.status = 'open' AND m.staff_id = p_staff AND m.left_at IS NULL;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 9 ─────────────────────────────────────────────────────────────────────────
-- Admin manual adjustment. Reason required. Zone set by delta; location total moves too.
-- Real stock only.
CREATE OR REPLACE FUNCTION public.cm_admin_adjust(
  p_actor UUID,
  p_product_id UUID,
  p_zone TEXT,
  p_delta INT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_current INT;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  IF v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF p_zone NOT IN ('display', 'back') THEN RAISE EXCEPTION 'CM:BAD_ZONE:'; END IF;
  IF p_delta IS NULL OR p_delta = 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;

  SELECT CASE WHEN p_zone = 'display' THEN display_qty ELSE back_qty END INTO v_current
  FROM public.cm_stock_zones WHERE product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product_id; END IF;
  IF v_current + p_delta < 0 THEN RAISE EXCEPTION 'CM:ADJUST_NEGATIVE:%:%', p_zone, v_current; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  IF p_zone = 'display' THEN
    UPDATE public.cm_stock_zones SET display_qty = display_qty + p_delta, updated_at = now() WHERE product_id = p_product_id;
  ELSE
    UPDATE public.cm_stock_zones SET back_qty = back_qty + p_delta, updated_at = now() WHERE product_id = p_product_id;
  END IF;
  INSERT INTO public.location_stock (location_id, product_id, quantity)
  VALUES (v_settings.location_id, p_product_id, GREATEST(0, p_delta))
  ON CONFLICT (location_id, product_id)
  DO UPDATE SET quantity = public.location_stock.quantity + p_delta, updated_at = now();
  PERFORM set_config('xcms.cm_internal', 'off', true);

  INSERT INTO public.cm_adjustments (product_id, zone, delta, kind, reason, actor_id)
  VALUES (p_product_id, p_zone, p_delta, 'manual', btrim(p_reason), p_actor);
  INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
  SELECT p_product_id, ABS(p_delta),
         CASE WHEN p_delta < 0 THEN v_settings.location_id END,
         CASE WHEN p_delta > 0 THEN v_settings.location_id END,
         'CM manual adjustment (' || p_zone || '): ' || btrim(p_reason), p_actor;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 10 ────────────────────────────────────────────────────────────────────────
-- Go-live opening count. p_rows: [{product_id, display, back}] for EVERY active SKU
-- (and any SKU being added). Sets both zones, moves the location total to
-- display + back, logs each difference as an 'opening' adjustment (not a shift
-- variance). Runs ONCE: refused once baseline_at is set.
CREATE OR REPLACE FUNCTION public.cm_confirm_opening(p_actor UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_active INT;
  r RECORD;
  v_old_display INT;
  v_old_back INT;
  v_old_total INT;
  v_new_total INT;
  v_elig BOOLEAN;
  v_count INT := 0;
BEGIN
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  IF v_settings.baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:'; END IF;

  SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  IF (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i) < v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:opening';
  END IF;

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

    SELECT display_qty, back_qty INTO v_old_display, v_old_back FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    v_old_display := COALESCE(v_old_display, 0);
    v_old_back := COALESCE(v_old_back, 0);
    SELECT quantity INTO v_old_total FROM public.location_stock
    WHERE location_id = v_settings.location_id AND product_id = r.product_id;
    v_old_total := COALESCE(v_old_total, 0);
    v_new_total := r.display + r.back;

    INSERT INTO public.cm_stock_zones (product_id, display_qty, back_qty, par_display, active)
    VALUES (r.product_id, r.display, r.back, v_settings.default_par, true)
    ON CONFLICT (product_id) DO UPDATE
      SET display_qty = EXCLUDED.display_qty, back_qty = EXCLUDED.back_qty, active = true, updated_at = now();

    INSERT INTO public.location_stock (location_id, product_id, quantity)
    VALUES (v_settings.location_id, r.product_id, v_new_total)
    ON CONFLICT (location_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now();

    IF r.display <> v_old_display THEN
      INSERT INTO public.cm_adjustments (product_id, zone, delta, kind, reason, actor_id)
      VALUES (r.product_id, 'display', r.display - v_old_display, 'opening',
              'Opening count: display ' || v_old_display || ' → ' || r.display, p_actor);
    END IF;
    IF r.back <> v_old_back THEN
      INSERT INTO public.cm_adjustments (product_id, zone, delta, kind, reason, actor_id)
      VALUES (r.product_id, 'back', r.back - v_old_back, 'opening',
              'Opening count: back ' || v_old_back || ' → ' || r.back, p_actor);
    END IF;
    IF v_new_total <> v_old_total THEN
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      SELECT r.product_id, ABS(v_new_total - v_old_total),
             CASE WHEN v_new_total < v_old_total THEN v_settings.location_id END,
             CASE WHEN v_new_total > v_old_total THEN v_settings.location_id END,
             'CM opening count adjustment', p_actor;
    END IF;
    v_count := v_count + 1;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_settings SET baseline_at = now(), updated_at = now() WHERE id = 1;
  RETURN jsonb_build_object('ok', true, 'skus', v_count);
END;
$$;

-- 11 ───────────────────────────────────────────────────────────────────────
-- TEST MODE reset (admin, after confirming). Deletes ALL test activity (flags, sales
-- with their items and audit rows, refills, shifts with their helpers, counts and
-- start checks) and re-copies the real zones into the sandbox. Real rows, real zones
-- and location_stock are never touched. Test PT accounts are kept.
CREATE OR REPLACE FUNCTION public.cm_test_reset()
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_zones INT;
BEGIN
  DELETE FROM public.cm_flags WHERE is_test;
  DELETE FROM public.cm_sales WHERE is_test;      -- cascades cm_sale_items, cm_sale_audit
  DELETE FROM public.cm_refills WHERE is_test;
  DELETE FROM public.cm_shifts WHERE is_test;     -- cascades cm_shift_staff, cm_shift_counts, cm_start_checks

  DELETE FROM public.cm_test_stock_zones;
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- Functions: service role only.
REVOKE ALL ON FUNCTION public.cm_location_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_open_shift_of(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_open_shift(UUID, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_apply_counts(UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_handover(UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_leave_shift(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_record_sale(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_void_sale(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_refill(UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_admin_adjust(UUID, UUID, TEXT, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_confirm_opening(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_reset() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_open_shift_of(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_open_shift(UUID, UUID, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_apply_counts(UUID, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_handover(UUID, UUID, UUID, UUID, JSONB, JSONB, NUMERIC, NUMERIC, UUID[], JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_leave_shift(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_record_sale(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_void_sale(UUID, UUID, UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_refill(UUID, UUID, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_admin_adjust(UUID, UUID, TEXT, INT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_confirm_opening(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_reset() TO service_role;
