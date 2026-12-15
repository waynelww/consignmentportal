-- Test events. events.is_test = true marks a practice event: it works normally
-- (till, sign-in, its own stock location, targets) but never counts in history,
-- similar-event stats, layout auto-colours, totals, KPIs, reports or Shopify.
-- Rule lives in lib/events/test-events.ts. NOT APPLIED: the operator applies it.
--
-- Office stock is never touched by anything here. The reset below only touches
-- the test event's own location and its own rows.

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;

-- The two existing events that were treated as test events by name (until now
-- in lib/event-history/db.ts). Ids were checked read-only on XCMS before this file:
UPDATE public.events SET is_test = true
  WHERE id = 'b097bd50-7c6f-4246-88e5-0bdaac50f1ff';  -- "Office"
UPDATE public.events SET is_test = true
  WHERE id = 'a8598a6c-25fa-49c4-a804-acf3405fd36a';  -- "cm"

-- "Reset test data": clears one test event's sales, sign-ins, bonuses (held on the
-- sale rows), pack-checklist entries and its own stock. Refuses any event that is not
-- a test event. Service role only. Every DELETE is limited to this event or to its own
-- location (events.stock_location_id), so no other event and no real location is touched.
CREATE OR REPLACE FUNCTION public.event_reset_test_data(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_is_test BOOLEAN;
  v_loc UUID;
  v_audit INT := 0;
  v_items INT := 0;
  v_sales INT := 0;
  v_signins INT := 0;
  v_writeoffs INT := 0;
  v_pack INT := 0;
  v_losses INT := 0;
  v_transfers INT := 0;
  v_stock INT := 0;
BEGIN
  SELECT e.is_test, e.stock_location_id INTO v_is_test, v_loc
    FROM public.events e WHERE e.id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'event_not_found'; END IF;
  IF NOT v_is_test THEN RAISE EXCEPTION 'event_not_test'; END IF;

  -- Children first. Sales of this event only.
  DELETE FROM public.pos_sale_audit
    WHERE sale_id IN (SELECT s.id FROM public.pos_sales s WHERE s.event_id = p_event_id);
  GET DIAGNOSTICS v_audit = ROW_COUNT;

  DELETE FROM public.pos_sale_items
    WHERE sale_id IN (SELECT s.id FROM public.pos_sales s WHERE s.event_id = p_event_id);
  GET DIAGNOSTICS v_items = ROW_COUNT;

  DELETE FROM public.pos_sales WHERE event_id = p_event_id;
  GET DIAGNOSTICS v_sales = ROW_COUNT;

  DELETE FROM public.pos_event_signins WHERE event_id = p_event_id;
  GET DIAGNOSTICS v_signins = ROW_COUNT;

  DELETE FROM public.pos_writeoffs WHERE event_id = p_event_id;
  GET DIAGNOSTICS v_writeoffs = ROW_COUNT;

  DELETE FROM public.event_pack_entries WHERE event_id = p_event_id;
  GET DIAGNOSTICS v_pack = ROW_COUNT;

  DELETE FROM public.event_pack_loss_confirms WHERE event_id = p_event_id;
  GET DIAGNOSTICS v_losses = ROW_COUNT;

  -- Own stock only: the event's own location. Office and every real location are not
  -- named here. A test event's stock moves only in from NULL and out to NULL.
  IF v_loc IS NOT NULL THEN
    DELETE FROM public.stock_transfers
      WHERE from_location_id = v_loc OR to_location_id = v_loc;
    GET DIAGNOSTICS v_transfers = ROW_COUNT;

    DELETE FROM public.location_stock WHERE location_id = v_loc;
    GET DIAGNOSTICS v_stock = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'event_id', p_event_id,
    'sales', v_sales,
    'sale_items', v_items,
    'sale_audit', v_audit,
    'signins', v_signins,
    'writeoffs', v_writeoffs,
    'pack_entries', v_pack,
    'loss_confirms', v_losses,
    'stock_transfers', v_transfers,
    'stock_lines', v_stock
  );
END;
$$;

REVOKE ALL ON FUNCTION public.event_reset_test_data(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_reset_test_data(UUID) TO service_role;

-- Log of test-event changes: switching an event to or from test, and each reset.
-- Append-only (no UPDATE or DELETE), service role only, like the other history logs.
CREATE TABLE IF NOT EXISTS public.event_test_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('to_test', 'to_real', 'reset')),
  reason TEXT,
  summary JSONB,
  changed_by UUID,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_event_test_changes_event ON public.event_test_changes (event_id, changed_at);

ALTER TABLE public.event_test_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_test_changes FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.event_test_changes_no_edit()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'event_test_changes rows cannot be changed or deleted';
END;
$$;

DROP TRIGGER IF EXISTS event_test_changes_no_edit ON public.event_test_changes;
CREATE TRIGGER event_test_changes_no_edit
  BEFORE UPDATE OR DELETE ON public.event_test_changes
  FOR EACH ROW EXECUTE FUNCTION public.event_test_changes_no_edit();
