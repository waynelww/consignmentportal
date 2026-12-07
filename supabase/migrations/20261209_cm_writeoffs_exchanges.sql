-- Central Market: damaged-sock write-offs and online exchanges.
--
-- NOT APPLIED. Apply with the Supabase connector's apply_migration after the
-- operator's OK (docs/OPERATOR_HANDBOOK.md, rule 1), AFTER 20261208_central_market.sql
-- and BEFORE deploying the code that ships with it.
--
-- CM only. Nothing here reads or writes pos_* / event_* tables, and the event
-- write-offs (20261209_event_pos_writeoffs.sql) never read these tables.
--
-- WRITE-OFF (a failed patch or a damaged sock the PT takes off sale)
--   * One row per write-off in cm_writeoffs, stamped with the PT and the shift.
--   * Stock comes off the chosen zone (DISPLAY by default, or BACK) and the CM
--     location total, with a ledger row CM -> NULL, reason 'CM write-off: <reason>'.
--     xcms.cm_internal is on, so cm_location_sync does not count it again.
--   * Handover / end-of-day expected = the zone at count time, so a write-off is
--     already in the expected figure and is never a variance.
--
-- ONLINE EXCHANGE (customer swaps a sock bought online, arranged by CS)
--   * cm_exchanges + cm_exchange_items (direction 'returned' / 'given').
--   * Given pairs come off the chosen zone and the location total, ledger
--     CM -> NULL, reason 'CM online exchange: given'.
--   * Returned pairs are recorded only. They are never added to any stock.
--   * Total pairs given must equal total pairs returned.
--
-- Neither is a sale: no money, never in cm_sales, never in cash/card/QR expected,
-- sales totals or discount reports. Patches are never written off or exchanged
-- (cm_is_eligible refuses the Patches SKU).
--
-- PHOTOS: private bucket cm-pos-photos (images only, 2 MB). Service role only;
-- admins see them through short-lived signed URLs from the admin API.
--
-- OFFLINE: the phone queues both actions with a client_id. Replays are idempotent.
-- An offline replay (p_offline) is never refused for stock: it takes what the zone
-- holds and records the shortfall (qty_taken < qty); the next count picks it up.
--
-- TEST MODE: a test shift writes the sandbox (cm_test_stock_zones) only. Never
-- location_stock or stock_transfers. cm_test_reset() deletes test rows too.
--
-- VOID (admin): reason required. Puts back exactly what was taken, into the same
-- zone, in the same transaction, with a ledger row NULL -> CM.

-- 1 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.cm_settings
  ADD COLUMN IF NOT EXISTS writeoff_flag_threshold INT NOT NULL DEFAULT 2 CHECK (writeoff_flag_threshold >= 0),
  ADD COLUMN IF NOT EXISTS exchange_flag_threshold INT NOT NULL DEFAULT 2 CHECK (exchange_flag_threshold >= 0);

CREATE TABLE IF NOT EXISTS public.cm_writeoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id),
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  business_day DATE NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT false,
  product_id UUID NOT NULL REFERENCES public.products(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  -- What actually came off the zone. Less than qty only for an offline replay that ran short.
  qty_taken INT NOT NULL CHECK (qty_taken >= 0 AND qty_taken <= qty),
  zone TEXT NOT NULL CHECK (zone IN ('display', 'back')),
  reason TEXT NOT NULL CHECK (reason IN ('failed_patch', 'damaged', 'other')),
  note TEXT,
  photo_path TEXT NOT NULL CHECK (length(btrim(photo_path)) > 0),
  offline BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  voided_by UUID REFERENCES public.profiles(id),
  void_reason TEXT,
  CHECK (reason <> 'other' OR length(btrim(COALESCE(note, ''))) > 0),
  CHECK (voided_at IS NULL OR length(btrim(COALESCE(void_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS idx_cm_writeoffs_day ON public.cm_writeoffs (is_test, business_day, created_at);
CREATE INDEX IF NOT EXISTS idx_cm_writeoffs_shift ON public.cm_writeoffs (shift_id);

CREATE TABLE IF NOT EXISTS public.cm_exchanges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id),
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  business_day DATE NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT false,
  customer_name TEXT NOT NULL CHECK (length(btrim(customer_name)) > 0),
  customer_phone TEXT,           -- normalised (lib/gang/phone.ts normalizePhone), or NULL
  note TEXT,
  photo_path TEXT NOT NULL CHECK (length(btrim(photo_path)) > 0),
  offline BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  voided_by UUID REFERENCES public.profiles(id),
  void_reason TEXT,
  CHECK (voided_at IS NULL OR length(btrim(COALESCE(void_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS idx_cm_exchanges_day ON public.cm_exchanges (is_test, business_day, created_at);
CREATE INDEX IF NOT EXISTS idx_cm_exchanges_shift ON public.cm_exchanges (shift_id);

CREATE TABLE IF NOT EXISTS public.cm_exchange_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange_id UUID NOT NULL REFERENCES public.cm_exchanges(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('returned', 'given')),
  product_id UUID NOT NULL REFERENCES public.products(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  -- Given lines only: the zone it came from and what actually came off it.
  zone TEXT CHECK (zone IN ('display', 'back')),
  qty_taken INT NOT NULL DEFAULT 0 CHECK (qty_taken >= 0 AND qty_taken <= qty),
  CHECK ((direction = 'given') = (zone IS NOT NULL)),
  CHECK (direction = 'given' OR qty_taken = 0)
);
CREATE INDEX IF NOT EXISTS idx_cm_exchange_items_exchange ON public.cm_exchange_items (exchange_id);

ALTER TABLE public.cm_writeoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_exchanges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_exchange_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_writeoffs, public.cm_exchanges, public.cm_exchange_items FROM anon, authenticated;

-- 2 ─────────────────────────────────────────────────────────────────────────
-- Private photo bucket. Images only, 2 MB cap. Service role only: PTs upload
-- through /api/cm/* (server side), admins view through signed URLs.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('cm-pos-photos', 'cm-pos-photos', false, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "cm pos photos service access" ON storage.objects;
CREATE POLICY "cm pos photos service access" ON storage.objects
  FOR ALL TO service_role
  USING (bucket_id = 'cm-pos-photos')
  WITH CHECK (bucket_id = 'cm-pos-photos');

-- 3 ─────────────────────────────────────────────────────────────────────────
-- Reason label used in the ledger and reports.
CREATE OR REPLACE FUNCTION public.cm_writeoff_reason_label(p_reason TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_reason
    WHEN 'failed_patch' THEN 'Failed patch'
    WHEN 'damaged' THEN 'Damaged / defect'
    WHEN 'other' THEN 'Other'
    ELSE p_reason
  END;
$$;

-- Take up to p_qty from one zone of one SKU (real or sandbox). Returns what was taken.
-- Online (p_offline false): refuses with CM:SHORT_ZONE:<zone> when the zone is short.
-- Offline replay: takes what is there. Real mode also moves the location total and
-- writes the ledger row (CM -> NULL). The caller must have xcms.cm_internal on.
CREATE OR REPLACE FUNCTION public.cm_take_from_zone(
  p_test BOOLEAN, p_location UUID, p_product UUID, p_zone TEXT, p_qty INT, p_offline BOOLEAN, p_ledger_reason TEXT
)
RETURNS INT
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_have INT;
  v_take INT;
BEGIN
  IF p_zone NOT IN ('display', 'back') THEN RAISE EXCEPTION 'CM:BAD_ZONE:'; END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;

  IF p_test THEN
    PERFORM 1 FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.product_id = p_product AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product; END IF;
    SELECT CASE WHEN p_zone = 'display' THEN display_qty ELSE back_qty END INTO v_have
    FROM public.cm_test_stock_zones WHERE product_id = p_product FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
    WHERE z.product_id = p_product AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product; END IF;
    SELECT CASE WHEN p_zone = 'display' THEN display_qty ELSE back_qty END INTO v_have
    FROM public.cm_stock_zones WHERE product_id = p_product FOR UPDATE;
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
      UPDATE public.cm_test_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE product_id = p_product;
    ELSE
      UPDATE public.cm_test_stock_zones SET back_qty = back_qty - v_take, updated_at = now() WHERE product_id = p_product;
    END IF;
  ELSE
    IF p_zone = 'display' THEN
      UPDATE public.cm_stock_zones SET display_qty = display_qty - v_take, updated_at = now() WHERE product_id = p_product;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = back_qty - v_take, updated_at = now() WHERE product_id = p_product;
    END IF;
    UPDATE public.location_stock SET quantity = quantity - v_take, updated_at = now()
    WHERE location_id = p_location AND product_id = p_product;
    INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
    VALUES (p_product, v_take, p_location, NULL, p_ledger_reason, NULL);
  END IF;
  RETURN v_take;
END;
$$;

-- Put p_qty back into one zone (admin void). Real mode moves the location total and
-- writes the ledger row (NULL -> CM). The caller must have xcms.cm_internal on.
CREATE OR REPLACE FUNCTION public.cm_return_to_zone(
  p_test BOOLEAN, p_location UUID, p_product UUID, p_zone TEXT, p_qty INT, p_actor UUID, p_ledger_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN RETURN; END IF;
  IF p_test THEN
    INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active)
    VALUES (p_product, 0, 0, (SELECT default_par FROM public.cm_settings WHERE id = 1), false)
    ON CONFLICT (product_id) DO NOTHING;
    IF p_zone = 'display' THEN
      UPDATE public.cm_test_stock_zones SET display_qty = display_qty + p_qty, updated_at = now() WHERE product_id = p_product;
    ELSE
      UPDATE public.cm_test_stock_zones SET back_qty = back_qty + p_qty, updated_at = now() WHERE product_id = p_product;
    END IF;
  ELSE
    INSERT INTO public.cm_stock_zones (product_id, display_qty, back_qty, par_display, active)
    VALUES (p_product, 0, 0, (SELECT default_par FROM public.cm_settings WHERE id = 1), false)
    ON CONFLICT (product_id) DO NOTHING;
    IF p_zone = 'display' THEN
      UPDATE public.cm_stock_zones SET display_qty = display_qty + p_qty, updated_at = now() WHERE product_id = p_product;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = back_qty + p_qty, updated_at = now() WHERE product_id = p_product;
    END IF;
    INSERT INTO public.location_stock (location_id, product_id, quantity)
    VALUES (p_location, p_product, p_qty)
    ON CONFLICT (location_id, product_id)
    DO UPDATE SET quantity = public.location_stock.quantity + p_qty, updated_at = now();
    INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
    VALUES (p_product, p_qty, NULL, p_location, p_ledger_reason, p_actor);
  END IF;
END;
$$;

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Record one write-off (PT, open shift). Idempotent on p_client_id.
CREATE OR REPLACE FUNCTION public.cm_record_writeoff(
  p_client_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_product_id UUID,
  p_qty INT,
  p_zone TEXT,
  p_reason TEXT,
  p_note TEXT,
  p_photo_path TEXT,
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
  v_product RECORD;
  v_taken INT;
  v_id UUID;
BEGIN
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;

  SELECT id, qty_taken, qty INTO v_existing FROM public.cm_writeoffs WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('writeoff_id', v_existing.id, 'duplicate', true);
  END IF;

  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
  IF p_reason NOT IN ('failed_patch', 'damaged', 'other') THEN RAISE EXCEPTION 'CM:BAD_REASON:'; END IF;
  IF p_reason = 'other' AND length(btrim(COALESCE(p_note, ''))) = 0 THEN RAISE EXCEPTION 'CM:NOTE_REQUIRED:'; END IF;
  IF length(btrim(COALESCE(p_photo_path, ''))) = 0 THEN RAISE EXCEPTION 'CM:PHOTO_REQUIRED:'; END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'CM:BAD_QTY:'; END IF;

  SELECT id, sku, name INTO v_product FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', p_product_id; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  v_taken := public.cm_take_from_zone(v_shift.is_test, v_settings.location_id, p_product_id, p_zone, p_qty,
                                      p_offline, 'CM write-off: ' || public.cm_writeoff_reason_label(p_reason));
  PERFORM set_config('xcms.cm_internal', 'off', true);

  INSERT INTO public.cm_writeoffs (client_id, shift_id, staff_id, business_day, is_test, product_id, sku, name,
                                   qty, qty_taken, zone, reason, note, photo_path, offline)
  VALUES (p_client_id, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, p_product_id, v_product.sku, v_product.name,
          p_qty, v_taken, p_zone, p_reason, NULLIF(btrim(COALESCE(p_note, '')), ''), btrim(p_photo_path), COALESCE(p_offline, false))
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('writeoff_id', v_id, 'duplicate', false);
END;
$$;

-- Admin void: puts back what was taken, into the same zone. Reason required.
CREATE OR REPLACE FUNCTION public.cm_void_writeoff(p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_row public.cm_writeoffs;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  SELECT * INTO v_row FROM public.cm_writeoffs WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:WRITEOFF_NOT_FOUND:'; END IF;
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'CM:RECORD_VOIDED:'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  PERFORM public.cm_return_to_zone(v_row.is_test, v_settings.location_id, v_row.product_id, v_row.zone, v_row.qty_taken,
                                   p_actor, 'CM write-off void: ' || btrim(p_reason));
  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_writeoffs SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'returned', v_row.qty_taken, 'zone', v_row.zone);
END;
$$;

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Record one online exchange (PT, open shift). Idempotent on p_client_id.
-- p_returned: [{product_id, qty}]  (recorded only, never back into stock)
-- p_given:    [{product_id, qty, zone}]  (taken from the zone)
CREATE OR REPLACE FUNCTION public.cm_record_exchange(
  p_client_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_note TEXT,
  p_photo_path TEXT,
  p_returned JSONB,
  p_given JSONB,
  p_offline BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_shift public.cm_shifts;
  v_existing UUID;
  v_id UUID;
  v_ret INT;
  v_giv INT;
  r RECORD;
  v_taken INT;
BEGIN
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;

  SELECT id INTO v_existing FROM public.cm_exchanges WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('exchange_id', v_existing, 'duplicate', true);
  END IF;

  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
  IF NOT v_shift.is_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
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

  -- Returned products: any sock product (same eligibility as the CM list; never patches).
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_returned) i
    LEFT JOIN public.products p ON p.id = (i->>'product_id')::uuid
    WHERE p.id IS NULL OR NOT public.cm_is_eligible(p.name, p.sku)
  ) THEN
    RAISE EXCEPTION 'CM:NOT_ELIGIBLE:';
  END IF;

  INSERT INTO public.cm_exchanges (client_id, shift_id, staff_id, business_day, is_test, customer_name, customer_phone,
                                   note, photo_path, offline)
  VALUES (p_client_id, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, btrim(p_customer_name),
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
    v_taken := public.cm_take_from_zone(v_shift.is_test, v_settings.location_id, r.product_id, r.zone, r.qty,
                                        p_offline, 'CM online exchange: given');
    INSERT INTO public.cm_exchange_items (exchange_id, direction, product_id, sku, name, qty, zone, qty_taken)
    SELECT v_id, 'given', p.id, p.sku, p.name, r.qty, r.zone, v_taken FROM public.products p WHERE p.id = r.product_id;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  RETURN jsonb_build_object('exchange_id', v_id, 'duplicate', false);
END;
$$;

-- Admin void: the given pairs go back to the zones they came from. Reason required.
CREATE OR REPLACE FUNCTION public.cm_void_exchange(p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_row public.cm_exchanges;
  r RECORD;
  v_back INT := 0;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  SELECT * INTO v_row FROM public.cm_exchanges WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:EXCHANGE_NOT_FOUND:'; END IF;
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'CM:RECORD_VOIDED:'; END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN
    SELECT product_id, zone, qty_taken FROM public.cm_exchange_items
    WHERE exchange_id = p_id AND direction = 'given' AND qty_taken > 0
    ORDER BY product_id, zone
  LOOP
    PERFORM public.cm_return_to_zone(v_row.is_test, v_settings.location_id, r.product_id, r.zone, r.qty_taken,
                                     p_actor, 'CM online exchange void: ' || btrim(p_reason));
    v_back := v_back + r.qty_taken;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_exchanges SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'returned', v_back);
END;
$$;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- Test reset now also deletes test write-offs and exchanges (before the shifts
-- they reference). The photos are removed by the reset route through the
-- storage API. Everything else is unchanged from 20261208_central_market.sql.
CREATE OR REPLACE FUNCTION public.cm_test_reset()
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_zones INT;
BEGIN
  DELETE FROM public.cm_flags WHERE is_test;
  DELETE FROM public.cm_writeoffs WHERE is_test;
  DELETE FROM public.cm_exchanges WHERE is_test;   -- cascades cm_exchange_items
  DELETE FROM public.cm_sales WHERE is_test;       -- cascades cm_sale_items, cm_sale_audit
  DELETE FROM public.cm_refills WHERE is_test;
  DELETE FROM public.cm_shifts WHERE is_test;      -- cascades cm_shift_staff, cm_shift_counts, cm_start_checks

  DELETE FROM public.cm_test_stock_zones;
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- Functions: service role only.
REVOKE ALL ON FUNCTION public.cm_writeoff_reason_label(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_take_from_zone(BOOLEAN, UUID, UUID, TEXT, INT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_return_to_zone(BOOLEAN, UUID, UUID, TEXT, INT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_record_writeoff(UUID, UUID, UUID, UUID, INT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_void_writeoff(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_record_exchange(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_void_exchange(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_reset() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_writeoff_reason_label(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_take_from_zone(BOOLEAN, UUID, UUID, TEXT, INT, BOOLEAN, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_return_to_zone(BOOLEAN, UUID, UUID, TEXT, INT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_record_writeoff(UUID, UUID, UUID, UUID, INT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_void_writeoff(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_record_exchange(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_void_exchange(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_reset() TO service_role;
