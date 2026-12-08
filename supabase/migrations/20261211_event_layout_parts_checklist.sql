-- Event Layout Builder: parts library, fixture recipes, pegboard 3D style,
-- and the packing checklist (three stages per event).
--
-- Depends on (apply first, in this order, if not already applied):
--   20261207_event_layout_builder.sql, 20261207_layout_fixture_height.sql,
--   20261210_event_layout_mark_final.sql
--
--   1. layout_parts             — display-equipment library (stands, panels,
--                                 bulbs, hooks, …). Separate from products,
--                                 location_stock, Office (HQ) and event stock.
--   2. layout_part_adjustments  — every change to qty_owned, with who, when,
--                                 the reason and (for loss confirms) the event.
--   3. layout_fixture_parts     — a fixture's recipe: part × qty, with the role
--                                 'stand' / 'pegboard' / 'other'.
--   4. layout_fixtures.style / top_image_url — 3D style (box | pegboard | counter)
--                                 and the optional top board image for racks.
--                                 layout_parts.kind (equipment | consumable): consumables
--                                 are used up at events and never count as a loss.
--                                 layout_fixture_parts.optional: a recipe line that can be
--                                 left out per placed fixture (the Table's patch machines).
--   5. event_pack_stages        — one row per event per stage: the layout
--                                 version the stage started on.
--   6. event_pack_entries       — append-only tick / count log per event, stage
--                                 and part. Current state = latest row.
--   7. event_pack_loss_confirms — losses confirmed (owned qty reduced) per event.
--   8. layout_part_adjust()     — the one write path for qty_owned (row lock,
--                                 never below zero, logged in one transaction).
--   9. event_pack_confirm_losses() — confirms outstanding losses for all lines
--                                 of an event in one transaction.
--
-- Same access pattern as the rest of the events module: RLS on, no policies,
-- revoked from anon/authenticated. All access goes through API routes with the
-- service role. Share-link ticks are checked by the public token in the route.
--
-- NOT APPLIED. Apply with the Supabase connector or the SQL editor after the
-- operator's OK. The code that reads these tables must not go live before it.
-- No seed rows: parts are loaded with "Load starter parts", recipes with
-- "Load starter recipes" (both in the app, so nothing here assumes names).

-- 1 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.layout_parts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL CHECK (length(btrim(name)) > 0 AND length(name) <= 120),
  size_variant  TEXT NOT NULL DEFAULT 'none' CHECK (size_variant IN ('none', 'regular', 'wide')),
  -- equipment: comes back, losses are confirmed. consumable: used up at events
  -- (ziplock bags, patches, free socks). Consumables never count as a loss, and
  -- event_pack_confirm_losses never reduces their owned quantity.
  kind          TEXT NOT NULL DEFAULT 'equipment' CHECK (kind IN ('equipment', 'consumable')),
  qty_owned     INTEGER NOT NULL DEFAULT 0 CHECK (qty_owned >= 0),
  photo_url     TEXT,
  notes         TEXT,
  active        BOOLEAN NOT NULL DEFAULT true,
  created_by    UUID REFERENCES public.profiles(id),
  updated_by    UUID REFERENCES public.profiles(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Regular and wide are separate parts, so the name carries the variant.
CREATE UNIQUE INDEX IF NOT EXISTS idx_layout_parts_name ON public.layout_parts (lower(btrim(name)));

ALTER TABLE public.layout_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.layout_parts FROM anon, authenticated;

-- 2 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.layout_part_adjustments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  part_id      UUID NOT NULL REFERENCES public.layout_parts(id),
  delta        INTEGER NOT NULL CHECK (delta <> 0),
  owned_before INTEGER NOT NULL CHECK (owned_before >= 0),
  owned_after  INTEGER NOT NULL CHECK (owned_after >= 0),
  reason       TEXT NOT NULL CHECK (length(btrim(reason)) >= 3),
  source       TEXT NOT NULL CHECK (source IN ('manual', 'loss_confirm')),
  event_id     UUID REFERENCES public.events(id) ON DELETE SET NULL,
  adjusted_by  UUID REFERENCES public.profiles(id),
  adjusted_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_layout_part_adjustments_part ON public.layout_part_adjustments (part_id, adjusted_at);

ALTER TABLE public.layout_part_adjustments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.layout_part_adjustments FROM anon, authenticated;

-- 3 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.layout_fixture_parts (
  fixture_id UUID NOT NULL REFERENCES public.layout_fixtures(id) ON DELETE CASCADE,
  part_id    UUID NOT NULL REFERENCES public.layout_parts(id),
  qty        INTEGER NOT NULL CHECK (qty > 0 AND qty <= 999),
  role       TEXT NOT NULL DEFAULT 'other' CHECK (role IN ('stand', 'pegboard', 'other')),
  -- Optional lines are left out when a placed fixture has its option off (the Table's
  -- "Bring patch machines" toggle). Stored in the layout content, not here.
  optional   BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (fixture_id, part_id)
);

-- One stand part and one pegboard part per fixture (hooks are counted from the pegboard).
CREATE UNIQUE INDEX IF NOT EXISTS idx_layout_fixture_parts_stand ON public.layout_fixture_parts (fixture_id) WHERE role = 'stand';
CREATE UNIQUE INDEX IF NOT EXISTS idx_layout_fixture_parts_pegboard ON public.layout_fixture_parts (fixture_id) WHERE role = 'pegboard';

ALTER TABLE public.layout_fixture_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.layout_fixture_parts FROM anon, authenticated;

-- 4 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE public.layout_fixtures
  ADD COLUMN IF NOT EXISTS style TEXT NOT NULL DEFAULT 'box' CHECK (style IN ('box', 'pegboard', 'counter')),
  ADD COLUMN IF NOT EXISTS top_image_url TEXT;

-- 5 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_pack_stages (
  event_id         UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  stage            TEXT NOT NULL CHECK (stage IN ('packed_office', 'set_up_booth', 'packed_back')),
  started_version  INTEGER NOT NULL CHECK (started_version >= 0),
  started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_by_name  TEXT NOT NULL,
  PRIMARY KEY (event_id, stage)
);

ALTER TABLE public.event_pack_stages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_pack_stages FROM anon, authenticated;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- Append-only. Every tick, untick, partial count and returned count is a row:
-- qty is the new count for that line, prev_qty the count before it.
CREATE TABLE IF NOT EXISTS public.event_pack_entries (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  stage          TEXT NOT NULL CHECK (stage IN ('packed_office', 'set_up_booth', 'packed_back')),
  part_id        UUID NOT NULL REFERENCES public.layout_parts(id),
  qty            INTEGER NOT NULL CHECK (qty >= 0 AND qty <= 9999),
  prev_qty       INTEGER NOT NULL CHECK (prev_qty >= 0),
  layout_version INTEGER NOT NULL CHECK (layout_version >= 0),
  via            TEXT NOT NULL CHECK (via IN ('xcms', 'share')),
  actor_user     UUID REFERENCES public.profiles(id),
  actor_name     TEXT NOT NULL CHECK (length(btrim(actor_name)) > 0 AND length(actor_name) <= 60),
  changed_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_event_pack_entries_line ON public.event_pack_entries (event_id, stage, part_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_event_pack_entries_recent ON public.event_pack_entries (event_id, via, changed_at);

ALTER TABLE public.event_pack_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_pack_entries FROM anon, authenticated;

-- 7 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_pack_loss_confirms (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  part_id       UUID NOT NULL REFERENCES public.layout_parts(id),
  qty           INTEGER NOT NULL CHECK (qty > 0),
  reason        TEXT NOT NULL CHECK (length(btrim(reason)) >= 3),
  confirmed_by  UUID REFERENCES public.profiles(id),
  confirmed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_event_pack_loss_confirms_event ON public.event_pack_loss_confirms (event_id, part_id);

ALTER TABLE public.event_pack_loss_confirms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_pack_loss_confirms FROM anon, authenticated;

-- 8 ─────────────────────────────────────────────────────────────────────────
-- The only write path for qty_owned. Never goes below zero.
CREATE OR REPLACE FUNCTION public.layout_part_adjust(
  p_part_id  UUID,
  p_delta    INTEGER,
  p_reason   TEXT,
  p_user     UUID,
  p_event_id UUID,
  p_source   TEXT
) RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_before INTEGER;
  v_after  INTEGER;
BEGIN
  IF p_delta IS NULL OR p_delta = 0 THEN
    RAISE EXCEPTION 'part_delta_zero';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'part_reason_required';
  END IF;

  SELECT p.qty_owned INTO v_before FROM public.layout_parts p WHERE p.id = p_part_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'part_not_found';
  END IF;

  v_after := v_before + p_delta;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'part_qty_negative: % owned, cannot take away %', v_before, -p_delta;
  END IF;

  UPDATE public.layout_parts
     SET qty_owned = v_after, updated_by = p_user, updated_at = now()
   WHERE id = p_part_id;

  INSERT INTO public.layout_part_adjustments
    (part_id, delta, owned_before, owned_after, reason, source, event_id, adjusted_by)
  VALUES
    (p_part_id, p_delta, v_before, v_after, btrim(p_reason), p_source, p_event_id, p_user);

  RETURN v_after;
END;
$$;

REVOKE ALL ON FUNCTION public.layout_part_adjust(UUID, INTEGER, TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.layout_part_adjust(UUID, INTEGER, TEXT, UUID, UUID, TEXT) TO service_role;

-- 9 ─────────────────────────────────────────────────────────────────────────
-- p_lines = [{ "part_id": uuid, "needed": int }, …] — the parts list the
-- admin is looking at. For each line the outstanding loss is
--   needed − returned (latest packed_back count) − already confirmed
-- and, when above zero, it is confirmed: owned qty reduced, logged with the
-- reason. The event row is locked, so two confirms cannot double-count.
CREATE OR REPLACE FUNCTION public.event_pack_confirm_losses(
  p_event_id UUID,
  p_user     UUID,
  p_reason   TEXT,
  p_lines    JSONB
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  l           JSONB;
  v_part      UUID;
  v_needed    INTEGER;
  v_returned  INTEGER;
  v_confirmed INTEGER;
  v_loss      INTEGER;
  v_kind      TEXT;
  v_out       JSONB := '[]'::jsonb;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'losses_reason_required';
  END IF;

  PERFORM 1 FROM public.events e WHERE e.id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  FOR l IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) LOOP
    v_part := (l->>'part_id')::uuid;
    v_needed := (l->>'needed')::integer;

    -- Consumables are used up at events: never a loss, never reduce owned.
    SELECT p.kind INTO v_kind FROM public.layout_parts p WHERE p.id = v_part;
    IF v_kind IS DISTINCT FROM 'equipment' THEN
      CONTINUE;
    END IF;

    SELECT COALESCE((
      SELECT x.qty FROM public.event_pack_entries x
       WHERE x.event_id = p_event_id AND x.stage = 'packed_back' AND x.part_id = v_part
       ORDER BY x.changed_at DESC, x.id DESC
       LIMIT 1
    ), 0) INTO v_returned;

    SELECT COALESCE(SUM(c.qty), 0) INTO v_confirmed
      FROM public.event_pack_loss_confirms c
     WHERE c.event_id = p_event_id AND c.part_id = v_part;

    v_loss := v_needed - v_returned - v_confirmed;
    IF v_loss > 0 THEN
      INSERT INTO public.event_pack_loss_confirms (event_id, part_id, qty, reason, confirmed_by)
      VALUES (p_event_id, v_part, v_loss, btrim(p_reason), p_user);

      PERFORM public.layout_part_adjust(v_part, -v_loss, btrim(p_reason), p_user, p_event_id, 'loss_confirm');

      v_out := v_out || jsonb_build_array(jsonb_build_object('part_id', v_part, 'qty', v_loss));
    END IF;
  END LOOP;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.event_pack_confirm_losses(UUID, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_pack_confirm_losses(UUID, UUID, TEXT, JSONB) TO service_role;
