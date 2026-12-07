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
  -- Set once by the go-live opening count. Sales, refills and counts are refused until then.
  baseline_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.cm_settings (id, location_id)
VALUES (1, '204fd1da-b517-4651-81ba-58785b373053')
ON CONFLICT (id) DO NOTHING;

-- Staff (CM PTs are separate from event part-timers) + server-only PIN hashes.
CREATE TABLE IF NOT EXISTS public.cm_staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  phone TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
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

-- Shifts: one open at a time (the kiosk has one till).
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
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  closing_day BOOLEAN NOT NULL DEFAULT false,
  cash_expected NUMERIC(10,2),
  cash_counted NUMERIC(10,2),
  card_expected NUMERIC(10,2),
  card_terminal_total NUMERIC(10,2),
  qr_total NUMERIC(10,2)
);
CREATE UNIQUE INDEX IF NOT EXISTS cm_one_open_shift ON public.cm_shifts (status) WHERE status = 'open';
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
  UNIQUE (business_day, sale_no)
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (client_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_refills_product ON public.cm_refills (product_id, created_at DESC);

-- Manual stock adjustments, opening-count adjustments and recounts. Reason required.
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- RLS: on, no policies, no client access.
ALTER TABLE public.cm_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_staff_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_stock_zones ENABLE ROW LEVEL SECURITY;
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
REVOKE ALL ON public.cm_settings, public.cm_staff, public.cm_staff_pins, public.cm_stock_zones,
  public.cm_discounts, public.cm_shifts, public.cm_start_checks, public.cm_shift_counts,
  public.cm_sales, public.cm_sale_items, public.cm_sale_audit, public.cm_refills,
  public.cm_adjustments, public.cm_flags FROM anon, authenticated;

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

-- 2 ─────────────────────────────────────────────────────────────────────────
-- Keeps Display + Back = CM location total for changes NOT made by CM code
-- (e.g. Office -> CM transfers via transferStock, which land in BACK).
-- CM code sets xcms.cm_internal = 'on' (transaction-local) and does its own
-- zone bookkeeping, so this trigger skips those writes.
CREATE OR REPLACE FUNCTION public.cm_location_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_cm UUID;
  v_delta INT;
  v_back INT;
BEGIN
  IF current_setting('xcms.cm_internal', true) = 'on' THEN
    RETURN NEW;
  END IF;
  SELECT location_id INTO v_cm FROM public.cm_settings WHERE id = 1;
  IF NEW.location_id IS DISTINCT FROM v_cm THEN
    RETURN NEW;
  END IF;
  v_delta := NEW.quantity - COALESCE(OLD.quantity, 0);

  -- A SKU new to the CM location gets a zone row. Ineligible SKUs (collab,
  -- Special Patches, Patches) get one too, inactive, so their stock reconciles.
  INSERT INTO public.cm_stock_zones (product_id, display_qty, back_qty, par_display, active)
  SELECT NEW.product_id, 0, 0, (SELECT default_par FROM public.cm_settings WHERE id = 1),
         (public.cm_is_eligible(p.name, p.sku) AND p.is_active)
  FROM public.products p WHERE p.id = NEW.product_id
  ON CONFLICT (product_id) DO NOTHING;
  IF v_delta = 0 THEN
    RETURN NEW;
  END IF;

  SELECT back_qty INTO v_back FROM public.cm_stock_zones WHERE product_id = NEW.product_id FOR UPDATE;
  IF v_back + v_delta < 0 THEN
    RAISE EXCEPTION 'CM:BACK_SHORT:%:%', NEW.product_id, v_back;
  END IF;
  UPDATE public.cm_stock_zones
  SET back_qty = back_qty + v_delta, updated_at = now()
  WHERE product_id = NEW.product_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cm_location_sync ON public.location_stock;
CREATE TRIGGER cm_location_sync
AFTER INSERT OR UPDATE OF quantity ON public.location_stock
FOR EACH ROW EXECUTE FUNCTION public.cm_location_sync();

-- 3 ─────────────────────────────────────────────────────────────────────────
-- Helpers
CREATE OR REPLACE FUNCTION public.cm_open_shift_of(p_shift UUID, p_staff UUID)
RETURNS public.cm_shifts
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE v_shift public.cm_shifts;
BEGIN
  SELECT * INTO v_shift FROM public.cm_shifts WHERE id = p_shift FOR UPDATE;
  IF NOT FOUND OR v_shift.status <> 'open' OR v_shift.staff_id <> p_staff THEN
    RAISE EXCEPTION 'CM:NO_OPEN_SHIFT:';
  END IF;
  RETURN v_shift;
END;
$$;

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Start shift. Opening shift of the day: p_opening_float is required. Later
-- shifts: the float is the last closed shift's counted cash, and the PT must
-- agree with the previous handover count. p_flags = SKUs disagreed; each one
-- needs p_recounts (two counts, the second PT's). Recounts must match.
-- p_recounts: [{product_id, count_a, count_b, second_staff_id}]
CREATE OR REPLACE FUNCTION public.cm_start_shift(
  p_client_id UUID,
  p_staff_id UUID,
  p_opening_float NUMERIC,
  p_flags UUID[],
  p_recounts JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_existing RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_first BOOLEAN;
  v_float NUMERIC;
  v_shift_id UUID;
  v_prev_id UUID;
  r RECORD;
  v_zone_display INT;
  v_flags UUID[] := COALESCE(p_flags, '{}');
  v_checked INT := 0;
BEGIN
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;

  SELECT id, status INTO v_existing FROM public.cm_shifts WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('shift_id', v_existing.id, 'duplicate', true);
  END IF;

  IF v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF EXISTS (SELECT 1 FROM public.cm_shifts WHERE status = 'open') THEN RAISE EXCEPTION 'CM:SHIFT_OPEN:'; END IF;

  v_first := NOT EXISTS (SELECT 1 FROM public.cm_shifts WHERE business_day = v_today);
  IF v_first THEN
    IF p_opening_float IS NULL OR p_opening_float < 0 THEN RAISE EXCEPTION 'CM:FLOAT_REQUIRED:'; END IF;
    v_float := p_opening_float;
  ELSE
    SELECT id, cash_counted INTO v_prev_id, v_float FROM public.cm_shifts
    WHERE status = 'closed' ORDER BY ended_at DESC LIMIT 1;
    IF v_prev_id IS NULL OR v_float IS NULL THEN RAISE EXCEPTION 'CM:HANDOVER_MISSING:'; END IF;
  END IF;

  -- Recounts must cover exactly the flagged SKUs.
  IF (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_recounts, '[]'::jsonb)) i) <> cardinality(v_flags)
     OR (SELECT COUNT(*) FROM jsonb_array_elements(COALESCE(p_recounts, '[]'::jsonb))) <> cardinality(v_flags) THEN
    RAISE EXCEPTION 'CM:RECOUNT_INCOMPLETE:';
  END IF;

  INSERT INTO public.cm_shifts (client_id, staff_id, business_day, first_of_day, opening_float, handover_flags)
  VALUES (p_client_id, p_staff_id, v_today, v_first, v_float, v_flags)
  RETURNING id INTO v_shift_id;

  PERFORM set_config('xcms.cm_internal', 'on', true);

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id,
           (i->>'count_a')::int AS count_a,
           (i->>'count_b')::int AS count_b,
           (i->>'second_staff_id')::uuid AS second_staff_id
    FROM jsonb_array_elements(COALESCE(p_recounts, '[]'::jsonb)) i
    ORDER BY 1
  LOOP
    IF NOT (r.product_id = ANY (v_flags)) THEN RAISE EXCEPTION 'CM:RECOUNT_NOT_FLAGGED:%', r.product_id; END IF;
    IF r.count_a IS NULL OR r.count_b IS NULL OR r.count_a < 0 OR r.count_a <> r.count_b THEN
      RAISE EXCEPTION 'CM:RECOUNT_MISMATCH:%', r.product_id;
    END IF;
    IF r.second_staff_id = p_staff_id THEN RAISE EXCEPTION 'CM:RECOUNT_SAME_PERSON:'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.cm_staff WHERE id = r.second_staff_id AND active) THEN
      RAISE EXCEPTION 'CM:RECOUNT_SECOND_UNKNOWN:';
    END IF;

    SELECT display_qty INTO v_zone_display FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    v_zone_display := COALESCE(v_zone_display, 0);

    INSERT INTO public.cm_start_checks (shift_id, product_id, previous_count, recount_by_a, recount_by_b, second_staff_id)
    VALUES (v_shift_id, r.product_id, v_zone_display, r.count_a, r.count_b, r.second_staff_id);

    IF r.count_a <> v_zone_display THEN
      INSERT INTO public.cm_stock_zones (product_id, display_qty, back_qty, par_display, active)
      VALUES (r.product_id, r.count_a, 0, v_settings.default_par, true)
      ON CONFLICT (product_id) DO UPDATE SET display_qty = EXCLUDED.display_qty, updated_at = now();
      INSERT INTO public.location_stock (location_id, product_id, quantity)
      VALUES (v_settings.location_id, r.product_id, GREATEST(0, r.count_a - v_zone_display))
      ON CONFLICT (location_id, product_id)
      DO UPDATE SET quantity = public.location_stock.quantity + (r.count_a - v_zone_display), updated_at = now();
      INSERT INTO public.cm_adjustments (product_id, zone, delta, kind, reason, shift_id, staff_id)
      VALUES (r.product_id, 'display', r.count_a - v_zone_display, 'recount',
              'Handover recount (two PTs): ' || v_zone_display || ' → ' || r.count_a, v_shift_id, p_staff_id);
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      SELECT r.product_id, ABS(r.count_a - v_zone_display),
             CASE WHEN r.count_a < v_zone_display THEN v_settings.location_id END,
             CASE WHEN r.count_a > v_zone_display THEN v_settings.location_id END,
             'CM handover recount', NULL;
    END IF;
    v_checked := v_checked + 1;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  RETURN jsonb_build_object('shift_id', v_shift_id, 'duplicate', false, 'opening_float', v_float,
                            'first_of_day', v_first, 'recounted', v_checked);
END;
$$;

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Sale. Items: [{product_id, sku, name, kind:'stock'|'patch'|'free_patch', qty, stock_qty, unit_price, is_pair}]
-- Stock comes off DISPLAY. Patches/free patches never touch stock.
-- p_offline = true: never blocked on stock; any shortfall is recorded in cm_flags.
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

  IF v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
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
    SELECT display_qty INTO v_have FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    v_have := COALESCE(v_have, 0);
    IF v_have < r.need AND NOT p_offline THEN
      RAISE EXCEPTION 'CM:SHORT_DISPLAY:%:%', r.sku, v_have;
    END IF;
    v_take := LEAST(v_have, r.need);
    v_short := r.need - v_take;
    IF v_take > 0 THEN
      UPDATE public.cm_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE product_id = r.product_id;
      UPDATE public.location_stock SET quantity = quantity - v_take, updated_at = now()
      WHERE location_id = v_settings.location_id AND product_id = r.product_id;
    END IF;
    -- Shortfall (offline only) is recorded against the sale once it exists.
    IF v_short > 0 THEN
      v_shorts := v_shorts || jsonb_build_array(jsonb_build_object('product_id', r.product_id, 'shortfall', v_short));
    END IF;
    IF v_take > 0 THEN
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      VALUES (r.product_id, v_take, v_settings.location_id, NULL, 'CM sale (display)', NULL);
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  SELECT COALESCE(MAX(sale_no), 0) + 1 INTO v_sale_no FROM public.cm_sales WHERE business_day = v_shift.business_day;

  INSERT INTO public.cm_sales (
    client_id, sale_no, shift_id, staff_id, business_day, payment_method, subtotal,
    discount_label, discount_amount, total, cash_received, change, offline
  ) VALUES (
    p_client_id, v_sale_no, p_shift_id, p_staff_id, v_shift.business_day, p_payment, p_subtotal,
    p_discount_label, COALESCE(p_discount_amount, 0), p_total, p_cash_received, p_change, COALESCE(p_offline, false)
  ) RETURNING id INTO v_sale_id;

  INSERT INTO public.cm_sale_items (sale_id, product_id, sku, name, kind, qty, stock_qty, unit_price, is_pair)
  SELECT v_sale_id, (i->>'product_id')::uuid, i->>'sku', i->>'name', i->>'kind',
         (i->>'qty')::int,
         CASE WHEN i->>'kind' = 'stock' THEN (i->>'stock_qty')::int ELSE 0 END,
         (i->>'unit_price')::numeric, COALESCE((i->>'is_pair')::boolean, true)
  FROM jsonb_array_elements(p_items) i;

  INSERT INTO public.cm_flags (sale_id, product_id, shortfall)
  SELECT v_sale_id, (f->>'product_id')::uuid, (f->>'shortfall')::int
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
      UPDATE public.cm_stock_zones SET display_qty = display_qty + v_back, updated_at = now() WHERE product_id = r.product_id;
      UPDATE public.location_stock SET quantity = quantity + v_back, updated_at = now()
      WHERE location_id = (SELECT location_id FROM public.cm_settings WHERE id = 1) AND product_id = r.product_id;
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      VALUES (r.product_id, v_back, NULL, (SELECT location_id FROM public.cm_settings WHERE id = 1), 'CM void (display)', NULL);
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
  r RECORD;
  v_back INT;
  v_sku TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_refills WHERE client_id = p_client_id) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  IF v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  PERFORM public.cm_open_shift_of(p_shift_id, p_staff_id);
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'CM:EMPTY_REFILL:'; END IF;

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, SUM((i->>'qty')::int) AS qty
    FROM jsonb_array_elements(p_items) i
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF r.qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;
    SELECT back_qty INTO v_back FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    v_back := COALESCE(v_back, 0);
    IF v_back < r.qty THEN
      SELECT sku INTO v_sku FROM public.products WHERE id = r.product_id;
      RAISE EXCEPTION 'CM:SHORT_BACK:%:%', v_sku, v_back;
    END IF;
    UPDATE public.cm_stock_zones
    SET back_qty = back_qty - r.qty, display_qty = display_qty + r.qty, updated_at = now()
    WHERE product_id = r.product_id;
    INSERT INTO public.cm_refills (client_id, shift_id, staff_id, product_id, qty)
    VALUES (p_client_id, p_shift_id, p_staff_id, r.product_id, r.qty);
  END LOOP;

  RETURN jsonb_build_object('duplicate', false);
END;
$$;

-- 8 ─────────────────────────────────────────────────────────────────────────
-- End shift = handover. BLIND counts:
--   p_display: [{product_id, counted}] for EVERY active SKU (required)
--   p_back:    same shape for every active SKU when p_closing (last shift of the day), else null
-- Variance = counted - expected (expected = zone at submit). Zones are set to the
-- counted values and the location total moves by the same amount, logged to
-- stock_transfers. Cash expected = float + non-voided cash sales in this shift.
CREATE OR REPLACE FUNCTION public.cm_end_shift(
  p_client_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_display JSONB,
  p_back JSONB,
  p_closing BOOLEAN,
  p_cash_counted NUMERIC,
  p_card_terminal NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_shift public.cm_shifts;
  v_active INT;
  v_counted INT;
  r RECORD;
  v_expected INT;
  v_delta INT;
  v_cash NUMERIC;
  v_card NUMERIC;
  v_qr NUMERIC;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cm_shifts WHERE end_client_id = p_client_id) THEN
    RETURN jsonb_build_object('shift_id', p_shift_id, 'duplicate', true);
  END IF;

  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);

  SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
  IF (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_display, '[]'::jsonb)) i)
     <> v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:display';
  END IF;
  IF p_closing AND (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_back, '[]'::jsonb)) i)
     <> v_active THEN
    RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:back';
  END IF;
  IF p_cash_counted IS NULL OR p_cash_counted < 0 THEN RAISE EXCEPTION 'CM:CASH_REQUIRED:'; END IF;
  IF p_card_terminal IS NULL OR p_card_terminal < 0 THEN RAISE EXCEPTION 'CM:CARD_REQUIRED:'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);

  FOR r IN
    SELECT z.product_id, z.zone, z.counted
    FROM (
      SELECT (i->>'product_id')::uuid AS product_id, 'display'::text AS zone, (i->>'counted')::int AS counted
      FROM jsonb_array_elements(p_display) i
      UNION ALL
      SELECT (i->>'product_id')::uuid, 'back', (i->>'counted')::int
      FROM jsonb_array_elements(CASE WHEN p_closing THEN COALESCE(p_back, '[]'::jsonb) ELSE '[]'::jsonb END) i
    ) z
    ORDER BY z.product_id, z.zone
  LOOP
    IF r.counted IS NULL OR r.counted < 0 THEN RAISE EXCEPTION 'CM:BAD_COUNT:%', r.product_id; END IF;
    PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) FOR UPDATE OF z;
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

    SELECT CASE WHEN r.zone = 'display' THEN display_qty ELSE back_qty END INTO v_expected
    FROM public.cm_stock_zones WHERE product_id = r.product_id;
    v_delta := r.counted - v_expected;

    INSERT INTO public.cm_shift_counts (shift_id, product_id, zone, expected, counted)
    VALUES (p_shift_id, r.product_id, r.zone, v_expected, r.counted);

    IF r.zone = 'display' THEN
      UPDATE public.cm_stock_zones SET display_qty = r.counted, updated_at = now() WHERE product_id = r.product_id;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = r.counted, updated_at = now() WHERE product_id = r.product_id;
    END IF;

    IF v_delta <> 0 THEN
      INSERT INTO public.location_stock (location_id, product_id, quantity)
      VALUES (v_settings.location_id, r.product_id, GREATEST(0, v_delta))
      ON CONFLICT (location_id, product_id)
      DO UPDATE SET quantity = public.location_stock.quantity + v_delta, updated_at = now();
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      SELECT r.product_id, ABS(v_delta),
             CASE WHEN v_delta < 0 THEN v_settings.location_id END,
             CASE WHEN v_delta > 0 THEN v_settings.location_id END,
             'CM count variance (' || r.zone || '): shift ' || left(p_shift_id::text, 8), NULL;
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'off', true);

  SELECT
    COALESCE(SUM(total) FILTER (WHERE payment_method = 'cash' AND voided_at IS NULL), 0),
    COALESCE(SUM(total) FILTER (WHERE payment_method = 'card' AND voided_at IS NULL), 0),
    COALESCE(SUM(total) FILTER (WHERE payment_method = 'qr' AND voided_at IS NULL), 0)
  INTO v_cash, v_card, v_qr
  FROM public.cm_sales WHERE shift_id = p_shift_id;

  UPDATE public.cm_shifts
  SET status = 'closed', ended_at = now(), end_client_id = p_client_id, closing_day = COALESCE(p_closing, false),
      cash_expected = v_shift.opening_float + v_cash, cash_counted = p_cash_counted,
      card_expected = v_card, card_terminal_total = p_card_terminal, qr_total = v_qr
  WHERE id = p_shift_id;

  RETURN jsonb_build_object('shift_id', p_shift_id, 'duplicate', false,
                            'cash_expected', v_shift.opening_float + v_cash, 'cash_counted', p_cash_counted,
                            'card_expected', v_card, 'card_terminal_total', p_card_terminal, 'qr_total', v_qr);
END;
$$;

-- 9 ─────────────────────────────────────────────────────────────────────────
-- Admin manual adjustment. Reason required. Zone set by delta; location total moves too.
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
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;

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
  v_sku TEXT;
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

-- Functions: service role only.
REVOKE ALL ON FUNCTION public.cm_location_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_open_shift_of(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_start_shift(UUID, UUID, NUMERIC, UUID[], JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_record_sale(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_void_sale(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_refill(UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_end_shift(UUID, UUID, UUID, JSONB, JSONB, BOOLEAN, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_admin_adjust(UUID, UUID, TEXT, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_confirm_opening(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_open_shift_of(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_start_shift(UUID, UUID, NUMERIC, UUID[], JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_record_sale(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_void_sale(UUID, UUID, UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_refill(UUID, UUID, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_end_shift(UUID, UUID, UUID, JSONB, JSONB, BOOLEAN, NUMERIC, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_admin_adjust(UUID, UUID, TEXT, INT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_confirm_opening(UUID, JSONB) TO service_role;
