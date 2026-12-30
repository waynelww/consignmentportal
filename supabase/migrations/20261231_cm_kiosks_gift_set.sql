-- Gift set (Sunway Pyramid trial, 31 Dec 2026).
--
-- One gift set = 1 pair (any on-list sock at the kiosk) + gift box + card + 1 patch, at the
-- kiosk's set price (RM29). Every 3 sets in one sale cost the 3-set price (RM69). Box and card
-- are packaging, not stock; the patch is unlimited like every till patch. The pair comes off
-- DISPLAY exactly like a normal sale and goes back on a void.
--
-- Records: cm_sale_items gets kinds gift_pair / gift_patch with gift_set_no (1..n per sale);
-- cm_sales gets gift_sets, gift_set_total (paid for the sets) and gift_set_saving (3-for
-- saving). subtotal includes the sets at list price; discount_amount is the normal discount on
-- loose items only; total = subtotal - discount_amount - gift_set_saving.
--
-- Config per kiosk (cm_kiosks): gift_set_enabled (on for sunway, off for cm), gift_set_price,
-- gift_set_bundle_price, gift_set_patches (patch designs shown on the till). Admin edits them
-- in <kiosk> -> Settings.
--
-- Function signatures are unchanged (CREATE OR REPLACE), so the code before this PR keeps
-- working: apply this migration first, then deploy.

-- 1 ── Kiosk config ────────────────────────────────────────────────────────────
ALTER TABLE public.cm_kiosks
  ADD COLUMN IF NOT EXISTS gift_set_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gift_set_price NUMERIC(10,2) NOT NULL DEFAULT 29,
  ADD COLUMN IF NOT EXISTS gift_set_bundle_price NUMERIC(10,2) NOT NULL DEFAULT 69,
  ADD COLUMN IF NOT EXISTS gift_set_patches TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.cm_kiosks DROP CONSTRAINT IF EXISTS cm_kiosks_gift_set_price_check;
ALTER TABLE public.cm_kiosks ADD CONSTRAINT cm_kiosks_gift_set_price_check
  CHECK (gift_set_price > 0 AND gift_set_bundle_price > 0 AND gift_set_bundle_price <= 3 * gift_set_price);

UPDATE public.cm_kiosks SET gift_set_enabled = true, updated_at = now()
WHERE code = 'sunway' AND NOT gift_set_enabled;

-- 2 ── Sale records ────────────────────────────────────────────────────────────
ALTER TABLE public.cm_sale_items DROP CONSTRAINT IF EXISTS cm_sale_items_kind_check;
ALTER TABLE public.cm_sale_items ADD CONSTRAINT cm_sale_items_kind_check
  CHECK (kind IN ('stock', 'patch', 'free_patch', 'gift_pair', 'gift_patch'));
ALTER TABLE public.cm_sale_items ADD COLUMN IF NOT EXISTS gift_set_no INT;
ALTER TABLE public.cm_sale_items DROP CONSTRAINT IF EXISTS cm_sale_items_gift_set_no_check;
ALTER TABLE public.cm_sale_items ADD CONSTRAINT cm_sale_items_gift_set_no_check
  CHECK ((kind IN ('gift_pair', 'gift_patch')) = (gift_set_no IS NOT NULL) AND (gift_set_no IS NULL OR gift_set_no >= 1));

ALTER TABLE public.cm_sales
  ADD COLUMN IF NOT EXISTS gift_sets INT NOT NULL DEFAULT 0 CHECK (gift_sets >= 0),
  ADD COLUMN IF NOT EXISTS gift_set_total NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (gift_set_total >= 0),
  ADD COLUMN IF NOT EXISTS gift_set_saving NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (gift_set_saving >= 0);

-- 3 ── Sale, void, Xocks Card sale ─────────────────────────────────────────────
-- Bodies as in 20261231_cm_kiosks.sql, plus the gift set rules (marked "Gift").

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
  -- Gift sets (kiosks with gift_set_enabled): one gift_pair + one gift_patch item per set.
  v_gift_sets INT := 0;
  v_gift_patches INT := 0;
  v_gift_total NUMERIC := 0;
  v_gift_saving NUMERIC := 0;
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

  -- Gift sets: refused where the kiosk has them off; each set is exactly one pair (at the
  -- kiosk's set price) + one patch (RM0), numbered 1..n; every 3 sets cost the 3-set price.
  -- The saving comes off the total after the normal discount (which never touches sets).
  SELECT count(*) FILTER (WHERE i->>'kind' = 'gift_pair'), count(*) FILTER (WHERE i->>'kind' = 'gift_patch')
  INTO v_gift_sets, v_gift_patches
  FROM jsonb_array_elements(p_items) i;
  IF v_gift_sets > 0 OR v_gift_patches > 0 THEN
    IF NOT v_k.gift_set_enabled THEN RAISE EXCEPTION 'CM:GIFT_SET_OFF:'; END IF;
    IF v_gift_sets <> v_gift_patches
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) i
                  WHERE i->>'kind' IN ('gift_pair', 'gift_patch')
                    AND ((i->>'qty')::int <> 1
                         OR COALESCE((i->>'gift_set_no')::int, 0) NOT BETWEEN 1 AND v_gift_sets
                         OR (i->>'unit_price')::numeric <> CASE WHEN i->>'kind' = 'gift_pair' THEN v_k.gift_set_price ELSE 0 END))
       OR (SELECT count(DISTINCT (i->>'gift_set_no')::int) FROM jsonb_array_elements(p_items) i WHERE i->>'kind' = 'gift_pair') <> v_gift_sets
       OR (SELECT count(DISTINCT (i->>'gift_set_no')::int) FROM jsonb_array_elements(p_items) i WHERE i->>'kind' = 'gift_patch') <> v_gift_sets
    THEN
      RAISE EXCEPTION 'CM:GIFT_SET_INVALID:';
    END IF;
    v_gift_total := (v_gift_sets / 3) * v_k.gift_set_bundle_price + (v_gift_sets % 3) * v_k.gift_set_price;
    v_gift_saving := v_gift_sets * v_k.gift_set_price - v_gift_total;
    IF p_subtotal < v_gift_sets * v_k.gift_set_price
       OR p_total IS DISTINCT FROM (p_subtotal - COALESCE(p_discount_amount, 0) - v_gift_saving) THEN
      RAISE EXCEPTION 'CM:GIFT_SET_INVALID:';
    END IF;
  END IF;

  PERFORM set_config('xcms.cm_internal', 'on', true);

  -- Display stock, locked in product order.
  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, MIN(i->>'sku') AS sku, SUM((i->>'stock_qty')::int) AS need
    FROM jsonb_array_elements(p_items) i
    WHERE i->>'kind' IN ('stock', 'gift_pair')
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
    discount_label, discount_amount, total, cash_received, change, offline,
    gift_sets, gift_set_total, gift_set_saving
  ) VALUES (
    p_kiosk, p_client_id, v_sale_no, p_shift_id, p_staff_id, v_shift.business_day, v_shift.is_test, p_payment, p_subtotal,
    p_discount_label, COALESCE(p_discount_amount, 0), p_total, p_cash_received, p_change, COALESCE(p_offline, false),
    v_gift_sets, v_gift_total, v_gift_saving
  ) RETURNING id INTO v_sale_id;

  INSERT INTO public.cm_sale_items (sale_id, product_id, sku, name, kind, qty, stock_qty, unit_price, is_pair, gift_set_no)
  SELECT v_sale_id, (i->>'product_id')::uuid, i->>'sku', i->>'name', i->>'kind',
         (i->>'qty')::int,
         CASE WHEN i->>'kind' IN ('stock', 'gift_pair') THEN (i->>'stock_qty')::int ELSE 0 END,
         (i->>'unit_price')::numeric,
         CASE WHEN i->>'kind' = 'gift_patch' THEN false ELSE COALESCE((i->>'is_pair')::boolean, true) END,
         CASE WHEN i->>'kind' IN ('gift_pair', 'gift_patch') THEN (i->>'gift_set_no')::int END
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
    WHERE si.sale_id = v_sale.id AND si.kind IN ('stock', 'gift_pair')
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
  v_k         public.cm_kiosks;
  v_sets      INT;
  v_loose     NUMERIC;
  v_saving    NUMERIC := 0;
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

  -- Gift sets never count towards or get the card discount: min spend and percent use the
  -- loose subtotal (subtotal less the sets at list price); the 3-set saving comes off after.
  SELECT * INTO v_k FROM public.cm_kiosks WHERE id = p_kiosk;
  SELECT count(*) INTO v_sets FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) i WHERE i->>'kind' = 'gift_pair';
  IF v_sets > 0 THEN
    v_saving := v_sets * v_k.gift_set_price - ((v_sets / 3) * v_k.gift_set_bundle_price + (v_sets % 3) * v_k.gift_set_price);
  END IF;
  v_loose := p_subtotal - v_sets * COALESCE(v_k.gift_set_price, 0);
  IF v_loose < v.min_spend THEN RAISE EXCEPTION 'CRM:BELOW_MIN:'; END IF;

  v_expected := round(v_loose * v.percent / 100, 2);
  IF p_discount_amount IS DISTINCT FROM v_expected OR p_total IS DISTINCT FROM (p_subtotal - v_expected - v_saving) THEN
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


-- 4 ── Grants: service role only (unchanged signatures; restated) ─────────────
REVOKE ALL ON FUNCTION public.cm_record_sale(UUID, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_record_sale(UUID, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) TO service_role;
REVOKE ALL ON FUNCTION public.cm_void_sale(UUID, UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_void_sale(UUID, UUID, UUID, UUID, UUID, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.crm_record_cm_sale(UUID, TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_record_cm_sale(UUID, TEXT, UUID, UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB, BOOLEAN) TO service_role;
