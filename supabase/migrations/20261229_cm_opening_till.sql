-- ═══════════════════════════════════════════════════════════════════════════
-- Central Market: the go-live opening count on the TILL (/cm), done by the PT on duty.
-- Apply AFTER 20261222_cm_parked_items.sql (it redefines cm_test_reset from there).
--
-- What this adds
--   * cm_opening_draft_lines       one line per SKU the PTs have counted so far (server draft:
--                                  a refresh, a dropped connection or a change of PT loses
--                                  nothing). KEPT after the confirm and marked confirmed, with the
--                                  previous XCMS figures, so it is the permanent per-SKU record.
--   * cm_test_opening_draft_lines  the same for test PTs (practice). Cleared by cm_test_reset.
--   * cm_settings.baseline_by_staff / baseline_by_user   who confirmed the real opening count.
--   * cm_settings.test_baseline_at / test_baseline_by_staff   the test practice (never baseline_at).
--
-- Functions (service role only, search_path = public)
--   * cm_confirm_opening_apply(actor, staff, rows, listed_only)  THE one code path that sets the
--     zones, moves the CM location total (ledger NULL ↔ CM) and logs 'opening' adjustments.
--     Service role only, like the rest; the routes call only the two wrappers below.
--   * cm_confirm_opening(actor, rows)            admin (unchanged signature) → apply(...).
--   * cm_confirm_opening_by_staff(staff, rows)   real PT on the till → apply(...); only SKUs on
--                                                the list, every one of them.
--   * cm_opening_save_draft(staff, lines)        saves draft lines for the PT's mode.
--   * cm_test_confirm_opening(staff, rows)       test PT practice: sandbox zones only.
--
-- Runs once: the real confirm raises CM:BASELINE_DONE once baseline_at is set (row lock on
-- cm_settings, so two devices confirming at the same moment cannot both pass).
-- Never touched: Office (HQ) stock, location_stock of any other location, Shopify. Test mode
-- never touches location_stock, cm_stock_zones, stock_transfers or cm_adjustments.
-- ═══════════════════════════════════════════════════════════════════════════

-- 1 ── Settings columns ───────────────────────────────────────────────────────
ALTER TABLE public.cm_settings
  ADD COLUMN IF NOT EXISTS baseline_by_staff UUID REFERENCES public.cm_staff(id),
  ADD COLUMN IF NOT EXISTS baseline_by_user UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS test_baseline_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS test_baseline_by_staff UUID REFERENCES public.cm_staff(id);

-- 2 ── Draft lines ────────────────────────────────────────────────────────────
-- display / back NULL = that box is still empty. A line is "counted" only when both are set.
CREATE TABLE IF NOT EXISTS public.cm_opening_draft_lines (
  product_id UUID PRIMARY KEY REFERENCES public.products(id),
  display INT CHECK (display IS NULL OR display >= 0),
  back INT CHECK (back IS NULL OR back >= 0),
  counted_by_staff UUID REFERENCES public.cm_staff(id),
  counted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Filled by the confirm (both paths): the record of what was confirmed and what XCMS held.
  counted_by_user UUID REFERENCES public.profiles(id),
  confirmed_at TIMESTAMPTZ,
  prev_display INT,
  prev_back INT,
  prev_total INT
);

CREATE TABLE IF NOT EXISTS public.cm_test_opening_draft_lines (
  product_id UUID PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  display INT CHECK (display IS NULL OR display >= 0),
  back INT CHECK (back IS NULL OR back >= 0),
  counted_by_staff UUID REFERENCES public.cm_staff(id),
  counted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ
);

ALTER TABLE public.cm_opening_draft_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_test_opening_draft_lines ENABLE ROW LEVEL SECURITY;
-- No policies: nothing but the service role reads or writes these.
REVOKE ALL ON public.cm_opening_draft_lines, public.cm_test_opening_draft_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cm_opening_draft_lines, public.cm_test_opening_draft_lines TO service_role;

-- 3 ── The one code path for the real opening ────────────────────────────────
-- p_actor: the admin (profiles.id) or NULL; p_staff: the PT (cm_staff.id) or NULL. Exactly one.
-- p_listed_only: the till may count only SKUs on the CM list (active zone row); the admin
-- screen may also count eligible SKUs that are off the list (it puts them on, as before).
CREATE OR REPLACE FUNCTION public.cm_confirm_opening_apply(p_actor UUID, p_staff UUID, p_rows JSONB, p_listed_only BOOLEAN)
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
  v_listed BOOLEAN;
  v_count INT := 0;
  v_now TIMESTAMPTZ := now();
BEGIN
  IF (p_actor IS NULL) = (p_staff IS NULL) THEN RAISE EXCEPTION 'CM:BAD_ACTOR:'; END IF;

  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  IF v_settings.baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:'; END IF;

  IF (SELECT COUNT(*) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i)
     <> (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i) THEN
    RAISE EXCEPTION 'CM:DUPLICATE_SKU:opening';
  END IF;

  -- Every SKU on the list must be in the count.
  SELECT COUNT(*) INTO v_active FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
  WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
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

    SELECT display_qty, back_qty, active INTO v_old_display, v_old_back, v_listed
    FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    IF p_listed_only AND NOT COALESCE(v_listed, false) THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;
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
      INSERT INTO public.cm_adjustments (product_id, zone, delta, kind, reason, actor_id, staff_id)
      VALUES (r.product_id, 'display', r.display - v_old_display, 'opening',
              'Opening count: display ' || v_old_display || ' → ' || r.display, p_actor, p_staff);
    END IF;
    IF r.back <> v_old_back THEN
      INSERT INTO public.cm_adjustments (product_id, zone, delta, kind, reason, actor_id, staff_id)
      VALUES (r.product_id, 'back', r.back - v_old_back, 'opening',
              'Opening count: back ' || v_old_back || ' → ' || r.back, p_actor, p_staff);
    END IF;
    IF v_new_total <> v_old_total THEN
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      SELECT r.product_id, ABS(v_new_total - v_old_total),
             CASE WHEN v_new_total < v_old_total THEN v_settings.location_id END,
             CASE WHEN v_new_total > v_old_total THEN v_settings.location_id END,
             CASE WHEN p_staff IS NOT NULL THEN 'CM opening count adjustment (till)' ELSE 'CM opening count adjustment' END,
             p_actor;
    END IF;

    -- The permanent per-SKU record: what was confirmed and what XCMS held before.
    -- A PT's own counted_by_staff / counted_at stay as they were; the admin path stamps itself.
    INSERT INTO public.cm_opening_draft_lines AS d
      (product_id, display, back, counted_by_staff, counted_by_user, counted_at, updated_at, confirmed_at, prev_display, prev_back, prev_total)
    VALUES (r.product_id, r.display, r.back, p_staff, p_actor, v_now, v_now, v_now, v_old_display, v_old_back, v_old_total)
    ON CONFLICT (product_id) DO UPDATE SET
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
  DELETE FROM public.cm_opening_draft_lines WHERE confirmed_at IS NULL;

  UPDATE public.cm_settings
  SET baseline_at = v_now, baseline_by_staff = p_staff, baseline_by_user = p_actor, updated_at = now()
  WHERE id = 1;
  RETURN jsonb_build_object('ok', true, 'skus', v_count, 'baseline_at', v_now);
END;
$$;

-- Admin (Settings → Go-live opening count). Same signature as before.
CREATE OR REPLACE FUNCTION public.cm_confirm_opening(p_actor UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'CM:BAD_ACTOR:'; END IF;
  RETURN public.cm_confirm_opening_apply(p_actor, NULL, p_rows, false);
END;
$$;

-- The PT on the till. Real (not test), active PTs only. SKUs on the list only, all of them.
CREATE OR REPLACE FUNCTION public.cm_confirm_opening_by_staff(p_staff UUID, p_rows JSONB)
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
  RETURN public.cm_confirm_opening_apply(NULL, p_staff, p_rows, true);
END;
$$;

-- 4 ── Draft save (both modes) ─────────────────────────────────────────────────
-- p_lines: [{product_id, display: int|null, back: int|null}]. A line whose two boxes are both
-- empty is removed. counted_by_staff / counted_at change only when the numbers change, so
-- re-sending the same line does not move it to another PT. Refused once the opening (real) or
-- the practice (test) is confirmed, so a late save can never change a confirmed record.
CREATE OR REPLACE FUNCTION public.cm_opening_save_draft(p_staff UUID, p_lines JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_staff RECORD;
  v_settings RECORD;
  r RECORD;
  v_listed BOOLEAN;
  v_saved INT := 0;
BEGIN
  SELECT id, active, is_test INTO v_staff FROM public.cm_staff WHERE id = p_staff;
  IF v_staff.id IS NULL OR NOT v_staff.active THEN RAISE EXCEPTION 'CM:STAFF_INACTIVE:'; END IF;
  -- Shares the lock the confirm takes, so a save and a confirm never interleave.
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR SHARE;
  IF NOT v_staff.is_test AND v_settings.baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:'; END IF;
  IF v_staff.is_test AND v_settings.test_baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:test'; END IF;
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
    IF v_staff.is_test THEN
      SELECT z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) INTO v_listed
      FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id WHERE z.product_id = r.product_id;
    ELSE
      SELECT z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) INTO v_listed
      FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id WHERE z.product_id = r.product_id;
    END IF;
    IF NOT COALESCE(v_listed, false) THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;

    IF v_staff.is_test THEN
      IF r.display IS NULL AND r.back IS NULL THEN
        DELETE FROM public.cm_test_opening_draft_lines WHERE product_id = r.product_id;
      ELSE
        INSERT INTO public.cm_test_opening_draft_lines AS d (product_id, display, back, counted_by_staff, counted_at, updated_at)
        VALUES (r.product_id, r.display, r.back, p_staff, now(), now())
        ON CONFLICT (product_id) DO UPDATE SET
          display = EXCLUDED.display, back = EXCLUDED.back, updated_at = now(),
          counted_by_staff = CASE WHEN d.display IS NOT DISTINCT FROM EXCLUDED.display AND d.back IS NOT DISTINCT FROM EXCLUDED.back THEN d.counted_by_staff ELSE EXCLUDED.counted_by_staff END,
          counted_at = CASE WHEN d.display IS NOT DISTINCT FROM EXCLUDED.display AND d.back IS NOT DISTINCT FROM EXCLUDED.back THEN d.counted_at ELSE now() END;
      END IF;
    ELSE
      IF r.display IS NULL AND r.back IS NULL THEN
        DELETE FROM public.cm_opening_draft_lines WHERE product_id = r.product_id AND confirmed_at IS NULL;
      ELSE
        INSERT INTO public.cm_opening_draft_lines AS d (product_id, display, back, counted_by_staff, counted_at, updated_at)
        VALUES (r.product_id, r.display, r.back, p_staff, now(), now())
        ON CONFLICT (product_id) DO UPDATE SET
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

-- 5 ── Test practice ─────────────────────────────────────────────────────────────
-- Same rules as the real confirm (every SKU on the sandbox list, both boxes, runs once until
-- Reset test data), but it writes the sandbox zones only. It never sets baseline_at and never
-- touches location_stock, cm_stock_zones, stock_transfers or cm_adjustments.
CREATE OR REPLACE FUNCTION public.cm_test_confirm_opening(p_staff UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_staff RECORD;
  v_settings RECORD;
  v_missing INT;
  r RECORD;
  v_listed BOOLEAN;
  v_count INT := 0;
  v_now TIMESTAMPTZ := now();
BEGIN
  SELECT id, active, is_test INTO v_staff FROM public.cm_staff WHERE id = p_staff;
  IF v_staff.id IS NULL OR NOT v_staff.active THEN RAISE EXCEPTION 'CM:STAFF_INACTIVE:'; END IF;
  IF NOT v_staff.is_test THEN RAISE EXCEPTION 'CM:MODE_MISMATCH:'; END IF;

  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  IF v_settings.test_baseline_at IS NOT NULL THEN RAISE EXCEPTION 'CM:BASELINE_DONE:test'; END IF;

  IF (SELECT COUNT(*) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i)
     <> (SELECT COUNT(DISTINCT (i->>'product_id')) FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i) THEN
    RAISE EXCEPTION 'CM:DUPLICATE_SKU:opening';
  END IF;
  SELECT COUNT(*) INTO v_missing FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
  WHERE z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) i WHERE (i->>'product_id')::uuid = z.product_id);
  IF v_missing > 0 THEN RAISE EXCEPTION 'CM:COUNT_INCOMPLETE:opening'; END IF;

  FOR r IN
    SELECT (i->>'product_id')::uuid AS product_id, (i->>'display')::int AS display, (i->>'back')::int AS back
    FROM jsonb_array_elements(p_rows) i ORDER BY 1
  LOOP
    IF r.display IS NULL OR r.back IS NULL OR r.display < 0 OR r.back < 0 THEN
      RAISE EXCEPTION 'CM:BAD_COUNT:%', r.product_id;
    END IF;
    SELECT z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku) INTO v_listed
    FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id WHERE z.product_id = r.product_id FOR UPDATE OF z;
    IF NOT COALESCE(v_listed, false) THEN RAISE EXCEPTION 'CM:NOT_ON_LIST:%', r.product_id; END IF;
    UPDATE public.cm_test_stock_zones SET display_qty = r.display, back_qty = r.back, updated_at = now()
    WHERE product_id = r.product_id;
    v_count := v_count + 1;
  END LOOP;

  UPDATE public.cm_test_opening_draft_lines SET confirmed_at = v_now WHERE true;
  UPDATE public.cm_settings SET test_baseline_at = v_now, test_baseline_by_staff = p_staff, updated_at = now() WHERE id = 1;
  RETURN jsonb_build_object('ok', true, 'skus', v_count, 'baseline_at', v_now, 'test', true);
END;
$$;

-- 6 ── Test reset also clears the practice ───────────────────────────────────────
-- Otherwise unchanged from 20261222.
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
  UPDATE public.cm_settings SET test_baseline_at = NULL, test_baseline_by_staff = NULL WHERE id = 1;

  DELETE FROM public.cm_test_stock_zones WHERE true;  -- the API role loads pg_safeupdate, which refuses a DELETE with no WHERE
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- 7 ── Grants: service role only ───────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.cm_confirm_opening_apply(UUID, UUID, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_confirm_opening(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_confirm_opening_by_staff(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_opening_save_draft(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_confirm_opening(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_reset() FROM PUBLIC, anon, authenticated;
-- The wrappers run as the caller (service role), so it needs EXECUTE on the shared core too.
GRANT EXECUTE ON FUNCTION public.cm_confirm_opening_apply(UUID, UUID, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_confirm_opening(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_confirm_opening_by_staff(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_opening_save_draft(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_confirm_opening(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_reset() TO service_role;
