-- Central Market: parked sync items (sent to the admin, never deleted by a PT).
--
-- NOT APPLIED. Apply with the Supabase connector's apply_migration after the operator's OK
-- (docs/OPERATOR_HANDBOOK.md, rule 1), AFTER 20261221_cm_incoming.sql, and BEFORE deploying
-- the code that ships with it.
--
-- WHY
--   A refill queued on a phone in a shift that later closed (or was wiped by Reset test data)
--   is refused with NO_OPEN_SHIFT forever. The Sync list showed only Retry, which can never
--   succeed. Decision (Vaernand): a PT must NEVER delete a sync item. Dead items go to the admin.
--
-- WHAT IT DOES
--   * cm_parked_items: one row per queued item the server can never accept (refused with
--     NO_OPEN_SHIFT, NOT_ON_SHIFT or MODE_MISMATCH). Unique on client_id, so a resend never
--     parks twice. The phone deletes its copy only after cm_park_item has answered.
--   * cm_park_item(): inserts idempotently on client_id and returns the id. Refuses
--     (CM:STILL_SENDABLE) an item whose shift is still open with its PT on it in the same
--     mode: that item can still sync normally and must not be parked.
--     The mode is taken from the database, never from the phone: the original shift's
--     is_test, else (shift wiped by Reset test data) the PT's is_test.
--   * cm_resolve_parked(): admin only. 'apply' re-runs the original action against the
--     shift open NOW in the same mode, through the existing cm_ functions (cm_refill,
--     cm_record_writeoff, cm_record_exchange, cm_void_sale, cm_receive_incoming), still
--     stamped with the PT who made it, with the admin recorded as resolver and on the
--     ledger rows (created_by), whose reason is prefixed "Parked item applied: ".
--     'discard' needs a note of at least 3 letters. Sales and end-of-shift counts cannot be
--     applied (their money and counts belong to the shift that closed): discard with a note.
--     One transaction: all or nothing. Refused if already resolved.
--   * cm_open_shift_of(): unchanged, except inside cm_resolve_parked (a transaction-local
--     setting naming the shift) the "PT is on this shift" and mode checks are skipped, so the
--     original PT's action can land on the shift open now. The shift must still be open.
--   * cm_test_reset(): also deletes test parked items.
--
-- RULES KEPT
--   * Never touches Office (HQ) stock. Real items move CM zones / the CM location only
--     (through the existing functions); test items touch the sandbox only.
--   * The PT never sees stock figures: cm_park_item returns only the id.
--
-- PHOTOS: a parked write-off / exchange / restock photo is stored by the park route at the
-- path the original record would have used (test/ prefix in test mode), and the payload
-- keeps that path as photo_path in place of the image bytes.
--
-- RLS on, no policies. REVOKE ALL FROM PUBLIC, anon, authenticated; service_role only.

-- 1 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cm_parked_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('sale', 'void', 'refill', 'writeoff', 'exchange', 'end_shift', 'incoming')),
  payload JSONB NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  staff_id UUID REFERENCES public.cm_staff(id) ON DELETE SET NULL,
  -- No foreign key: the shift may have been wiped by Reset test data before the item synced.
  original_shift_id UUID,
  refusal_code TEXT NOT NULL CHECK (refusal_code IN ('NO_OPEN_SHIFT', 'NOT_ON_SHIFT', 'MODE_MISMATCH')),
  refusal_message TEXT NOT NULL DEFAULT '',
  device_label TEXT,
  is_test BOOLEAN NOT NULL DEFAULT false,
  made_at TIMESTAMPTZ NOT NULL,
  parked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'parked' CHECK (status IN ('parked', 'applied', 'discarded')),
  resolved_by UUID REFERENCES public.profiles(id),
  resolved_at TIMESTAMPTZ,
  resolve_note TEXT,
  applied_shift_id UUID REFERENCES public.cm_shifts(id) ON DELETE SET NULL,
  CONSTRAINT cm_parked_resolved CHECK ((status = 'parked') = (resolved_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_cm_parked_status ON public.cm_parked_items (is_test, status, parked_at DESC);

ALTER TABLE public.cm_parked_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cm_parked_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.cm_parked_items TO service_role;

-- 2 ─────────────────────────────────────────────────────────────────────────
-- cm_open_shift_of, plus the parked-apply bypass (see header). Otherwise as in 20261208.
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

-- 3 ─────────────────────────────────────────────────────────────────────────
-- Park one item the server can never accept. Idempotent on p_client_id.
CREATE OR REPLACE FUNCTION public.cm_park_item(
  p_client_id UUID,
  p_kind TEXT,
  p_payload JSONB,
  p_summary TEXT,
  p_staff_id UUID,
  p_original_shift_id UUID,
  p_refusal_code TEXT,
  p_refusal_message TEXT,
  p_device_label TEXT,
  p_made_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_shift public.cm_shifts;
  v_staff_test BOOLEAN;
  v_test BOOLEAN;
BEGIN
  SELECT id INTO v_id FROM public.cm_parked_items WHERE client_id = p_client_id;
  IF FOUND THEN RETURN jsonb_build_object('id', v_id, 'duplicate', true); END IF;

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

  INSERT INTO public.cm_parked_items (client_id, kind, payload, summary, staff_id, original_shift_id,
                                      refusal_code, refusal_message, device_label, is_test, made_at)
  VALUES (p_client_id, p_kind, p_payload, COALESCE(p_summary, ''),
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

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Admin: apply a parked item to the shift open now (same mode), or discard it with a note.
CREATE OR REPLACE FUNCTION public.cm_resolve_parked(p_actor UUID, p_id UUID, p_action TEXT, p_note TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row public.cm_parked_items;
  v_shift public.cm_shifts;
  v_loc UUID := (SELECT location_id FROM public.cm_settings WHERE id = 1);
  v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_p JSONB;
  v_result JSONB;
  v_sale_shift UUID;
  v_xid BIGINT := (pg_current_xact_id()::text::bigint % 4294967296);
BEGIN
  IF p_action NOT IN ('apply', 'discard') THEN RAISE EXCEPTION 'CM:PARKED_BAD_ACTION:'; END IF;
  SELECT * INTO v_row FROM public.cm_parked_items WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PARKED_NOT_FOUND:'; END IF;
  IF v_row.status <> 'parked' THEN RAISE EXCEPTION 'CM:PARKED_RESOLVED:%', v_row.status; END IF;

  IF p_action = 'discard' THEN
    IF length(regexp_replace(COALESCE(v_note, ''), '[^[:alpha:]]', '', 'g')) < 3 THEN
      RAISE EXCEPTION 'CM:PARKED_NOTE_REQUIRED:';
    END IF;
    UPDATE public.cm_parked_items
    SET status = 'discarded', resolved_by = p_actor, resolved_at = now(), resolve_note = v_note
    WHERE id = p_id;
    RETURN jsonb_build_object('ok', true, 'status', 'discarded');
  END IF;

  -- apply
  IF v_row.kind IN ('sale', 'end_shift') THEN RAISE EXCEPTION 'CM:PARKED_NOT_APPLICABLE:%', v_row.kind; END IF;
  IF v_row.staff_id IS NULL THEN RAISE EXCEPTION 'CM:PARKED_NO_STAFF:'; END IF;

  SELECT * INTO v_shift FROM public.cm_shifts
  WHERE status = 'open' AND is_test = v_row.is_test
  ORDER BY started_at DESC LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CM:PARKED_NO_SHIFT:%', CASE WHEN v_row.is_test THEN 'test' ELSE 'real' END; END IF;

  v_p := v_row.payload;
  PERFORM set_config('xcms.cm_parked_apply', v_shift.id::text, true);

  IF v_row.kind = 'refill' THEN
    v_result := public.cm_refill(v_row.client_id, v_shift.id, v_row.staff_id, v_p->'items');
  ELSIF v_row.kind = 'writeoff' THEN
    v_result := public.cm_record_writeoff(
      v_row.client_id, v_shift.id, v_row.staff_id,
      (v_p->>'product_id')::uuid, (v_p->>'qty')::int, v_p->>'zone', v_p->>'reason',
      v_p->>'note', v_p->>'photo_path', COALESCE((v_p->>'offline')::boolean, true));
  ELSIF v_row.kind = 'exchange' THEN
    v_result := public.cm_record_exchange(
      v_row.client_id, v_shift.id, v_row.staff_id,
      v_p->>'customer_name', v_p->>'customer_phone', v_p->>'note', v_p->>'photo_path',
      v_p->'returned', v_p->'given', COALESCE((v_p->>'offline')::boolean, true));
  ELSIF v_row.kind = 'void' THEN
    SELECT shift_id INTO v_sale_shift FROM public.cm_sales WHERE id = (v_p->>'sale_id')::uuid;
    IF v_sale_shift IS DISTINCT FROM v_shift.id THEN RAISE EXCEPTION 'CM:PARKED_VOID_CLOSED:'; END IF;
    v_result := public.cm_void_sale(v_row.client_id, (v_p->>'sale_id')::uuid, v_shift.id, v_row.staff_id, v_p->>'reason');
  ELSIF v_row.kind = 'incoming' THEN
    v_result := public.cm_receive_incoming(
      v_row.client_id, v_shift.id, v_row.staff_id, v_p->>'source', NULLIF(v_p->>'event_id', '')::uuid,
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

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Test reset also deletes test parked items (first: they may name a test shift).
-- The reset route removes their photos. Otherwise unchanged from 20261221.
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

  DELETE FROM public.cm_test_stock_zones WHERE true;  -- the API role loads pg_safeupdate, which refuses a DELETE with no WHERE
  INSERT INTO public.cm_test_stock_zones (product_id, display_qty, back_qty, par_display, active, updated_at)
  SELECT product_id, display_qty, back_qty, par_display, active, now() FROM public.cm_stock_zones;
  GET DIAGNOSTICS v_zones = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'sandbox_zones', v_zones);
END;
$$;

-- Functions: service role only.
REVOKE ALL ON FUNCTION public.cm_open_shift_of(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_park_item(UUID, TEXT, JSONB, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_resolve_parked(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cm_test_reset() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cm_open_shift_of(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_park_item(UUID, TEXT, JSONB, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_resolve_parked(UUID, UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cm_test_reset() TO service_role;
