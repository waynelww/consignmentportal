-- Event POS: damaged-sock write-offs.
--
-- NOT APPLIED. Apply with the Supabase connector's apply_migration after the
-- operator's OK (docs/OPERATOR_HANDBOOK.md, rule 1), AFTER 20261128_event_pos_patches_no_stock.sql
-- and BEFORE deploying the code that ships with it.
--
-- Events only. Nothing here reads or writes cm_* tables, and the Central Market
-- write-offs (20261209_cm_writeoffs_exchanges.sql) never read these tables.
--
-- A part-timer signed in on /pos/[eventId] records a damaged sock (failed patch,
-- damaged / defect, other). One row in pos_writeoffs, stamped with the PT and the
-- event day (Malaysia date). Stock comes off the event's own stock location with a
-- ledger row event location -> NULL, reason 'Event write-off: <reason>'. Office is
-- never read or changed.
--
-- The close screen's expected-left figure is the event location's quantity, so a
-- write-off is already in it and is never a variance.
--
-- Not a sale: no money, never in pos_sales / pos_sale_items, POS totals, cash /
-- card / QR, bonus, profit, targets, products sold or discount reports. Patches
-- are never written off (they have no event stock).
--
-- PHOTOS: private bucket pos-event-photos (images only, 2 MB). Service role only;
-- admins see them through short-lived signed URLs.
--
-- VOID (admin, event page): reason required, event still active. Puts the pairs
-- back into the event location in the same transaction, ledger NULL -> event,
-- reason 'Event write-off void: <reason>'.

-- 1 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pos_writeoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL UNIQUE,
  event_id UUID NOT NULL REFERENCES public.events(id),
  staff_id UUID NOT NULL REFERENCES public.pos_staff(id),
  event_day DATE NOT NULL,
  product_id UUID NOT NULL REFERENCES public.products(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  reason TEXT NOT NULL CHECK (reason IN ('failed_patch', 'damaged', 'other')),
  note TEXT,
  photo_path TEXT NOT NULL CHECK (length(btrim(photo_path)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  voided_by UUID REFERENCES public.profiles(id),
  void_reason TEXT,
  CHECK (reason <> 'other' OR length(btrim(COALESCE(note, ''))) > 0),
  CHECK (voided_at IS NULL OR length(btrim(COALESCE(void_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS idx_pos_writeoffs_event ON public.pos_writeoffs (event_id, event_day, created_at);

ALTER TABLE public.pos_writeoffs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_writeoffs FROM anon, authenticated;

-- Flag threshold: a PT with MORE than this many write-offs in one event day is
-- flagged on the event page. Code default 2 (lib/pos/writeoffs.ts).
INSERT INTO public.settings (key, value, description)
VALUES ('pos_writeoff_flag_threshold', '2',
        'Event POS: flag a part-timer with more than this many damaged-sock write-offs in one event day')
ON CONFLICT (key) DO NOTHING;

-- 2 ─────────────────────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pos-event-photos', 'pos-event-photos', false, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "pos event photos service access" ON storage.objects;
CREATE POLICY "pos event photos service access" ON storage.objects
  FOR ALL TO service_role
  USING (bucket_id = 'pos-event-photos')
  WITH CHECK (bucket_id = 'pos-event-photos');

-- 3 ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pos_writeoff_reason_label(p_reason TEXT)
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

-- Record one write-off: event row locked, idempotent on p_client_id, event active,
-- PT on the event, not the patch SKU, stock check at the event location, record +
-- stock out + ledger in one transaction. Errors: 'POS:<CODE>:'. The short-stock
-- error carries no quantity (the PT never sees stock figures).
CREATE OR REPLACE FUNCTION public.pos_record_writeoff(
  p_event_id UUID,
  p_staff_id UUID,
  p_client_id UUID,
  p_product_id UUID,
  p_qty INT,
  p_reason TEXT,
  p_note TEXT,
  p_photo_path TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_event RECORD;
  v_existing UUID;
  v_product RECORD;
  v_have INT;
  v_id UUID;
  v_day DATE := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
BEGIN
  SELECT id, name, status, stock_location_id INTO v_event FROM events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND OR v_event.stock_location_id IS NULL THEN RAISE EXCEPTION 'POS:EVENT_NOT_FOUND:'; END IF;

  SELECT id INTO v_existing FROM pos_writeoffs WHERE client_id = p_client_id;
  IF FOUND THEN
    RETURN jsonb_build_object('writeoff_id', v_existing, 'duplicate', true);
  END IF;

  IF v_event.status <> 'active' THEN RAISE EXCEPTION 'POS:EVENT_CLOSED:'; END IF;
  IF NOT EXISTS (SELECT 1 FROM event_staff WHERE event_id = p_event_id AND staff_id = p_staff_id AND NOT hidden) THEN
    RAISE EXCEPTION 'POS:STAFF_NOT_ON_EVENT:';
  END IF;
  IF p_reason NOT IN ('failed_patch', 'damaged', 'other') THEN RAISE EXCEPTION 'POS:BAD_REASON:'; END IF;
  IF p_reason = 'other' AND length(btrim(COALESCE(p_note, ''))) = 0 THEN RAISE EXCEPTION 'POS:NOTE_REQUIRED:'; END IF;
  IF length(btrim(COALESCE(p_photo_path, ''))) = 0 THEN RAISE EXCEPTION 'POS:PHOTO_REQUIRED:'; END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'POS:BAD_QTY:'; END IF;

  SELECT id, sku, name INTO v_product FROM products WHERE id = p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS:NOT_EVENT_STOCK:'; END IF;
  IF upper(btrim(COALESCE(v_product.sku, ''))) = 'PATCHES' THEN RAISE EXCEPTION 'POS:NOT_EVENT_STOCK:'; END IF;

  SELECT quantity INTO v_have FROM location_stock
  WHERE location_id = v_event.stock_location_id AND product_id = p_product_id
  FOR UPDATE;
  IF COALESCE(v_have, 0) < p_qty THEN RAISE EXCEPTION 'POS:WRITEOFF_SHORT:'; END IF;

  UPDATE location_stock SET quantity = quantity - p_qty, updated_at = now()
  WHERE location_id = v_event.stock_location_id AND product_id = p_product_id;
  INSERT INTO stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
  VALUES (p_product_id, p_qty, v_event.stock_location_id, NULL,
          'Event write-off: ' || pos_writeoff_reason_label(p_reason), NULL);

  INSERT INTO pos_writeoffs (client_id, event_id, staff_id, event_day, product_id, sku, name, qty, reason, note, photo_path)
  VALUES (p_client_id, p_event_id, p_staff_id, v_day, p_product_id, v_product.sku, v_product.name, p_qty, p_reason,
          NULLIF(btrim(COALESCE(p_note, '')), ''), btrim(p_photo_path))
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('writeoff_id', v_id, 'duplicate', false);
END;
$$;

-- Admin void: event still active, reason required. Stock back into the event location.
CREATE OR REPLACE FUNCTION public.pos_void_writeoff(p_actor UUID, p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row RECORD;
  v_event RECORD;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'POS:REASON_REQUIRED:'; END IF;
  SELECT id, event_id INTO v_row FROM pos_writeoffs WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS:WRITEOFF_NOT_FOUND:'; END IF;

  SELECT id, name, status, stock_location_id INTO v_event FROM events WHERE id = v_row.event_id FOR UPDATE;
  IF v_event.status <> 'active' THEN RAISE EXCEPTION 'POS:EVENT_CLOSED:'; END IF;

  SELECT * INTO v_row FROM pos_writeoffs WHERE id = p_id FOR UPDATE;
  IF v_row.voided_at IS NOT NULL THEN RAISE EXCEPTION 'POS:WRITEOFF_VOIDED:'; END IF;

  INSERT INTO location_stock (location_id, product_id, quantity, updated_at)
  VALUES (v_event.stock_location_id, v_row.product_id, v_row.qty, now())
  ON CONFLICT (location_id, product_id)
  DO UPDATE SET quantity = location_stock.quantity + EXCLUDED.quantity, updated_at = now();
  INSERT INTO stock_transfers (product_id, quantity, from_location_id, to_location_id, reason, created_by)
  VALUES (v_row.product_id, v_row.qty, NULL, v_event.stock_location_id,
          'Event write-off void: ' || btrim(p_reason), p_actor);

  UPDATE pos_writeoffs SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'returned', v_row.qty);
END;
$$;

REVOKE ALL ON FUNCTION public.pos_writeoff_reason_label(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_record_writeoff(UUID, UUID, UUID, UUID, INT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_void_writeoff(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_writeoff_reason_label(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_record_writeoff(UUID, UUID, UUID, UUID, INT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_void_writeoff(UUID, UUID, TEXT) TO service_role;
