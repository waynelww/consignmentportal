-- Central Market: "Restock count" — the PT on shift counts a delivery straight into BACK.
--
-- NOT APPLIED. Apply with the Supabase connector's apply_migration after the operator's OK
-- (docs/OPERATOR_HANDBOOK.md, rule 1), AFTER 20261215_cm_handover_qr.sql and
-- 20261216_cm_test_reset_safeupdate.sql, and BEFORE deploying the code that ships with it.
--
-- WHAT IT DOES
--   * cm_incoming (one row per delivery counted) + cm_incoming_items (one row per SKU).
--   * cm_receive_incoming(): one transaction. Writes the record and adds each qty to the
--     CM location and the BACK zone (never DISPLAY), with one stock_transfers row per line
--     from NULL to the CM location, reason 'CM restock count (<source>) — <PT name>'.
--   * "From Office" / "From an event" is a LABEL only. Nothing here reads or writes Office
--     (HQ) stock or any event's stock. Socks are added to CM from nothing, exactly like the
--     admin Add stock panel (from NULL).
--   * Idempotent on client_id: a double tap or a retry never adds twice.
--   * Refused when the shift is not open (or the PT is not on it / wrong mode), a handover
--     is pending, a SKU is not on CM's list, or (real mode) CM is not live yet.
--   * TEST MODE: a test shift adds to the sandbox (cm_test_stock_zones.back_qty) only.
--     Never location_stock, cm_stock_zones or stock_transfers. Stamped mode = 'test'.
--   * cm_void_incoming(): admin only (service role through /api/admin/cm/*), reason
--     required, refused unless BACK still holds every line's qty. Reverses each line
--     (BACK and the location total down), logged CM -> NULL 'CM restock count void: <reason>'.
--   * cm_test_reset() now also deletes test restock counts.
--
-- PHOTOS: optional, private bucket cm-pos-photos (created by 20261209), path
-- incoming/<client_id> (test/ prefix in test mode). Service role only; signed URLs for admins.
--
-- RLS on, no policies. REVOKE ALL FROM PUBLIC, anon, authenticated; service_role only.

-- 1 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_incoming (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  shift_id UUID NOT NULL REFERENCES public.cm_shifts(id),
  staff_id UUID NOT NULL REFERENCES public.cm_staff(id),
  business_day DATE NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('real', 'test')),
  source TEXT NOT NULL CHECK (source IN ('event', 'office', 'other')),
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  -- The event's name when it was picked (the label on the record and the message).
  event_name TEXT,
  note TEXT,
  photo_path TEXT,
  total_pairs INT NOT NULL CHECK (total_pairs > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  voided_by UUID REFERENCES public.profiles(id),
  void_reason TEXT,
  CHECK (source = 'event' OR event_id IS NULL),
  CHECK (source <> 'other' OR length(btrim(COALESCE(note, ''))) > 0),
  CHECK (voided_at IS NULL OR length(btrim(COALESCE(void_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS idx_cm_incoming_day ON public.cm_incoming (mode, business_day, created_at);
CREATE INDEX IF NOT EXISTS idx_cm_incoming_shift ON public.cm_incoming (shift_id);

CREATE TABLE IF NOT EXISTS public.cm_incoming_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incoming_id UUID NOT NULL REFERENCES public.cm_incoming(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  UNIQUE (incoming_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_incoming_items_incoming ON public.cm_incoming_items (incoming_id);

ALTER TABLE public.cm_incoming ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cm_incoming_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_incoming, public.cm_incoming_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.cm_incoming, public.cm_incoming_items TO service_role;

-- Same guard as sales, refills and write-offs: nothing is recorded while a handover is pending.
DROP TRIGGER IF EXISTS cm_incoming_block_handover ON public.cm_incoming;
CREATE TRIGGER cm_incoming_block_handover BEFORE INSERT ON public.cm_incoming
  FOR EACH ROW EXECUTE FUNCTION public.cm_block_during_handover();

-- 2 ─────────────────────────────────────────────────────────────────────────
-- Record one restock count (PT, open shift). Idempotent on p_client_id.
-- p_items: [{product_id, qty}] (repeated SKUs are merged).
CREATE OR REPLACE FUNCTION public.cm_receive_incoming(
  p_client_id UUID,
  p_shift_id UUID,
  p_staff_id UUID,
  p_source TEXT,
  p_event_id UUID,
  p_note TEXT,
  p_photo_path TEXT,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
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
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;

  SELECT id, total_pairs INTO v_existing FROM public.cm_incoming WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('incoming_id', v_existing.id, 'total_pairs', v_existing.total_pairs, 'duplicate', true);
  END IF;

  -- Open shift, PT on it, same mode (raises NO_OPEN_SHIFT / NOT_ON_SHIFT / MODE_MISMATCH).
  v_shift := public.cm_open_shift_of(p_shift_id, p_staff_id);
  v_test := v_shift.is_test;
  IF NOT v_test AND v_settings.baseline_at IS NULL THEN RAISE EXCEPTION 'CM:NOT_LIVE:'; END IF;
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

  -- Every SKU must be on CM's list (active zone row in this mode, active, eligible).
  FOR r IN SELECT DISTINCT (i->>'product_id')::uuid AS product_id FROM jsonb_array_elements(p_items) i LOOP
    IF v_test THEN
      PERFORM 1 FROM public.cm_test_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
    ELSE
      PERFORM 1 FROM public.cm_stock_zones z JOIN public.products p ON p.id = z.product_id
      WHERE z.product_id = r.product_id AND z.active AND p.is_active AND public.cm_is_eligible(p.name, p.sku);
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
  INSERT INTO public.cm_incoming (client_id, shift_id, staff_id, business_day, mode, source, event_id, event_name,
                                  note, photo_path, total_pairs)
  VALUES (p_client_id, p_shift_id, p_staff_id, v_shift.business_day, CASE WHEN v_test THEN 'test' ELSE 'real' END,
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
    -- BACK zone + (real only) the location total and the ledger row NULL -> CM.
    PERFORM public.cm_return_to_zone(v_test, v_settings.location_id, r.product_id, 'back', r.qty, NULL,
                                     'CM restock count (' || v_label || ') — ' || COALESCE(v_staff_name, 'PT'));
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  RETURN jsonb_build_object('incoming_id', v_id, 'total_pairs', v_total, 'duplicate', false);
END;
$$;

-- 3 ─────────────────────────────────────────────────────────────────────────
-- Admin void: reason required. Refused unless BACK still holds every line (no partial
-- reversal). Takes each line off BACK and (real) the location total, ledger CM -> NULL.
CREATE OR REPLACE FUNCTION public.cm_void_incoming(p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_settings RECORD;
  v_row public.cm_incoming;
  v_test BOOLEAN;
  v_have INT;
  r RECORD;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'CM:REASON_REQUIRED:'; END IF;
  SELECT * INTO v_settings FROM public.cm_settings WHERE id = 1 FOR UPDATE;
  SELECT * INTO v_row FROM public.cm_incoming WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:INCOMING_NOT_FOUND:'; END IF;
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'CM:RECORD_VOIDED:'; END IF;
  v_test := v_row.mode = 'test';

  -- Check every line first (rows locked), so nothing moves unless all of it can.
  FOR r IN SELECT product_id, sku, qty FROM public.cm_incoming_items WHERE incoming_id = p_id ORDER BY product_id LOOP
    IF v_test THEN
      SELECT back_qty INTO v_have FROM public.cm_test_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    ELSE
      SELECT back_qty INTO v_have FROM public.cm_stock_zones WHERE product_id = r.product_id FOR UPDATE;
    END IF;
    IF COALESCE(v_have, 0) < r.qty THEN
      -- Admin-facing only (never sent to a PT): names the SKU and the figures.
      RAISE EXCEPTION 'CM:INCOMING_BACK_SHORT:%:%:%', r.sku, COALESCE(v_have, 0), r.qty;
    END IF;
  END LOOP;

  PERFORM set_config('xcms.cm_internal', 'on', true);
  FOR r IN SELECT product_id, qty FROM public.cm_incoming_items WHERE incoming_id = p_id ORDER BY product_id LOOP
    IF v_test THEN
      UPDATE public.cm_test_stock_zones SET back_qty = back_qty - r.qty, updated_at = now() WHERE product_id = r.product_id;
    ELSE
      UPDATE public.cm_stock_zones SET back_qty = back_qty - r.qty, updated_at = now() WHERE product_id = r.product_id;
      UPDATE public.location_stock SET quantity = quantity - r.qty, updated_at = now()
      WHERE location_id = v_settings.location_id AND product_id = r.product_id;
      INSERT INTO public.stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
      VALUES (r.product_id, r.qty, v_settings.location_id, NULL, 'CM restock count void: ' || btrim(p_reason), p_actor);
    END IF;
  END LOOP;
  PERFORM set_config('xcms.cm_internal', 'off', true);

  UPDATE public.cm_incoming SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'removed', v_row.total_pairs);
END;
$$;

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Test reset also deletes test restock counts (before the shifts they reference).
-- The reset route removes their photos. Otherwise unchanged from 20261216.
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
  DELETE FROM public.cm_incoming WHERE mode = 'test';  -- cascades cm_incoming_items
  DELETE FROM public.cm_sales WHERE is_test;       -- cascades cm_sale_items, cm_sale_audit
  DELETE FROM public.cm_refills WHERE is_test;
  DELETE FROM public.cm_handover_tokens WHERE is_test;  -- cascades cm_handover_checks
  DELETE FROM public.cm_shifts WHERE is_test;      -- cascades cm_shift_staff, cm_shift_counts, cm_start_checks

  DELETE FROM public.cm_test_stock_zones WHERE true;  -- the API role loads pg_safeupdate, which refuses a DELETE with no WHERE
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- Functions: service role only.
REVOKE ALL ON FUNCTION public.cm_receive_incoming(UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_void_incoming(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_reset() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_receive_incoming(UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_void_incoming(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_reset() TO service_role;
