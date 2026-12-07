-- Event Layout Builder
--
-- Plans the booth layout for an event in XCMS before the event, and works out
-- the fixtures and stock to bring (Fixtures list + Stock list).
--
--   1. layout_fixtures       — the fixture library (name, footprint + unit,
--                              quantity owned, display capacity in pairs,
--                              accessories, photo, colour, notes, active).
--   2. event_layouts         — one row per event. `content` holds the whole
--                              current layout as JSON (booth, grid cell,
--                              backup multiplier, placed fixtures, zones).
--                              `version` counts saves. `share_token` is the
--                              view-only link (NULL = no link).
--   3. event_layout_versions — a snapshot of `content` for every saved version.
--   4. event_layout_changes  — one row per change line (who, when, what), with
--                              after_final + reason for changes made once the
--                              layout is Final (1 day before the event start).
--   5. event_layout_save()   — the only write path for a layout: one transaction
--                              that checks the base version (no lost updates),
--                              then writes the event row, the version and the
--                              change lines.
--   6. event_layout_pos_history() — past closed-event POS pairs per product, and
--                              the total event days they cover (backup stock).
--                              Past = closed, or end date before today (MYT).
--   7. Public bucket 'layout-fixture-photos' for fixture photos (the share page
--      shows them; file names are random).
--
-- Tables and functions here follow the rest of the events module: RLS on, no
-- policies, revoked from anon/authenticated. All access goes through API routes
-- with the service role (admin routes check super_admin / ops_manager; the
-- public share route only ever reads by its unguessable token).
--
-- NOT APPLIED. Paste into the Supabase SQL editor (or apply_migration) after
-- operator OK. No seed rows: the fixture library starts empty on purpose.

-- 1 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.layout_fixtures (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name             TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  width            NUMERIC(8,2) NOT NULL CHECK (width > 0),
  depth            NUMERIC(8,2) NOT NULL CHECK (depth > 0),
  unit             TEXT NOT NULL CHECK (unit IN ('m', 'ft', 'cm', 'cells')),
  quantity_owned   INTEGER NOT NULL DEFAULT 0 CHECK (quantity_owned >= 0),
  display_capacity INTEGER NOT NULL DEFAULT 0 CHECK (display_capacity >= 0),
  color            TEXT CHECK (color IS NULL OR color ~ '^#[0-9A-Fa-f]{6}$'),
  photo_url        TEXT,
  notes            TEXT,
  accessories      JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(accessories) = 'array'),
  active           BOOLEAN NOT NULL DEFAULT true,
  created_by       UUID REFERENCES public.profiles(id),
  updated_by       UUID REFERENCES public.profiles(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_layout_fixtures_active ON public.layout_fixtures (active, lower(name));

ALTER TABLE public.layout_fixtures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.layout_fixtures FROM anon, authenticated;

-- 2 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_layouts (
  event_id        UUID PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  content         JSONB NOT NULL,
  version         INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  share_token     TEXT UNIQUE,
  share_token_at TIMESTAMPTZ,
  updated_by      UUID REFERENCES public.profiles(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.event_layouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_layouts FROM anon, authenticated;

-- 3 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_layout_versions (
  event_id     UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  version_no   INTEGER NOT NULL CHECK (version_no >= 1),
  content      JSONB NOT NULL,
  change_count INTEGER NOT NULL DEFAULT 0 CHECK (change_count >= 0),
  after_final  BOOLEAN NOT NULL DEFAULT false,
  reason       TEXT,
  created_by   UUID REFERENCES public.profiles(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, version_no)
);

ALTER TABLE public.event_layout_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_layout_versions FROM anon, authenticated;

-- 4 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_layout_changes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  version_no  INTEGER NOT NULL,
  description TEXT NOT NULL,
  after_final BOOLEAN NOT NULL DEFAULT false,
  reason      TEXT,
  changed_by  UUID REFERENCES public.profiles(id),
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, version_no) REFERENCES public.event_layout_versions(event_id, version_no) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_event_layout_changes_event ON public.event_layout_changes (event_id, changed_at);

ALTER TABLE public.event_layout_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_layout_changes FROM anon, authenticated;

-- 5 ─────────────────────────────────────────────────────────────────────────
-- Atomic save. p_base_version must equal the stored version (0 = no layout
-- yet). A mismatch raises 'layout_conflict' and nothing is written.
CREATE OR REPLACE FUNCTION public.event_layout_save(
  p_event_id    UUID,
  p_base_version INTEGER,
  p_content     JSONB,
  p_user        UUID,
  p_after_final BOOLEAN,
  p_reason      TEXT,
  p_lines       TEXT[]
) RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_cur INTEGER;
  v_new INTEGER;
  v_line TEXT;
BEGIN
  SELECT l.version INTO v_cur FROM public.event_layouts l WHERE l.event_id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    v_cur := 0;
  END IF;
  IF v_cur <> p_base_version THEN
    RAISE EXCEPTION 'layout_conflict: stored version is %, base was %', v_cur, p_base_version;
  END IF;

  v_new := v_cur + 1;

  INSERT INTO public.event_layouts (event_id, content, version, updated_by, updated_at)
  VALUES (p_event_id, p_content, v_new, p_user, now())
  ON CONFLICT (event_id) DO UPDATE
    SET content = EXCLUDED.content,
        version = EXCLUDED.version,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at;

  INSERT INTO public.event_layout_versions (event_id, version_no, content, change_count, after_final, reason, created_by)
  VALUES (p_event_id, v_new, p_content, COALESCE(array_length(p_lines, 1), 0), COALESCE(p_after_final, false), p_reason, p_user);

  IF p_lines IS NOT NULL THEN
    FOREACH v_line IN ARRAY p_lines LOOP
      INSERT INTO public.event_layout_changes (event_id, version_no, description, after_final, reason, changed_by)
      VALUES (p_event_id, v_new, v_line, COALESCE(p_after_final, false), p_reason, p_user);
    END LOOP;
  END IF;

  RETURN v_new;
END;
$$;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- POS pairs per product at CLOSED past events (not the event being planned,
-- voided sales excluded), plus the total event days those events cover.
-- Event days = end_date − start_date + 1 (a one-day event counts 1).
-- Only events that actually sold through the POS count towards the days.
CREATE OR REPLACE FUNCTION public.event_layout_pos_history(p_exclude_event UUID)
RETURNS TABLE (
  product_id UUID,
  sku        TEXT,
  name       TEXT,
  category   TEXT,
  pairs      BIGINT,
  past_event_days INTEGER
)
LANGUAGE sql
STABLE
AS $$
  WITH ev AS (
    SELECT e.id,
           GREATEST(COALESCE(e.end_date, e.start_date) - e.start_date + 1, 1) AS days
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
  total_days AS (
    SELECT COALESCE(SUM(ev.days), 0)::INTEGER AS total FROM ev
  ),
  sold AS (
    SELECT i.product_id, SUM(i.qty)::BIGINT AS pairs
    FROM public.pos_sale_items i
    JOIN public.pos_sales s ON s.id = i.sale_id
    JOIN ev ON ev.id = s.event_id
    WHERE s.voided_at IS NULL
      AND i.is_pair
      AND i.product_id IS NOT NULL
    GROUP BY i.product_id
  )
  SELECT p.id, p.sku, p.name, p.category, sold.pairs, total_days.total
  FROM sold
  JOIN public.products p ON p.id = sold.product_id
  CROSS JOIN total_days;
$$;

-- Only the service role runs these.
REVOKE ALL ON FUNCTION public.event_layout_save(UUID, INTEGER, JSONB, UUID, BOOLEAN, TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_layout_save(UUID, INTEGER, JSONB, UUID, BOOLEAN, TEXT, TEXT[]) TO service_role;
REVOKE ALL ON FUNCTION public.event_layout_pos_history(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_layout_pos_history(UUID) TO service_role;

-- 7 ─────────────────────────────────────────────────────────────────────────
-- Public so the view-only share page can show the photos. File names are random.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'layout-fixture-photos', 'layout-fixture-photos', true,
  4194304,  -- 4 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;
