-- Event size (Small / Medium / Big) and the backup estimate by size.
--
--   1. events.event_size            — every event has a size; default 'medium'.
--   2. event_size_changes           — one row per size change (who, when, from,
--                                     to, and whether the layout was Final then).
--   3. Existing events tagged by name: Pesta Kita Baik Baik = medium,
--      Art of Speed = big.
--   4. settings rows for the size multipliers and the minimum history count
--      (ON CONFLICT DO NOTHING, so edited values survive a re-run).
--   5. event_set_size()             — the only write path for a size: one
--                                     transaction that locks the event row,
--                                     updates it and writes the log line.
--   6. event_layout_pos_history_by_event() — past POS pairs per event and per
--                                     product, with each event's size and days.
--                                     Used by the backup estimate. The older
--                                     event_layout_pos_history() is left in
--                                     place and no longer called.
--
-- Tables and functions follow the events module: RLS on, no policies, revoked
-- from anon/authenticated. Only the service role reads or writes them, through
-- the admin API routes (super_admin / ops_manager).
--
-- Stock rules: nothing here reads or writes location_stock, stock_transfers
-- or the Office (HQ) stock. Display and rack stock do not change with size.
--
-- NOT APPLIED. Apply only after the operator has reviewed and approved it.

-- 1 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS event_size TEXT NOT NULL DEFAULT 'medium'
  CHECK (event_size IN ('small', 'medium', 'big'));

-- 3 ─────────────────────────────────────────────────────────────────────────
-- Matched by exact name. Pesta Kita Baik Baik is already 'medium' by default;
-- the statement is written out so the intent is recorded.
UPDATE public.events SET event_size = 'medium' WHERE name = 'Pesta Kita Baik Baik';
UPDATE public.events SET event_size = 'big' WHERE name = 'Art of Speed';

-- 2 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_size_changes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  from_size   TEXT NOT NULL CHECK (from_size IN ('small', 'medium', 'big')),
  to_size     TEXT NOT NULL CHECK (to_size IN ('small', 'medium', 'big')),
  after_final BOOLEAN NOT NULL DEFAULT false,
  changed_by  UUID REFERENCES public.profiles(id),
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_size <> to_size)
);

CREATE INDEX IF NOT EXISTS idx_event_size_changes_event ON public.event_size_changes (event_id, changed_at);

ALTER TABLE public.event_size_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_size_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.event_size_changes TO service_role;

-- 4 ─────────────────────────────────────────────────────────────────────────
INSERT INTO public.settings (key, value, description) VALUES
  ('event_size_mult_small', '0.4', 'Backup multiplier for a Small event (Medium = 1.0). Used by the layout backup estimate.'),
  ('event_size_mult_medium', '1.0', 'Backup multiplier for a Medium event. The reference size for the estimate.'),
  ('event_size_mult_big', '2.8', 'Backup multiplier for a Big event (Medium = 1.0). Used by the layout backup estimate.'),
  ('event_size_min_history_events', '2', 'Past events of the SAME size needed before the layout uses only their history. Fewer: every past event is scaled to the target size.')
ON CONFLICT (key) DO NOTHING;

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Returns { changed, from_size, to_size }. Setting the same size again is a
-- no-op: nothing is written and changed = false. after_final is taken from
-- the layout's final mark at the time of the change, under the row lock.
CREATE OR REPLACE FUNCTION public.event_set_size(
  p_event_id UUID,
  p_size     TEXT,
  p_user     UUID
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_from  TEXT;
  v_after BOOLEAN;
BEGIN
  IF p_size IS NULL OR p_size NOT IN ('small', 'medium', 'big') THEN
    RAISE EXCEPTION 'event_size_invalid: %', p_size;
  END IF;

  SELECT e.event_size INTO v_from FROM public.events e WHERE e.id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  IF v_from = p_size THEN
    RETURN jsonb_build_object('changed', false, 'from_size', v_from, 'to_size', p_size);
  END IF;

  UPDATE public.events SET event_size = p_size WHERE id = p_event_id;

  SELECT (l.final_at IS NOT NULL) INTO v_after FROM public.event_layouts l WHERE l.event_id = p_event_id;

  INSERT INTO public.event_size_changes (event_id, from_size, to_size, after_final, changed_by)
  VALUES (p_event_id, v_from, p_size, COALESCE(v_after, false), p_user);

  RETURN jsonb_build_object('changed', true, 'from_size', v_from, 'to_size', p_size);
END;
$$;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- Same eligibility as event_layout_pos_history: closed (or ended before today
-- MYT), not the event being planned, with at least one non-voided POS sale.
-- One row per past event and product that sold pairs. An event with POS
-- sales but no pairs still returns one row (product columns NULL, pairs 0),
-- so every past event can be counted.
CREATE OR REPLACE FUNCTION public.event_layout_pos_history_by_event(p_exclude_event UUID)
RETURNS TABLE (
  event_id   UUID,
  event_size TEXT,
  event_days INTEGER,
  product_id UUID,
  sku        TEXT,
  name       TEXT,
  category   TEXT,
  pairs      BIGINT
)
LANGUAGE sql
STABLE
AS $$
  WITH ev AS (
    SELECT e.id,
           e.event_size,
           GREATEST(COALESCE(e.end_date, e.start_date) - e.start_date + 1, 1)::INTEGER AS days
    FROM public.events e
    WHERE (
            e.status = 'closed'
         OR COALESCE(e.end_date, e.start_date) < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
          )
      AND e.id <> p_exclude_event
      AND EXISTS (
        SELECT 1 FROM public.pos_sales s
        WHERE s.event_id = e.id AND s.voided_at IS NULL
      )
  ),
  sold AS (
    SELECT s.event_id AS sale_event_id, i.product_id, SUM(i.qty)::BIGINT AS pairs
    FROM public.pos_sale_items i
    JOIN public.pos_sales s ON s.id = i.sale_id
    WHERE s.voided_at IS NULL
      AND i.is_pair
      AND i.product_id IS NOT NULL
    GROUP BY s.event_id, i.product_id
  )
  SELECT ev.id, ev.event_size, ev.days, p.id, p.sku, p.name, p.category, COALESCE(sold.pairs, 0)::BIGINT
  FROM ev
  LEFT JOIN sold ON sold.sale_event_id = ev.id
  LEFT JOIN public.products p ON p.id = sold.product_id;
$$;

-- Only the service role runs these.
REVOKE ALL ON FUNCTION public.event_set_size(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_set_size(UUID, TEXT, UUID) TO service_role;
REVOKE ALL ON FUNCTION public.event_layout_pos_history_by_event(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_layout_pos_history_by_event(UUID) TO service_role;
